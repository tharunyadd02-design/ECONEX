import type {
  AnomalyEvent,
  ResourceType,
  SensorReading,
  SeverityLevel,
  WasteFingerprint,
} from '../../shared/types.ts';
import type { EngineeredRow } from '../engine/feature_engineering.ts';
import { ZONE_MAP } from '../virtual_sensors/base_sensor.ts';
import { round2 } from '../virtual_sensors/prng.ts';

function classifySeverity(robustZ: number, score: number, excess: number, resource: ResourceType): SeverityLevel {
  if (
    score >= 0.72 ||
    robustZ >= 9.0 ||
    (resource === 'water' && excess >= 120) ||
    (resource === 'electricity' && excess >= 11.5)
  ) {
    return 'critical';
  }
  if (
    score >= 0.64 ||
    robustZ >= 5.5 ||
    (resource === 'water' && excess >= 42) ||
    (resource === 'electricity' && excess >= 5.2)
  ) {
    return 'high';
  }
  return 'moderate';
}

function classifyFingerprint(
  row: EngineeredRow,
  resource: ResourceType,
  recentZoneRows: EngineeredRow[],
  concurrentSharedWaterExcess: boolean,
): WasteFingerprint {
  const r = row.reading;
  const hour = new Date(r.timestamp).getUTCHours();
  const isNight = hour >= 21 || hour < 6;
  const isOffHours = r.operatingStatus === 'closed' || (r.operatingStatus === 'standby' && r.occupancy <= 2);
  const consecutiveHigh = recentZoneRows.filter((prev) => prev.robustZ >= 3.0).length;

  if (resource === 'water') {
    if (concurrentSharedWaterExcess && ZONE_MAP[r.zoneId].sharedWaterGroup) {
      return 'Shared-Pipeline Water Anomaly';
    }
    if (consecutiveHigh >= 2 || (isOffHours && row.residual >= 30)) {
      return isNight && consecutiveHigh < 2 ? 'Night-Time Water Waste' : 'Possible Pipe Leakage';
    }
    if (isNight || isOffHours) {
      return 'Night-Time Water Waste';
    }
    return consecutiveHigh >= 2 ? 'Repeated High Consumption' : 'Elevated Peak Demand';
  }

  // Electricity fingerprints
  if (r.occupancy <= 2 && isOffHours) {
    if (r.zoneId === 'lab' || r.zoneId === 'canteen') {
      return 'Off-Hours Phantom Load';
    }
    return 'Empty-Room Electricity Waste';
  }
  if (r.occupancy <= 5 && row.residual >= 3.0) {
    return 'Empty-Room Electricity Waste';
  }
  if (consecutiveHigh >= 3) {
    return 'Repeated High Consumption';
  }
  if (r.operatingStatus === 'operating' || r.operatingStatus === 'event') {
    return 'Elevated Peak Demand';
  }
  return 'Unusual Operating-Hours Draw';
}

