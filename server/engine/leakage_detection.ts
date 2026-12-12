import type { LeakageInvestigation, SensorReading, ZoneId } from '../../shared/types.ts';
import { ZONE_MAP } from '../virtual_sensors/base_sensor.ts';
import { round2 } from '../virtual_sensors/prng.ts';
import { ZONE_ORDER } from '../virtual_sensors/sensor_manager.ts';
import { buildContextualBaselines, lookupBaseline } from './feature_engineering.ts';

interface SuspiciousWaterPoint {
  reading: SensorReading;
  expected: number;
  std: number;
  excess: number;
  robustZ: number;
  isOffHours: boolean;
  isZeroOcc: boolean;
  isBurst: boolean;
}

function scoreConfidence(
  streakLen: number,
  zeroOccCount: number,
  offHoursCount: number,
  avgExcess: number,
  isBurst: boolean,
  isShared: boolean,
): { score: number; level: 'low' | 'moderate' | 'high' } {
  let score = 0.25;
  score += Math.min(0.28, streakLen * 0.065);
  score += Math.min(0.18, zeroOccCount * 0.055);
  score += Math.min(0.14, offHoursCount * 0.045);
  if (avgExcess >= 45) score += 0.12;
  else if (avgExcess >= 22) score += 0.06;
  if (isBurst) score += 0.14;
  if (isShared) score += 0.1;

  const clamped = Math.round(Math.min(0.95, score) * 100) / 100;
  const level = clamped >= 0.75 ? 'high' : clamped >= 0.52 ? 'moderate' : 'low';
  return { score: clamped, level };
}

