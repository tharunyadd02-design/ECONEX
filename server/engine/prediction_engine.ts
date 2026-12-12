import type {
  DayType,
  EarlyWarning,
  PredictionPoint,
  ResourceType,
  SensorConfig,
  SensorReading,
  ZoneId,
} from '../../shared/types.ts';
import { ZONE_MAP, resolveDayType } from '../virtual_sensors/base_sensor.ts';
import { round2 } from '../virtual_sensors/prng.ts';
import { buildContextualBaselines, lookupBaseline } from './feature_engineering.ts';

function solveLinearSystem(a: number[][], b: number[]): number[] {
  const n = b.length;
  const mat = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(mat[row][col]) > Math.abs(mat[pivot][col])) {
        pivot = row;
      }
    }
    if (Math.abs(mat[pivot][col]) < 1e-10) continue;
    const tmp = mat[col];
    mat[col] = mat[pivot];
    mat[pivot] = tmp;

    const div = mat[col][col];
    for (let j = col; j <= n; j++) mat[col][j] /= div;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = mat[row][col];
      for (let j = col; j <= n; j++) mat[row][j] -= factor * mat[col][j];
    }
  }
  return mat.map((row) => (Number.isFinite(row[n]) ? row[n] : 0));
}

function designVector(date: Date, dayType: DayType, config: SensorConfig, baselineMedian: number): number[] {
  const h = date.getUTCHours();
  const inHours = dayType !== 'holiday' && h >= config.operatingStartHour && h < config.operatingEndHour ? 1 : 0;
  const isWeekday = dayType === 'weekday' ? 1 : 0;
  const isWeekend = dayType === 'weekend' ? 1 : 0;
  return [
    1,
    baselineMedian,
    inHours,
    isWeekday,
    isWeekend,
    Math.sin((2 * Math.PI * h) / 24),
    Math.cos((2 * Math.PI * h) / 24),
    Math.sin((4 * Math.PI * h) / 24),
    Math.cos((4 * Math.PI * h) / 24),
  ];
}

function fitRidge(X: number[][], y: number[], lambda = 1.5): number[] {
  const p = X[0].length;
  const xtx = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const xty = new Array<number>(p).fill(0);
  for (let i = 0; i < X.length; i++) {
    const row = X[i];
    const yi = y[i];
    for (let j = 0; j < p; j++) {
      xty[j] += row[j] * yi;
      for (let k = 0; k < p; k++) {
        xtx[j][k] += row[j] * row[k];
      }
    }
  }
  for (let j = 1; j < p; j++) {
    xtx[j][j] += lambda;
  }
  return solveLinearSystem(xtx, xty);
}

function dot(w: number[], x: number[]): number {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i] * x[i];
  return s;
}

export interface ForecastResponse {
  zoneId: ZoneId;
  zoneName: string;
  resourceType: ResourceType;
  unit: 'kWh' | 'L';
  horizonHours: 1 | 6 | 24;
  modelType: string;
  trainingSamples: number;
  holdoutMae: number | null;
  holdoutRmse: number | null;
  points: PredictionPoint[];
  earlyWarnings: EarlyWarning[];
}

