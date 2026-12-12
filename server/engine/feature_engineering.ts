import type { DayType, OperatingStatus, ResourceType, SensorReading, ZoneId } from '../../shared/types.ts';

export const ZONE_INDEX: Record<ZoneId, number> = {
  classroom: 0,
  lab: 1,
  washroom: 2,
  seminar: 3,
  canteen: 4,
};

const DAY_TYPE_CODE: Record<DayType, number> = {
  weekday: 0,
  weekend: 1,
  holiday: 2,
};

const OP_STATUS_CODE: Record<OperatingStatus, number> = {
  closed: 0,
  standby: 1,
  operating: 2,
  event: 3,
};

export interface BaselineStat {
  median: number;
  mean: number;
  std: number;
  q1: number;
  q3: number;
  count: number;
}

export interface ContextualBaselines {
  exact: Map<string, BaselineStat>;
  hourGroup: Map<string, BaselineStat>;
  statusGroup: Map<string, BaselineStat>;
  zoneGlobal: Map<string, BaselineStat>;
}

export const ML_FEATURE_NAMES = [
  'value_raw',
  'contextual_residual',
  'contextual_robust_z',
  'value_to_expected_ratio',
  'hour_sin',
  'hour_cos',
  'dow_sin',
  'dow_cos',
  'day_type_code',
  'occupancy_norm',
  'operating_status_code',
  'is_unoccupied_draw_ratio',
  'trailing_mean_3h_ratio',
  'trailing_delta_1h_z',
];

