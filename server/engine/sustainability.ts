import type {
  AnomalyEvent,
  LeakageInvestigation,
  RedistributionPlan,
  RedistributionZonePlan,
  SdgAlignmentItem,
  SensorConfig,
  SensorReading,
  SustainabilityResponse,
  WhatIfHourlyPoint,
  WhatIfInput,
  WhatIfResult,
  ZoneGreenScore,
  ZoneId,
} from '../../shared/types.ts';
import { ZONE_MAP } from '../virtual_sensors/base_sensor.ts';
import { round2 } from '../virtual_sensors/prng.ts';
import { ZONE_ORDER } from '../virtual_sensors/sensor_manager.ts';

// Reference efficient consumption per occupant when occupied (used only for transparent comparative scoring)
const TARGET_KWH_PER_OCC: Record<ZoneId, number> = {
  classroom: 0.14,
  lab: 0.36,
  washroom: 0.16,
  seminar: 0.19,
  canteen: 0.16,
};

const TARGET_LITRES_PER_OCC: Record<ZoneId, number> = {
  classroom: 0.28,
  lab: 0.34,
  washroom: 9.8,
  seminar: 0.85,
  canteen: 1.75,
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function simulateWhatIfScenario(
  readings: SensorReading[],
  configs: SensorConfig[],
  input: WhatIfInput,
): WhatIfResult {
  const clean = readings.filter((r) => !r.isDuplicate && (input.zoneId === 'all' || r.zoneId === input.zoneId));
  const cfgByZone = new Map<ZoneId, SensorConfig>(configs.map((c) => [c.zoneId, c]));
  const occFactor = clamp(input.occupancyScalePct, 40, 160) / 100;
  const idleCut = clamp(input.idleHvacLightingReductionPct, 0, 75) / 100;
  const labSleepCut = clamp(input.overnightLabSleepPct, 0, 60) / 100;
  const waterCut = clamp(input.waterFlowRestrictorPct, 0, 40) / 100;

  const hourlyComparison: WhatIfHourlyPoint[] = [];
  let dailyBaseE = 0;
  let dailyPropE = 0;
  let dailyBaseW = 0;
  let dailyPropW = 0;

  const targetZones = input.zoneId === 'all' ? ZONE_ORDER : [input.zoneId];

  for (let h = 0; h < 24; h++) {
    let baseEH = 0;
    let propEH = 0;
    let baseWH = 0;
    let propWH = 0;

    for (const zId of targetZones) {
      const cfg = cfgByZone.get(zId);
      const zRows = clean.filter((r) => r.zoneId === zId && new Date(r.timestamp).getUTCHours() === h);
      if (zRows.length === 0 || !cfg) continue;

      const avgE = zRows.reduce((s, r) => s + r.electricityKwh, 0) / zRows.length;
      const avgW = zRows.reduce((s, r) => s + r.waterLitres, 0) / zRows.length;
      const avgOcc = zRows.reduce((s, r) => s + r.occupancy, 0) / zRows.length;

      // Protected baseline load: lab server racks (3.0 kW min) and canteen cold-chain (2.8 kW min) never shut down
      const protectedBaseE = zId === 'lab' ? 3.0 : zId === 'canteen' ? 2.8 : cfg.baseElectricityKwh * 0.7;
      const protectedBaseW = cfg.baseWaterLitres * 0.7;

      const inProposedHours = h >= input.operatingStartHour && h < input.operatingEndHour;
      const discretionaryE = Math.max(0, avgE - protectedBaseE);
      const discretionaryW = Math.max(0, avgW - protectedBaseW);

      let nextE = avgE;
      let nextW = avgW;

      if (inProposedHours) {
        // Variable load scales moderately with occupancy while keeping base ventilation intact
        const occScaledE = discretionaryE * (0.45 + 0.55 * occFactor);
        const lowOccBoost = avgOcc < cfg.peakOccupancy * 0.15 ? 1 - idleCut * 0.7 : 1 - idleCut * 0.18;
        nextE = protectedBaseE + occScaledE * lowOccBoost;

        const occScaledW = discretionaryW * (0.3 + 0.7 * occFactor);
        // Protect washroom essential hygiene floor (>= 4.0 L/occ)
        const minHygieneW = zId === 'washroom' ? avgOcc * occFactor * ZONE_MAP.washroom.minWaterPerOccupant : 0;
        nextW = Math.max(minHygieneW, protectedBaseW + occScaledW * (1 - waterCut));
      } else {
        // Outside proposed operating window: curtail idle HVAC/lighting and overnight workstation load
        const sleepFactor = zId === 'lab' ? Math.max(idleCut, labSleepCut) : idleCut;
        nextE = protectedBaseE + discretionaryE * (1 - sleepFactor * 0.92);
        // After-hours water curtailment assumes valve interlocks & leak repairs
        nextW = protectedBaseW + discretionaryW * (1 - Math.min(0.82, waterCut + 0.48));
      }

      // Enforce occupied ventilation/lighting safety floor
      if (inProposedHours && avgOcc > 0) {
        const minE = avgOcc * occFactor * ZONE_MAP[zId].minElectricityPerOccupant + protectedBaseE * 0.6;
        nextE = Math.max(nextE, minE);
      }

      baseEH += avgE;
      propEH += nextE;
      baseWH += avgW;
      propWH += nextW;
    }

    dailyBaseE += baseEH;
    dailyPropE += propEH;
    dailyBaseW += baseWH;
    dailyPropW += propWH;

    hourlyComparison.push({
      hour: h,
      hourLabel: `${String(h).padStart(2, '0')}:00`,
      baselineElectricityKwh: round2(baseEH),
      proposedElectricityKwh: round2(propEH),
      baselineWaterLitres: round2(baseWH),
      proposedWaterLitres: round2(propWH),
    });
  }

  const mult = input.horizonDays;
  const baselineElectricityKwh = round2(dailyBaseE * mult);
  const proposedElectricityKwh = round2(dailyPropE * mult);
  const savedElectricityKwh = round2(baselineElectricityKwh - proposedElectricityKwh);
  const baselineWaterLitres = round2(dailyBaseW * mult);
  const proposedWaterLitres = round2(dailyPropW * mult);
  const savedWaterLitres = round2(baselineWaterLitres - proposedWaterLitres);

  const baselineCost = round2(
    baselineElectricityKwh * input.electricityRatePerKwh + (baselineWaterLitres / 1000) * input.waterRatePerKl,
  );
  const proposedCost = round2(
    proposedElectricityKwh * input.electricityRatePerKwh + (proposedWaterLitres / 1000) * input.waterRatePerKl,
  );
  const estimatedCostSavings = round2(baselineCost - proposedCost);
  const estimatedCo2AvoidedKg = round2(savedElectricityKwh * input.emissionFactorKgPerKwh);

  const tradeOffNotes: string[] = [
    'Cold-chain refrigeration in Canteen (≥2.8 kWh/h) and core server-rack UPS load in Computer Laboratory (≥3.0 kWh/h) are protected from curtailment.',
    'Washroom sanitation floor (≥4.0 L/occupant) and active-room ventilation/lighting minima remain enforced in the proposed curve.',
  ];
  if (input.operatingEndHour - input.operatingStartHour < 8) {
    tradeOffNotes.push('Operating window under 8 hours/day may compress lecture and dining turnover; verify timetable capacity before adoption.');
  }
  if (input.occupancyScalePct > 115) {
    tradeOffNotes.push('Higher simulated occupancy increases daytime water and cooling load, partially offsetting idle-hour efficiency gains.');
  }
  if (input.waterFlowRestrictorPct > 30) {
    tradeOffNotes.push('Flow reduction above 30% requires low-flow aerators/dual-flush retrofits to avoid impacting kitchen rinsing times.');
  }

  return {
    input,
    horizonDays: mult,
    baselineElectricityKwh,
    proposedElectricityKwh,
    savedElectricityKwh,
    electricitySavingsPct: baselineElectricityKwh > 0 ? round2((savedElectricityKwh / baselineElectricityKwh) * 100) : 0,
    baselineWaterLitres,
    proposedWaterLitres,
    savedWaterLitres,
    waterSavingsPct: baselineWaterLitres > 0 ? round2((savedWaterLitres / baselineWaterLitres) * 100) : 0,
    baselineCost,
    proposedCost,
    estimatedCostSavings,
    estimatedCo2AvoidedKg,
    hourlyComparison,
    essentialServiceCheck: 'Protected floors active (servers, refrigeration, active ventilation & washroom hygiene preserved).',
    tradeOffNotes,
    label: 'ESTIMATED SIMULATION SCENARIO',
  };
}

export function buildRedistributionPlan(readings: SensorReading[], configs: SensorConfig[], electricityRate = 0.14): RedistributionPlan {
  const clean = readings.filter((r) => !r.isDuplicate && r.dayType === 'weekday');
  const source = clean.length >= 24 ? clean : readings.filter((r) => !r.isDuplicate);
  const zones: RedistributionZonePlan[] = [];

  for (const cfg of configs) {
    const zRows = source.filter((r) => r.zoneId === cfg.zoneId);
    const currentActiveHours: number[] = [];
    const lowUtilizationHours: number[] = [];
    const utilList: number[] = [];
    let dailyKwhSaved = 0;
    let dailyLitresSaved = 0;

    for (let h = cfg.operatingStartHour; h < cfg.operatingEndHour; h++) {
      currentActiveHours.push(h);
      const hRows = zRows.filter((r) => new Date(r.timestamp).getUTCHours() === h);
      const meanOcc = hRows.length > 0 ? hRows.reduce((s, r) => s + r.occupancy, 0) / hRows.length : 0;
      const util = (meanOcc / Math.max(1, cfg.peakOccupancy)) * 100;
      utilList.push(util);
      if (util < 28 && cfg.zoneId !== 'washroom') {
        lowUtilizationHours.push(h);
        const meanE = hRows.length > 0 ? hRows.reduce((s, r) => s + r.electricityKwh, 0) / hRows.length : cfg.baseElectricityKwh;
        const meanW = hRows.length > 0 ? hRows.reduce((s, r) => s + r.waterLitres, 0) / hRows.length : cfg.baseWaterLitres;
        const protectedE = cfg.zoneId === 'lab' ? 3.2 : cfg.zoneId === 'canteen' ? 3.0 : cfg.baseElectricityKwh;
        dailyKwhSaved += Math.max(0, (meanE - protectedE) * 0.65);
        dailyLitresSaved += Math.max(0, (meanW - cfg.baseWaterLitres) * 0.25);
      }
    }

    const recommendedActiveHours = currentActiveHours.filter((h) => !lowUtilizationHours.includes(h));
    const avgUtilizationPct = utilList.length > 0 ? round2(utilList.reduce((a, b) => a + b, 0) / utilList.length) : 0;

    const rationaleMap: Record<ZoneId, string> = {
      classroom:
        lowUtilizationHours.length > 0
          ? `Hours ${lowUtilizationHours.map((h) => `${String(h).padStart(2, '0')}:00`).join(', ')} average under 28% capacity; switch HVAC/lighting to setback during recess gaps.`
          : 'Timetable occupancy is well packed across active hours; maintain current block schedule.',
      lab:
        lowUtilizationHours.length > 0
          ? `Enable automated workstation sleep & zone AC setback during low-use hours while retaining protected server rack power.`
          : 'Lab utilization stays consistent across scheduled practical hours.',
      washroom: 'Essential campus sanitation facility — operating hours are NOT reduced by redistribution logic.',
      seminar:
        lowUtilizationHours.length > 0
          ? `Event hall averages ${avgUtilizationPct}% utilization across open hours; consolidate HVAC pre-cooling strictly to scheduled event windows instead of all-day conditioning.`
          : 'Event scheduling is densely aligned with operating hours.',
      canteen:
        lowUtilizationHours.length > 0
          ? `Non-meal trough hours (${lowUtilizationHours.map((h) => `${String(h).padStart(2, '0')}:00`).join(', ')}) can shift to beverage-only low-power mode while holding cold-chain circuits live.`
          : 'Meal service demand justifies full continuous kitchen schedule.',
    };

    const protectedNoteMap: Record<ZoneId, string> = {
      classroom: 'Active class periods unaffected.',
      lab: 'Server rack, switches & UPS excluded from sleep schedule.',
      washroom: 'Protected essential service — full access retained.',
      seminar: '1-hour pre-event ventilation prep preserved.',
      canteen: 'Commercial refrigeration circuits remain energized 24/7.',
    };

    zones.push({
      zoneId: cfg.zoneId,
      zoneName: cfg.zoneName,
      currentActiveHours,
      recommendedActiveHours,
      lowUtilizationHours,
      hoursTrimmedPerDay: currentActiveHours.length - recommendedActiveHours.length,
      avgUtilizationPct,
      estimatedDailyKwhSaved: round2(dailyKwhSaved),
      estimatedDailyLitresSaved: round2(dailyLitresSaved),
      rationale: rationaleMap[cfg.zoneId],
      protectedServiceNote: protectedNoteMap[cfg.zoneId],
    });
  }

  const totalDailyHoursSaved = zones.reduce((s, z) => s + z.hoursTrimmedPerDay, 0);
  const totalDailyKwhSaved = round2(zones.reduce((s, z) => s + z.estimatedDailyKwhSaved, 0));
  const totalDailyLitresSaved = round2(zones.reduce((s, z) => s + z.estimatedDailyLitresSaved, 0));
  const totalMonthlyCostSaved = round2(totalDailyKwhSaved * 22 * electricityRate + (totalDailyLitresSaved * 22 / 1000) * 1.8);

  return {
    generatedAt: new Date().toISOString(),
    totalDailyHoursSaved,
    totalDailyKwhSaved,
    totalDailyLitresSaved,
    totalMonthlyCostSaved,
    zones,
    disclaimer: 'Estimated weekday schedule-consolidation potential computed from historical simulated/imported occupancy profiles.',
  };
}

export function buildSustainabilityReport(
  readings: SensorReading[],
  anomalies: AnomalyEvent[],
  leakages: LeakageInvestigation[],
): SustainabilityResponse {
  const clean = readings.filter((r) => !r.isDuplicate).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const nowIso = new Date().toISOString();
  const midpoint = Math.floor(clean.length / 2);
  const earlierSlice = clean.slice(0, midpoint);
  const recentSlice = clean.slice(midpoint);

  const rawScores: ZoneGreenScore[] = ZONE_ORDER.map((zId) => {
    const meta = ZONE_MAP[zId];
    const zRows = clean.filter((r) => r.zoneId === zId);
    const occRows = zRows.filter((r) => r.occupancy > 0);
    const occSum = occRows.reduce((s, r) => s + r.occupancy, 0);
    const kwhPerOcc = occSum >= 5 ? occRows.reduce((s, r) => s + r.electricityKwh, 0) / occSum : null;
    const litresPerOcc = occSum >= 5 ? occRows.reduce((s, r) => s + r.waterLitres, 0) / occSum : null;

    // 1. Occupancy-normalized efficiency (30 pts)
    const eRatio = kwhPerOcc !== null ? kwhPerOcc / TARGET_KWH_PER_OCC[zId] : 1.0;
    const wRatio = litresPerOcc !== null ? litresPerOcc / TARGET_LITRES_PER_OCC[zId] : 1.0;
    const avgRatio = (clamp(eRatio, 0.7, 2.2) + clamp(wRatio, 0.7, 2.2)) / 2;
    const efficiencySubScore = round2(clamp(30 * (1.35 - 0.38 * avgRatio), 6, 30));

    // 2. Off-hours restraint (30 pts) — subtract legitimate continuous server/fridge loads
    const offRows = zRows.filter((r) => r.operatingStatus === 'closed' || (r.operatingStatus === 'standby' && r.occupancy === 0));
    const expectedOffE = zId === 'lab' ? 3.55 : zId === 'canteen' ? 3.2 : zId === 'seminar' ? 1.15 : zId === 'classroom' ? 0.65 : 0.4;
    const expectedOffW = zId === 'canteen' ? 3.6 : zId === 'washroom' ? 2.4 : 1.4;
    const avgOffExcessE =
      offRows.length > 0 ? offRows.reduce((s, r) => s + Math.max(0, r.electricityKwh - expectedOffE), 0) / offRows.length : 0;
    const avgOffExcessW =
      offRows.length > 0 ? offRows.reduce((s, r) => s + Math.max(0, r.waterLitres - expectedOffW), 0) / offRows.length : 0;
    const ePenalty = Math.min(18, avgOffExcessE * 3.1);
    const wPenalty = Math.min(18, avgOffExcessW * 0.34);
    const offHoursRestraintSubScore = round2(clamp(30 - ePenalty - wPenalty, 4, 30));

    // 3. Anomaly & waste control (20 pts)
    const openAnoms = anomalies.filter((a) => a.zoneId === zId && a.disposition !== 'dismissed_expected');
    const weightedCount = openAnoms.reduce((s, a) => s + (a.severity === 'critical' ? 2.2 : a.severity === 'high' ? 1.4 : 0.8), 0);
    const anomalyControlSubScore = round2(clamp(20 - weightedCount * 1.35, 2, 20));

    // 4. Essential-service adequacy guard (20 pts) — penalize artificially under-supplied active rooms!
    const lowElecService = kwhPerOcc !== null && kwhPerOcc < meta.minElectricityPerOccupant;
    const lowWaterService = litresPerOcc !== null && litresPerOcc < meta.minWaterPerOccupant;
    const compliant = !lowElecService && !lowWaterService;
    const essentialServiceSubScore = compliant ? 20 : lowElecService && lowWaterService ? 4 : 9;
    const essentialServiceNote = compliant
      ? `Meets occupied adequacy floors (≥${meta.minElectricityPerOccupant} kWh/occ, ≥${meta.minWaterPerOccupant} L/occ).`
      : `Below occupied adequacy floor (${lowElecService ? 'ventilation/lighting' : ''}${lowElecService && lowWaterService ? ' & ' : ''}${lowWaterService ? 'hygiene water' : ''}) — score capped to discourage unsafe cutbacks.`;

    let total = efficiencySubScore + offHoursRestraintSubScore + anomalyControlSubScore + essentialServiceSubScore;
    if (!compliant) total = Math.min(total, 62);

    // Improvement rate: recent off-hours + excess anomaly index vs earlier half (negative % = reduced waste = better)
    const calcOffWaste = (slice: SensorReading[]) => {
      const sub = slice.filter((r) => r.zoneId === zId && (r.operatingStatus === 'closed' || r.occupancy === 0));
      if (sub.length === 0) return 0;
      return sub.reduce((s, r) => s + Math.max(0, r.electricityKwh - expectedOffE) * 6 + Math.max(0, r.waterLitres - expectedOffW), 0) / sub.length;
    };
    const prevWaste = calcOffWaste(earlierSlice);
    const currWaste = calcOffWaste(recentSlice);
    const recentWasteChangePct = prevWaste > 1.5 ? round2(((currWaste - prevWaste) / prevWaste) * 100) : currWaste > 4 ? round2(currWaste * 3.5) : 0;

    return {
      zoneId: zId,
      zoneName: meta.name,
      zoneCode: meta.code,
      totalScore: round2(total),
      efficiencySubScore,
      offHoursRestraintSubScore,
      anomalyControlSubScore,
      essentialServiceSubScore,
      essentialServiceCompliant: compliant,
      essentialServiceNote,
      recentWasteChangePct,
      improvementRank: 1,
      meanKwhPerOccupant: kwhPerOcc !== null ? Math.round(kwhPerOcc * 1000) / 1000 : null,
      meanLitresPerOccupant: litresPerOcc !== null ? round2(litresPerOcc) : null,
      openAnomalyCount: openAnoms.length,
      formulaSummary: `Efficiency (${efficiencySubScore}/30) + Off-Hours Restraint (${offHoursRestraintSubScore}/30) + Anomaly Control (${anomalyControlSubScore}/20) + Service Adequacy (${essentialServiceSubScore}/20)`,
    };
  });

  // Rank competition fairly: compliant zones rank ahead of non-compliant; then lowest waste change % (biggest improvement), tie-break by totalScore
  const ranked = [...rawScores].sort((a, b) => {
    if (a.essentialServiceCompliant !== b.essentialServiceCompliant) return a.essentialServiceCompliant ? -1 : 1;
    if (Math.abs(a.recentWasteChangePct - b.recentWasteChangePct) >= 1) return a.recentWasteChangePct - b.recentWasteChangePct;
    return b.totalScore - a.totalScore;
  });
  ranked.forEach((item, idx) => {
    const target = rawScores.find((z) => z.zoneId === item.zoneId);
    if (target) target.improvementRank = idx + 1;
  });

  const activeLeaks = leakages.filter((l) => l.status !== 'resolved');
  const totalEstWastedWater = round2(
    activeLeaks.filter((l) => l.scope === 'zone').reduce((s, l) => s + l.estimatedWastedLitres, 0) ||
      anomalies.filter((a) => a.resourceType === 'water' && a.disposition !== 'dismissed_expected').reduce((s, a) => s + a.estimatedExcessValue, 0),
  );
  const totalEstExcessKwh = round2(
    anomalies.filter((a) => a.resourceType === 'electricity' && a.disposition !== 'dismissed_expected').reduce((s, a) => s + a.estimatedExcessValue, 0),
  );
  const totalWaterAll = round2(clean.reduce((s, r) => s + r.waterLitres, 0));
  const totalElecAll = round2(clean.reduce((s, r) => s + r.electricityKwh, 0));
  const campusMeanScore = round2(rawScores.reduce((s, z) => s + z.totalScore, 0) / rawScores.length);

  const sdgs: SdgAlignmentItem[] = [
    {
      goalNumber: 6,
      title: 'Clean Water and Sanitation',
      metricLabel: 'Estimated avoidable excess water',
      metricValue: `${totalEstWastedWater} L (${activeLeaks.length} open case${activeLeaks.length === 1 ? '' : 's'})`,
      metricSource: 'ESTIMATED from simulated / stored readings',
      detectedProblem:
        activeLeaks.length > 0
          ? `Persistent unusual water flow flagged on ${Array.from(new Set(activeLeaks.flatMap((l) => l.affectedZoneNames))).join(', ')}.`
          : 'No persistent leakage streak currently open; routine monitoring active.',
      recommendedAction: 'Inspect flagged valves/fixtures during zero-occupancy windows and verify shared trunk MAIN-W2 balance.',
      estimatedImprovement:
        totalEstWastedWater > 0
          ? `Up to ${round2(totalEstWastedWater * 0.75)}–${totalEstWastedWater} L recoverable per comparable window (ESTIMATED).`
          : 'Maintain 10–15% buffer savings with preventive aerator audits (ESTIMATED).',
    },
    {
      goalNumber: 7,
      title: 'Affordable and Clean Energy',
      metricLabel: 'Flagged excess electricity draw',
      metricValue: `${totalEstExcessKwh} kWh of ${totalElecAll} kWh stored`,
      metricSource: 'ESTIMATED from simulated / stored readings',
      detectedProblem:
        totalEstExcessKwh > 0
          ? 'Unoccupied HVAC/lighting and overnight workstation loads elevated electricity draw above contextual baselines.'
          : 'All zones tracking within contextual electricity envelopes.',
      recommendedAction: 'Enforce timetable-coupled HVAC cutoff in Classroom/Seminar Hall and automated workstation sleep in Lab (keeping servers protected).',
      estimatedImprovement: `Estimated ${round2(totalEstExcessKwh * 0.8)} kWh & ${round2(totalEstExcessKwh * 0.8 * 0.42)} kg CO₂e avoidable (at 0.42 kg/kWh local factor).`,
    },
    {
      goalNumber: 11,
      title: 'Sustainable Cities and Communities',
      metricLabel: 'Mean Campus Green Zone Score',
      metricValue: `${campusMeanScore} / 100`,
      metricSource: 'Transparent internal rubric (not certified)',
      detectedProblem: `Lowest-scoring zone: ${[...rawScores].sort((a, b) => a.totalScore - b.totalScore)[0]?.zoneName ?? 'N/A'} (driven by off-hours residual and open events).`,
      recommendedAction: 'Use weekly zone comparisons and schedule redistribution plans in AI Decision Laboratory for evidence-based facility planning.',
      estimatedImprovement: 'Projected +8 to +15 point campus score uplift after closing off-hours waste windows (ESTIMATED).',
    },
    {
      goalNumber: 12,
      title: 'Responsible Consumption and Production',
      metricLabel: 'Open waste-fingerprint events',
      metricValue: `${anomalies.filter((a) => a.disposition !== 'dismissed_expected').length} flagged events (${totalWaterAll} L / ${totalElecAll} kWh audited)`,
      metricSource: 'Offline Isolation Forest & contextual audit',
      detectedProblem: 'Repeated empty-room and after-hours resource signatures reveal controllable operational waste patterns.',
      recommendedAction: 'Publish fair improvement-based competition scores (with essential-service floor protection) and review weekly CSV/PDF evidence logs.',
      estimatedImprovement: '6%–14% recurring reduction in non-essential off-hours consumption (ESTIMATED).',
    },
  ];

  const recommendations: SustainabilityResponse['recommendations'] = [];
  for (const leak of activeLeaks.slice(0, 2)) {
    recommendations.push({
      id: `rec_${leak.id}`,
      zoneId: leak.affectedZones.length === 1 ? leak.affectedZones[0] : 'campus',
      zoneName: leak.affectedZoneNames.join(' + '),
      priority: leak.confidenceLevel === 'high' ? 'high' : 'medium',
      resource: 'water',
      title: `Investigate ${leak.label.toLowerCase()} on ${leak.waterBranch}`,
      evidence: `${leak.observedTotalLitres} L observed vs ${leak.expectedTotalLitres} L expected across ${leak.durationHours}h.`,
      action: leak.recommendation,
      estimatedImpact: `~${leak.estimatedWastedLitres} L avoidable water loss (ESTIMATED)`,
    });
  }

  for (const z of [...rawScores].sort((a, b) => a.offHoursRestraintSubScore - b.offHoursRestraintSubScore).slice(0, 3)) {
    if (z.offHoursRestraintSubScore >= 27) continue;
    const zElecExcess = round2(
      anomalies
        .filter((a) => a.zoneId === z.zoneId && a.resourceType === 'electricity' && a.disposition !== 'dismissed_expected')
        .reduce((s, a) => s + a.estimatedExcessValue, 0),
    );
    if (zElecExcess > 0) {
      recommendations.push({
        id: `rec_elec_${z.zoneId}`,
        zoneId: z.zoneId,
        zoneName: z.zoneName,
        priority: zElecExcess >= 18 ? 'high' : 'medium',
        resource: 'electricity',
        title: `Eliminate off-hours idle electricity draw in ${z.zoneName}`,
        evidence: `Off-hours restraint sub-score is ${z.offHoursRestraintSubScore}/30 with ${zElecExcess} kWh flagged above baseline.`,
        action:
          z.zoneId === 'lab'
            ? 'Deploy automated sleep timer on student workstations after 19:00 while isolating server rack circuit.'
            : z.zoneId === 'canteen'
              ? 'Add closing checklist breaker cutoff for cooking exhaust/ovens while leaving cold-chain energized.'
              : 'Install occupancy/timetable interlock relay for HVAC and overhead LED lighting banks.',
        estimatedImpact: `~${round2(zElecExcess * 0.85)} kWh saved (~${round2(zElecExcess * 0.85 * 0.42)} kg CO₂e, ESTIMATED)`,
      });
    }
  }

  if (recommendations.length === 0) {
    recommendations.push({
      id: 'rec_nominal',
      zoneId: 'campus',
      zoneName: 'All Five Zones',
      priority: 'low',
      resource: 'both',
      title: 'Maintain preventive calibration and monthly sub-meter audit',
      evidence: `Campus mean Green Zone Score is ${campusMeanScore}/100 with low off-hours variance.`,
      action: 'Export the weekly PDF evidence log and archive a baseline snapshot once real physical sub-meters are paired.',
      estimatedImpact: 'Sustains baseline efficiency and supports early drift detection.',
    });
  }

  return {
    calculatedAt: nowIso,
    campusMeanScore,
    zoneScores: rawScores,
    sdgs,
    recommendations,
    disclaimer:
      'ECONEX maps operational indicators to UN SDGs 6, 7, 11, and 12 for educational and engineering analysis only. Scores and savings are internal estimates derived from simulated or user-imported data and do not represent official UN certification or verified sustainability impact.',
  };
}