export function forecastZoneResource(
  allReadings: SensorReading[],
  config: SensorConfig,
  resource: ResourceType,
  horizonHours: 1 | 6 | 24,
  globalDayTypeOverride: DayType | 'auto' = 'auto',
): ForecastResponse {
  const zoneReadings = allReadings
    .filter((r) => r.zoneId === config.zoneId && !r.isDuplicate)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const zone = ZONE_MAP[config.zoneId];
  const unit: 'kWh' | 'L' = resource === 'electricity' ? 'kWh' : 'L';
  const getVal = (r: SensorReading) => (resource === 'electricity' ? r.electricityKwh : r.waterLitres);

  if (zoneReadings.length === 0) {
    return {
      zoneId: config.zoneId,
      zoneName: zone.name,
      resourceType: resource,
      unit,
      horizonHours,
      modelType: 'Insufficient history (no records)',
      trainingSamples: 0,
      holdoutMae: null,
      holdoutRmse: null,
      points: [],
      earlyWarnings: [],
    };
  }

  const baselines = buildContextualBaselines(zoneReadings, resource);
  const effectiveOverride = config.dayTypeOverride !== 'auto' ? config.dayTypeOverride : globalDayTypeOverride;

  // Train on predominantly clean readings so active leak streaks don't distort expected forecast downward/upward
  const X: number[][] = [];
  const y: number[] = [];
  for (const r of zoneReadings) {
    const val = getVal(r);
    const stat = lookupBaseline(baselines, r, resource);
    if (Math.abs(val - stat.median) / Math.max(0.25, stat.std) <= 3.6 || zoneReadings.length < 30) {
      X.push(designVector(new Date(r.timestamp), r.dayType, config, stat.median));
      y.push(val);
    }
  }

  const useRidge = X.length >= 24;
  const weights = useRidge ? fitRidge(X, y, 2.0) : [];
  const modelType = useRidge
    ? 'Ridge Cyclic-Harmonic + Contextual Baseline Regression'
    : 'Preliminary Contextual Median Fallback';

  // Estimate holdout error on nominal trailing points
  const absErrors: number[] = [];
  const sqErrors: number[] = [];
  const residuals: number[] = [];
  const evalWindow = zoneReadings.slice(-48);
  for (const r of evalWindow) {
    const stat = lookupBaseline(baselines, r, resource);
    const actual = getVal(r);
    const pred = useRidge
      ? Math.max(0, dot(weights, designVector(new Date(r.timestamp), r.dayType, config, stat.median)))
      : stat.median;
    const err = actual - pred;
    if (Math.abs(err) <= stat.std * 4.5) {
      absErrors.push(Math.abs(err));
      sqErrors.push(err * err);
      residuals.push(err);
    }
  }

  const minBandStd = resource === 'electricity' ? (config.zoneId === 'washroom' ? 0.35 : 0.75) : config.zoneId === 'canteen' ? 12 : 5.5;
  const residualStd =
    residuals.length >= 6
      ? Math.max(minBandStd, Math.sqrt(residuals.reduce((a, e) => a + e * e, 0) / (residuals.length - 1)))
      : minBandStd * 1.4;

  const holdoutMae = absErrors.length >= 4 ? round2(absErrors.reduce((a, b) => a + b, 0) / absErrors.length) : null;
  const holdoutRmse = sqErrors.length >= 4 ? round2(Math.sqrt(sqErrors.reduce((a, b) => a + b, 0) / sqErrors.length)) : null;

  const points: PredictionPoint[] = [];
  const earlyWarnings: EarlyWarning[] = [];

  // Trailing 24 hours actual vs fitted prediction
  const historySlice = zoneReadings.slice(-24);
  for (const r of historySlice) {
    const stat = lookupBaseline(baselines, r, resource);
    const actual = getVal(r);
    const pred = round2(
      Math.max(0, useRidge ? dot(weights, designVector(new Date(r.timestamp), r.dayType, config, stat.median)) : stat.median),
    );
    const halfBand = Math.max(minBandStd, 1.645 * residualStd);
    const lower = round2(Math.max(0, pred - halfBand));
    const upper = round2(pred + halfBand);
    const residual = round2(actual - pred);
    const z = residual / Math.max(0.25, residualStd);
    const warn = z >= 2.25 && actual > upper;

    points.push({
      id: `hist_${config.zoneId}_${resource}_${r.timestamp}`,
      zoneId: config.zoneId,
      resourceType: resource,
      timestamp: r.timestamp,
      hourLabel: r.timestamp.slice(11, 16),
      horizonStep: 0,
      predictedValue: pred,
      lowerBound: lower,
      upperBound: upper,
      actualValue: round2(actual),
      residual,
      dataKind: 'historical',
      dataSource: r.dataSource,
      earlyWarning: warn,
      warningReason: warn ? `Incoming reading exceeds 90% forecast envelope by +${round2(actual - upper)} ${unit}.` : null,
      modelType,
    });
  }

  // Detect developing divergence across the last 3 incoming observations for early warnings
  const tail3 = points.slice(-3);
  const latestHist = tail3[tail3.length - 1];
  if (latestHist && latestHist.actualValue !== null && latestHist.residual !== null) {
    const zLatest = latestHist.residual / Math.max(0.25, residualStd);
    const risingStreak =
      tail3.length === 3 &&
      tail3.every((p) => (p.residual ?? 0) > residualStd * 1.35) &&
      (tail3[2].residual ?? 0) >= (tail3[0].residual ?? 0) * 0.8;

    if (zLatest >= 2.1 || risingStreak) {
      earlyWarnings.push({
        id: `ew_${config.zoneId}_${resource}_${latestHist.timestamp}`,
        zoneId: config.zoneId,
        zoneName: zone.name,
        resourceType: resource,
        timestamp: latestHist.timestamp,
        observedOrProjected: latestHist.actualValue,
        expectedPredicted: latestHist.predictedValue,
        upperBound: latestHist.upperBound,
        zScore: round2(zLatest),
        unit,
        classification: 'EARLY WARNING — NOT A CONFIRMED ANOMALY',
        reason: risingStreak
          ? `Three consecutive hourly ${resource} readings tracked above forecast expectation (+${round2(latestHist.residual)} ${unit} latest residual), suggesting a possible developing drift.`
          : `Latest incoming ${resource} reading (${latestHist.actualValue} ${unit}) moved above the 90% predicted upper bound (${latestHist.upperBound} ${unit}).`,
        preventativeCheck:
          resource === 'water'
            ? `Monitor ${zone.waterBranch} over the next 2 sampling intervals and verify taps/valves are shut.`
            : `Check scheduled occupancy and active equipment on ${zone.electricalFeeder} before off-hours begin.`,
      });
    }
  }

  // Forward predictions: 1h, 6h, or 24h
  const lastDate = new Date(zoneReadings[zoneReadings.length - 1].timestamp);
  // Subtle damped drift projection if recent 3 residuals are persistently elevated
  const recentDrift =
    tail3.length >= 2
      ? Math.max(0, tail3.reduce((acc, p) => acc + (p.residual ?? 0), 0) / tail3.length)
      : 0;

  for (let step = 1; step <= horizonHours; step++) {
    const futureDate = new Date(lastDate.getTime() + step * config.samplingIntervalMinutes * 60_000);
    const dayType = resolveDayType(futureDate, effectiveOverride);
    const h = futureDate.getUTCHours();
    const isWithin = dayType !== 'holiday' && h >= config.operatingStartHour && h < config.operatingEndHour;
    const syntheticProbe: SensorReading = {
      ...zoneReadings[zoneReadings.length - 1],
      timestamp: futureDate.toISOString(),
      dayType,
      operatingStatus: isWithin ? 'operating' : config.zoneId === 'lab' ? 'standby' : 'closed',
    };
    const stat = lookupBaseline(baselines, syntheticProbe, resource);
    const expectedBase = Math.max(
      0,
      useRidge ? dot(weights, designVector(futureDate, dayType, config, stat.median)) : stat.median,
    );
    const dampedPersistence = recentDrift > residualStd * 1.4 ? recentDrift * Math.pow(0.68, step) : 0;
    const predicted = round2(Math.max(0, expectedBase + dampedPersistence));
    const halfBand = Math.max(minBandStd, 1.645 * residualStd * Math.sqrt(1 + 0.045 * step));
    const expectedUpper = round2(expectedBase + halfBand);
    const warn = dampedPersistence > residualStd * 1.25 && step <= 3;

    points.push({
      id: `pred_${config.zoneId}_${resource}_s${step}`,
      zoneId: config.zoneId,
      resourceType: resource,
      timestamp: futureDate.toISOString(),
      hourLabel: futureDate.toISOString().slice(11, 16),
      horizonStep: step,
      predictedValue: predicted,
      lowerBound: round2(Math.max(0, expectedBase - halfBand)),
      upperBound: expectedUpper,
      actualValue: null,
      residual: null,
      dataKind: 'predicted',
      dataSource: 'predicted',
      earlyWarning: warn,
      warningReason: warn
        ? `Projected trajectory remains elevated (+${round2(dampedPersistence)} ${unit} momentum) if current draw continues.`
        : null,
      modelType,
    });
  }

  return {
    zoneId: config.zoneId,
    zoneName: zone.name,
    resourceType: resource,
    unit,
    horizonHours,
    modelType,
    trainingSamples: X.length,
    holdoutMae,
    holdoutRmse,
    points,
    earlyWarnings,
  };
}

export function collectAllCampusEarlyWarnings(
  allReadings: SensorReading[],
  configs: SensorConfig[],
  globalDayTypeOverride: DayType | 'auto' = 'auto',
): EarlyWarning[] {
  const warnings: EarlyWarning[] = [];
  for (const cfg of configs) {
    for (const resource of ['electricity', 'water'] as ResourceType[]) {
      const res = forecastZoneResource(allReadings, cfg, resource, 6, globalDayTypeOverride);
      warnings.push(...res.earlyWarnings);
    }
  }
  return warnings.sort((a, b) => b.zScore - a.zScore);
}