const MAX_OCCUPANCY_REF: Record<ZoneId, number> = {
  classroom: 60,
  lab: 48,
  washroom: 24,
  seminar: 160,
  canteen: 220,
};

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function computeRobustStat(values: number[], minFloorStd: number): BaselineStat {
  if (values.length === 0) {
    return { median: 0, mean: 0, std: minFloorStd, q1: 0, q3: 0, count: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;

  const absDevs = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = quantile(absDevs, 0.5);
  // Consistent estimator for Gaussian std from MAD, falling back to IQR and variance when MAD collapses
  const iqrStd = (q3 - q1) / 1.349;
  const madStd = mad * 1.4826;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / Math.max(1, values.length - 1);
  const std = Math.max(minFloorStd, madStd > 0.01 ? madStd : iqrStd > 0.01 ? iqrStd : Math.sqrt(variance) * 0.7);

  return { median, mean, std, q1, q3, count: values.length };
}

function readingValue(r: SensorReading, resource: ResourceType): number {
  return resource === 'electricity' ? r.electricityKwh : r.waterLitres;
}

function floorStd(zoneId: ZoneId, resource: ResourceType): number {
  if (resource === 'electricity') {
    return zoneId === 'canteen' || zoneId === 'seminar' ? 0.95 : zoneId === 'lab' ? 0.55 : 0.35;
  }
  return zoneId === 'canteen' ? 9.5 : zoneId === 'washroom' ? 4.5 : zoneId === 'seminar' ? 3.2 : 1.4;
}

export function buildContextualBaselines(readings: SensorReading[], resource: ResourceType): ContextualBaselines {
  const exactBuckets = new Map<string, number[]>();
  const hourBuckets = new Map<string, number[]>();
  const statusBuckets = new Map<string, number[]>();
  const zoneBuckets = new Map<string, number[]>();

  const push = (map: Map<string, number[]>, key: string, value: number) => {
    const arr = map.get(key);
    if (arr) arr.push(value);
    else map.set(key, [value]);
  };

  for (const r of readings) {
    if (r.isDuplicate) continue;
    const v = readingValue(r, resource);
    const hour = new Date(r.timestamp).getUTCHours();
    const hourBlock = Math.floor(hour / 2);
    push(exactBuckets, `${r.zoneId}|${r.dayType}|${r.operatingStatus}|${hour}`, v);
    push(hourBuckets, `${r.zoneId}|${r.dayType}|${r.operatingStatus}|b${hourBlock}`, v);
    push(statusBuckets, `${r.zoneId}|${r.dayType}|${r.operatingStatus}`, v);
    push(zoneBuckets, r.zoneId, v);
  }

  const finalize = (src: Map<string, number[]>): Map<string, BaselineStat> => {
    const out = new Map<string, BaselineStat>();
    for (const [key, vals] of src.entries()) {
      const zoneId = key.split('|')[0] as ZoneId;
      out.set(key, computeRobustStat(vals, floorStd(zoneId, resource)));
    }
    return out;
  };

  return {
    exact: finalize(exactBuckets),
    hourGroup: finalize(hourBuckets),
    statusGroup: finalize(statusBuckets),
    zoneGlobal: finalize(zoneBuckets),
  };
}

export function lookupBaseline(
  baselines: ContextualBaselines,
  reading: SensorReading,
  resource: ResourceType,
): BaselineStat {
  const hour = new Date(reading.timestamp).getUTCHours();
  const hourBlock = Math.floor(hour / 2);

  const exact = baselines.exact.get(`${reading.zoneId}|${reading.dayType}|${reading.operatingStatus}|${hour}`);
  if (exact && exact.count >= 4) return exact;

  const block = baselines.hourGroup.get(`${reading.zoneId}|${reading.dayType}|${reading.operatingStatus}|b${hourBlock}`);
  if (block && block.count >= 5) return block;

  const status = baselines.statusGroup.get(`${reading.zoneId}|${reading.dayType}|${reading.operatingStatus}`);
  if (status && status.count >= 3) return status;

  // Fallback for holiday or unseen day types: compare against weekend same operating status if present
  const weekendFallback = baselines.statusGroup.get(`${reading.zoneId}|weekend|${reading.operatingStatus}`);
  if (weekendFallback && weekendFallback.count >= 3) return weekendFallback;

  const global = baselines.zoneGlobal.get(reading.zoneId);
  if (global) return global;

  return { median: readingValue(reading, resource), mean: readingValue(reading, resource), std: floorStd(reading.zoneId, resource), q1: 0, q3: 0, count: 0 };
}

export interface EngineeredRow {
  reading: SensorReading;
  value: number;
  expected: number;
  std: number;
  residual: number;
  robustZ: number;
  trailingMean3h: number;
  trailingDelta1h: number;
  features: number[];
}

export function buildEngineeredRows(
  readings: SensorReading[],
  resource: ResourceType,
  baselines: ContextualBaselines,
): EngineeredRow[] {
  const sorted = [...readings]
    .filter((r) => !r.isDuplicate)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const recentByZone = new Map<ZoneId, number[]>();
  const rows: EngineeredRow[] = [];

  for (const r of sorted) {
    const val = readingValue(r, resource);
    const stat = lookupBaseline(baselines, r, resource);
    const expected = stat.median;
    const std = stat.std;
    const residual = val - expected;
    const robustZ = residual / Math.max(0.2, std);

    const history = recentByZone.get(r.zoneId) ?? [];
    const prev1 = history.length >= 1 ? history[history.length - 1] : expected;
    const last3 = history.slice(-3);
    const trailingMean3h = last3.length > 0 ? last3.reduce((a, b) => a + b, 0) / last3.length : expected;
    const trailingDelta1h = val - prev1;

    const dt = new Date(r.timestamp);
    const hour = dt.getUTCHours();
    const dow = dt.getUTCDay();
    const occNorm = r.occupancy / MAX_OCCUPANCY_REF[r.zoneId];
    const ratio = (val + 0.5) / (expected + 0.5);
    const unoccupiedDrawRatio = r.occupancy === 0 ? Math.max(0, residual) / Math.max(0.5, expected + std) : 0;

    rows.push({
      reading: r,
      value: val,
      expected,
      std,
      residual,
      robustZ,
      trailingMean3h,
      trailingDelta1h,
      features: [
        val,
        residual,
        robustZ,
        ratio,
        Math.sin((2 * Math.PI * hour) / 24),
        Math.cos((2 * Math.PI * hour) / 24),
        Math.sin((2 * Math.PI * dow) / 7),
        Math.cos((2 * Math.PI * dow) / 7),
        DAY_TYPE_CODE[r.dayType] ?? 0,
        occNorm,
        OP_STATUS_CODE[r.operatingStatus] ?? 0,
        unoccupiedDrawRatio,
        (trailingMean3h + 0.5) / (expected + 0.5),
        trailingDelta1h / Math.max(0.3, std),
      ],
    });

    history.push(val);
    if (history.length > 6) history.shift();
    recentByZone.set(r.zoneId, history);
  }

  return rows;
}