function buildHypothesesAndAction(
  row: EngineeredRow,
  resource: ResourceType,
  fingerprint: WasteFingerprint,
  pairedReading: SensorReading,
): { hypotheses: string[]; recommendedAction: string } {
  const r = row.reading;
  const zone = ZONE_MAP[r.zoneId];

  if (resource === 'water') {
    const hypotheses: string[] = [];
    if (fingerprint === 'Shared-Pipeline Water Anomaly') {
      hypotheses.push(
        `Possible pressure or leakage issue along shared water trunk ${zone.sharedWaterGroup}, as elevated flow coincided in both Washroom and Canteen (hypothesis — requires valve isolation check).`,
      );
      hypotheses.push(
        'Simultaneous unscheduled cleaning, tank flushing, or kitchen maintenance drawing water from both downstream branches.',
      );
    } else if (fingerprint === 'Possible Pipe Leakage' || fingerprint === 'Night-Time Water Waste') {
      hypotheses.push(
        `Possible stuck flush valve, unclosed tap, float-valve overflow, or concealed pipe seepage on ${zone.waterBranch} (not confirmed by virtual sensor alone).`,
      );
      hypotheses.push('Unlogged after-hours custodial washing or irrigation bypass connected to this branch.');
    } else {
      hypotheses.push('Unusually dense transit pulse or bulk cleaning activity exceeding typical historical occupancy ratio.');
      hypotheses.push('Intermittent valve malfunction coinciding with normal operating hours.');
    }
    if (pairedReading.electricityKwh <= 1.2 && r.occupancy === 0) {
      hypotheses.push('Electricity draw stayed near idle baseline while water remained high, weighing against active human use.');
    }
    return {
      hypotheses,
      recommendedAction: `Schedule physical inspection of ${zone.name} fixtures, isolation valve on ${zone.waterBranch}, and sub-meter dial during zero-occupancy period.`,
    };
  }

  // Electricity hypotheses
  const hypotheses: string[] = [];
  if (fingerprint === 'Empty-Room Electricity Waste') {
    hypotheses.push(`HVAC split units, auditorium chiller, or overhead lighting bank left energized in ${zone.name} after classes or events ended.`);
    hypotheses.push('Override switch or timer schedule drift preventing automatic standby shutdown.');
  } else if (fingerprint === 'Off-Hours Phantom Load') {
    if (r.zoneId === 'lab') {
      hypotheses.push('Student workstation benches, displays, or room AC remained powered on overnight above normal server-rack baseline (~3.45 kWh).');
      hypotheses.push('Unscheduled batch compute job or backup cycle increasing UPS and rack cooling draw.');
    } else {
      hypotheses.push('Kitchen exhaust hood, convection oven, or hot-holding cabinet left energized after closing time above refrigeration baseline (~3.10 kWh).');
      hypotheses.push('Refrigeration compressor short-cycling caused by ajar door seal or condenser fouling.');
    }
  } else {
    hypotheses.push(`Additional high-draw equipment connected to ${zone.electricalFeeder}, or unrecorded occupancy/event surge.`);
    hypotheses.push('Cooling demand spike due to open doors/windows or unusually high ambient heat load.');
  }
  if (pairedReading.waterLitres < 4 && r.occupancy === 0) {
    hypotheses.push('Water usage remained at quiescent baseline, supporting equipment left running rather than active occupancy.');
  }

  const actionByZone: Record<string, string> = {
    classroom: 'Verify HVAC/lighting master switch-off at end of timetable block and inspect room timer relay.',
    lab: 'Audit workstation auto-sleep GPO policy without interrupting the protected server rack & UPS circuit.',
    washroom: 'Check exhaust fan interlock timer and motion-sensor lighting controller.',
    seminar: 'Confirm auditorium chiller and stage AV rack breaker shutdown checklist immediately post-event.',
    canteen: 'Inspect non-refrigeration cooking circuits and exhaust hood shutoff after closing; preserve cold-chain breaker.',
  };

  return {
    hypotheses,
    recommendedAction: actionByZone[r.zoneId] ?? `Inspect active breakers on ${zone.electricalFeeder}.`,
  };
}