export function detectPossibleLeakages(readings: SensorReading[]): LeakageInvestigation[] {
  const clean = readings.filter((r) => !r.isDuplicate);
  if (clean.length === 0) return [];

  const baselines = buildContextualBaselines(clean, 'water');
  const suspiciousByZone = new Map<ZoneId, SuspiciousWaterPoint[]>();
  const nowIso = new Date().toISOString();

  for (const zoneId of ZONE_ORDER) {
    const zRows = clean
      .filter((r) => r.zoneId === zoneId)
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    const flagged: SuspiciousWaterPoint[] = [];
    for (const r of zRows) {
      const stat = lookupBaseline(baselines, r, 'water');
      const expected = stat.median;
      const excess = r.waterLitres - expected;
      const robustZ = excess / Math.max(1.2, stat.std);
      const isOffHours = r.operatingStatus === 'closed' || r.operatingStatus === 'standby';
      const isZeroOcc = r.occupancy === 0;
      const minThreshold = isZeroOcc || isOffHours ? 12 : zoneId === 'canteen' ? 42 : 24;
      const isBurst = excess >= 115 && robustZ >= 5.5;

      if ((excess >= minThreshold && robustZ >= 3.2) || isBurst) {
        flagged.push({
          reading: r,
          expected,
          std: stat.std,
          excess,
          robustZ,
          isOffHours,
          isZeroOcc,
          isBurst,
        });
      }
    }
    suspiciousByZone.set(zoneId, flagged);
  }

  const investigations: LeakageInvestigation[] = [];

  for (const zoneId of ZONE_ORDER) {
    const points = suspiciousByZone.get(zoneId) ?? [];
    if (points.length === 0) continue;

    // Group contiguous hourly readings (allow up to 90 min gap to stay robust across slight interval differences)
    const clusters: SuspiciousWaterPoint[][] = [];
    let current: SuspiciousWaterPoint[] = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const prevMs = new Date(points[i - 1].reading.timestamp).getTime();
      const currMs = new Date(points[i].reading.timestamp).getTime();
      if (currMs - prevMs <= 95 * 60_000) {
        current.push(points[i]);
      } else {
        clusters.push(current);
        current = [points[i]];
      }
    }
    clusters.push(current);

    const zone = ZONE_MAP[zoneId];
    for (const cluster of clusters) {
      const hasBurst = cluster.some((p) => p.isBurst);
      const zeroOccHours = cluster.filter((p) => p.isZeroOcc).length;
      const offHoursCount = cluster.filter((p) => p.isOffHours).length;
      // Require persistent pattern (>=2 consecutive hours) OR high-flow sudden burst
      if (cluster.length < 2 && !hasBurst) continue;

      const observedTotal = round2(cluster.reduce((s, p) => s + p.reading.waterLitres, 0));
      const expectedTotal = round2(cluster.reduce((s, p) => s + p.expected, 0));
      const wasted = round2(Math.max(0, observedTotal - expectedTotal));
      const peakFlow = round2(Math.max(...cluster.map((p) => p.reading.waterLitres)));
      const avgExcess = wasted / cluster.length;
      const isSimulated = cluster.every((p) => p.reading.dataSource === 'simulation');
      const { score, level } = scoreConfidence(cluster.length, zeroOccHours, offHoursCount, avgExcess, hasBurst, false);

      const indicators: string[] = [];
      if (cluster.length >= 2) indicators.push(`Continuous elevated flow (${cluster.length}h streak)`);
      if (offHoursCount > 0) indicators.push(`Flow outside operating hours (${offHoursCount}h)`);
      if (zeroOccHours > 0) indicators.push(`Flow at zero occupancy (${zeroOccHours}h)`);
      if (hasBurst) indicators.push(`Sudden high-flow surge (peak ${peakFlow} L/h)`);
      indicators.push('Observed vs contextual baseline mismatch');

      const startTs = cluster[0].reading.timestamp;
      const endTs = cluster[cluster.length - 1].reading.timestamp;
      const compactStart = startTs.replace(/[^0-9]/g, '').slice(0, 12);

      investigations.push({
        id: `leak_${zoneId}_${compactStart}`,
        label: isSimulated ? 'SIMULATED LEAKAGE SCENARIO' : 'POSSIBLE LEAKAGE',
        scope: 'zone',
        waterBranch: zone.waterBranch,
        affectedZones: [zoneId],
        affectedZoneNames: [zone.name],
        affectedSensors: [zone.sensorId],
        startTimestamp: startTs,
        endTimestamp: endTs,
        durationHours: cluster.length,
        observedTotalLitres: observedTotal,
        expectedTotalLitres: expectedTotal,
        estimatedWastedLitres: wasted,
        peakFlowLitresPerHour: peakFlow,
        zeroOccupancyHours: zeroOccHours,
        offHoursCount,
        continuousStreakHours: cluster.length,
        confidenceLevel: level,
        confidenceScore: score,
        indicators,
        evidence: [
          `Total observed water across ${cluster.length} consecutive hour(s) in ${zone.name}: ${observedTotal} L vs expected contextual baseline ${expectedTotal} L.`,
          `Estimated excess / potentially avoidable water volume: ${wasted} L (mean +${round2(avgExcess)} L/h above baseline; peak ${peakFlow} L/h).`,
          `${zeroOccHours} of ${cluster.length} flagged hour(s) occurred with simulated occupancy = 0; ${offHoursCount} occurred outside active operating hours.`,
          `Data provenance: ${isSimulated ? 'SIMULATED virtual sensor output' : cluster[0].reading.dataSource.toUpperCase()}.`,
        ],
        hypotheses: [
          `Possible stuck flush valve, leaking tap cartridge, float-valve failure, or branch pipe seepage on ${zone.waterBranch}.`,
          'Unrecorded maintenance flushing, tank refill, or after-hours custodial cleaning event.',
          'Note: A virtual or sub-meter flow reading alone cannot confirm a physical pipe rupture without visual inspection.',
        ],
        recommendation: `Perform physical inspection of ${zone.name} fixtures and shut off ${zone.waterBranch} isolation valve briefly during low demand to confirm whether flow meter drops to zero.`,
        dataSource: cluster[0].reading.dataSource,
        status: 'open',
        analystNote: '',
        updatedAt: nowIso,
      });
    }
  }

  // Shared-pipeline correlation check on trunk MAIN-W2 (Washroom Z-03 + Canteen Z-05)
  const washMap = new Map<string, SuspiciousWaterPoint>();
  for (const p of suspiciousByZone.get('washroom') ?? []) {
    washMap.set(p.reading.timestamp, p);
  }
  const sharedOverlap: Array<{ ts: string; wash: SuspiciousWaterPoint; cant: SuspiciousWaterPoint }> = [];
  for (const p of suspiciousByZone.get('canteen') ?? []) {
    const peer = washMap.get(p.reading.timestamp);
    if (peer) {
      sharedOverlap.push({ ts: p.reading.timestamp, wash: peer, cant: p });
    }
  }
  sharedOverlap.sort((a, b) => a.ts.localeCompare(b.ts));

  if (sharedOverlap.length >= 2) {
    const groups: Array<typeof sharedOverlap> = [];
    let cur = [sharedOverlap[0]];
    for (let i = 1; i < sharedOverlap.length; i++) {
      const prevMs = new Date(sharedOverlap[i - 1].ts).getTime();
      const currMs = new Date(sharedOverlap[i].ts).getTime();
      if (currMs - prevMs <= 95 * 60_000) cur.push(sharedOverlap[i]);
      else {
        groups.push(cur);
        cur = [sharedOverlap[i]];
      }
    }
    groups.push(cur);

    for (const grp of groups) {
      if (grp.length < 2) continue;
      const obs = round2(grp.reduce((s, g) => s + g.wash.reading.waterLitres + g.cant.reading.waterLitres, 0));
      const exp = round2(grp.reduce((s, g) => s + g.wash.expected + g.cant.expected, 0));
      const wasted = round2(Math.max(0, obs - exp));
      const peak = round2(Math.max(...grp.map((g) => g.wash.reading.waterLitres + g.cant.reading.waterLitres)));
      const zeroOcc = grp.filter((g) => g.wash.isZeroOcc && g.cant.isZeroOcc).length;
      const offHrs = grp.filter((g) => g.wash.isOffHours && g.cant.isOffHours).length;
      const isSimulated = grp.every((g) => g.wash.reading.dataSource === 'simulation' && g.cant.reading.dataSource === 'simulation');
      const { score, level } = scoreConfidence(grp.length, zeroOcc, offHrs, wasted / grp.length, peak >= 220, true);
      const compactStart = grp[0].ts.replace(/[^0-9]/g, '').slice(0, 12);

      investigations.push({
        id: `leak_shared_main_w2_${compactStart}`,
        label: isSimulated ? 'SIMULATED LEAKAGE SCENARIO' : 'POSSIBLE LEAKAGE',
        scope: 'shared_pipeline',
        waterBranch: 'MAIN-W2 (Shared Trunk: Washroom + Canteen)',
        affectedZones: ['washroom', 'canteen'],
        affectedZoneNames: ['Washroom', 'Canteen'],
        affectedSensors: ['SEN-WSH-03', 'SEN-CNT-05'],
        startTimestamp: grp[0].ts,
        endTimestamp: grp[grp.length - 1].ts,
        durationHours: grp.length,
        observedTotalLitres: obs,
        expectedTotalLitres: exp,
        estimatedWastedLitres: wasted,
        peakFlowLitresPerHour: peak,
        zeroOccupancyHours: zeroOcc,
        offHoursCount: offHrs,
        continuousStreakHours: grp.length,
        confidenceLevel: level,
        confidenceScore: score,
        indicators: [
          `Cross-zone correlation on shared trunk MAIN-W2 (${grp.length} concurrent hours)`,
          `Both Washroom (Z-03) and Canteen (Z-05) exceeded contextual water baseline`,
          zeroOcc > 0 ? `Simultaneous zero-occupancy draw (${zeroOcc}h)` : 'Elevated combined trunk demand',
        ],
        evidence: [
          `Over ${grp.length} matching hourly interval(s), BOTH SEN-WSH-03 (Washroom) and SEN-CNT-05 (Canteen) recorded persistent excess water consumption.`,
          `Combined observed trunk draw: ${obs} L vs combined expected contextual baseline: ${exp} L (estimated excess: ${wasted} L).`,
          `Shared-pipeline topology check confirms both branches feed downstream from header MAIN-W2.`,
        ],
        hypotheses: [
          'Possible upstream shared-pipeline seepage, pressure-reducing valve drift, or trunk meter anomaly affecting MAIN-W2 prior to the Washroom/Canteen split.',
          'Coincident independent fixtures left running in both zones during the same window (e.g. synchronized custodial cleaning).',
          'Virtual sensors do not confirm a physical pipe rupture; sequential branch isolation testing is required.',
        ],
        recommendation: 'Inspect main supply trunk MAIN-W2 manifold and pressure gauge, then isolate Washroom and Canteen sub-valves sequentially while logging flow drop to localize whether excess is upstream or branch-local.',
        dataSource: grp[0].wash.reading.dataSource,
        status: 'open',
        analystNote: '',
        updatedAt: nowIso,
      });
    }
  }

  return investigations.sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === 'shared_pipeline' ? -1 : 1;
    return b.endTimestamp.localeCompare(a.endTimestamp);
  });
}

export function getWaterExcessKeySet(readings: SensorReading[]): Set<string> {
  const clean = readings.filter((r) => !r.isDuplicate);
  const baselines = buildContextualBaselines(clean, 'water');
  const keys = new Set<string>();
  for (const r of clean) {
    const stat = lookupBaseline(baselines, r, 'water');
    const excess = r.waterLitres - stat.median;
    const z = excess / Math.max(1.2, stat.std);
    if (excess >= 20 && z >= 3.0) {
      keys.add(`${r.zoneId}|${r.timestamp}`);
    }
  }
  return keys;
}