export function buildAnomalyEvents(
  engineeredRows: EngineeredRow[],
  resource: ResourceType,
  scorer: (row: EngineeredRow) => {
    score: number;
    isAnomaly: boolean;
    method: 'isolation_forest' | 'preliminary_statistical_fallback';
  },
  modelVersion: string,
  allReadingsByKey: Map<string, SensorReading>,
  waterExcessKeys?: Set<string>,
): AnomalyEvent[] {
  const events: AnomalyEvent[] = [];
  const byZoneWindow = new Map<string, EngineeredRow[]>();
  const nowIso = new Date().toISOString();

  for (const row of engineeredRows) {
    const r = row.reading;
    const prevList = byZoneWindow.get(r.zoneId) ?? [];
    const { score, isAnomaly, method } = scorer(row);

    if (isAnomaly) {
      const zone = ZONE_MAP[r.zoneId];
      const unit: 'kWh' | 'L' = resource === 'electricity' ? 'kWh' : 'L';
      const excess = round2(Math.max(0, row.value - row.expected));
      const deviationPct = round2(row.expected > 0.2 ? ((row.value - row.expected) / row.expected) * 100 : 100);
      const severity = classifySeverity(row.robustZ, score, excess, resource);

      let concurrentShared = false;
      if (resource === 'water' && zone.sharedWaterGroup === 'MAIN-W2' && waterExcessKeys) {
        const peerZone = r.zoneId === 'washroom' ? 'canteen' : 'washroom';
        concurrentShared = waterExcessKeys.has(`${peerZone}|${r.timestamp}`);
      }

      const fingerprint = classifyFingerprint(row, resource, prevList.slice(-4), concurrentShared);
      const consecutiveHigh = prevList.slice(-5).filter((p) => p.robustZ >= 3.0).length + 1;
      const paired = allReadingsByKey.get(`${r.zoneId}|${r.timestamp}`) ?? r;
      const { hypotheses, recommendedAction } = buildHypothesesAndAction(row, resource, fingerprint, paired);

      const sourceTag = r.dataSource === 'simulation' ? 'SIMULATED' : r.dataSource.toUpperCase();
      const hourStr = r.timestamp.slice(11, 16) + ' UTC';
      const evidence: string[] = [
        `[${sourceTag} reading] Observed ${round2(row.value)} ${unit} at ${hourStr} (${r.dayType}, status: ${r.operatingStatus}, scheduled hours ${r.operatingHours}).`,
        `Contextual baseline median for ${zone.name} in matching schedule context is ${round2(row.expected)} ${unit} (robust spread ±${round2(row.std)} ${unit}).`,
        `Excess above contextual baseline: +${excess} ${unit} (+${deviationPct}%, robust z = ${round2(row.robustZ)}).`,
        `Recorded occupancy: ${r.occupancy} people; trailing 3-hour mean: ${round2(row.trailingMean3h)} ${unit} (1-hour change: ${row.trailingDelta1h >= 0 ? '+' : ''}${round2(row.trailingDelta1h)} ${unit}).`,
        method === 'isolation_forest'
          ? `Isolation Forest (${modelVersion}) anomaly score = ${score.toFixed(3)}.`
          : `Preliminary statistical fallback (${modelVersion}) score = ${score.toFixed(3)} (insufficient history for tree ensemble).`,
      ];
      if (consecutiveHigh >= 2) {
        evidence.push(`Persistence: ${consecutiveHigh} consecutive anomalous/elevated hourly readings in ${zone.name}.`);
      }
      if (concurrentShared) {
        const peerName = r.zoneId === 'washroom' ? 'Canteen' : 'Washroom';
        evidence.push(`Cross-zone observation: elevated water draw occurred simultaneously in ${peerName} on shared trunk MAIN-W2.`);
      }

      events.push({
        id: `anom_${resource.slice(0, 4)}_${r.id}`,
        readingId: r.id,
        sensorId: r.sensorId,
        zoneId: r.zoneId,
        zoneName: zone.name,
        resourceType: resource,
        timestamp: r.timestamp,
        observedValue: round2(row.value),
        expectedValue: round2(row.expected),
        expectedStd: round2(row.std),
        deviationPercent: deviationPct,
        anomalyScore: score,
        isAnomaly: true,
        severity,
        detectionMethod: method,
        modelVersion,
        wasteFingerprint: fingerprint,
        occupancy: r.occupancy,
        operatingStatus: r.operatingStatus,
        dayType: r.dayType,
        dataSource: r.dataSource,
        summary: `${fingerprint} in ${zone.name}: ${round2(row.value)} ${unit} observed vs ${round2(row.expected)} ${unit} expected (+${deviationPct}%).`,
        evidence,
        hypotheses,
        recommendedAction,
        estimatedExcessValue: excess,
        unit,
        disposition: 'open',
        analystNote: '',
        detectedAt: nowIso,
      });
    }

    prevList.push(row);
    if (prevList.length > 6) prevList.shift();
    byZoneWindow.set(r.zoneId, prevList);
  }

  return events;
}
