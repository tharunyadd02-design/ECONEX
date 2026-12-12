import type { SupabaseClient } from '@supabase/supabase-js';
import type { ZoneId } from '../../shared/types.ts';

export type WokwiMetricKey =
  | 'occupancy'
  | 'light_level'
  | 'light_status'
  | 'fan_status'
  | 'temperature'
  | 'humidity'
  | 'electricity_usage'
  | 'water_flow';

export type WokwiTimelineMetric =
  | 'electricity_usage'
  | 'water_flow'
  | 'temperature'
  | 'humidity'
  | 'light_level'
  | 'occupancy';

export type WokwiTimelineWindow = 24 | 48 | 72 | 'all';

export const SUPABASE_ZONE_ID_TO_APP_ZONE: Record<number, ZoneId> = {
  1: 'classroom',
  2: 'lab',
  3: 'washroom',
  4: 'seminar',
  5: 'canteen',
};

export const APP_ZONE_TO_SUPABASE_ZONE_ID: Record<ZoneId, number> = {
  classroom: 1,
  lab: 2,
  washroom: 3,
  seminar: 4,
  canteen: 5,
};

export interface WokwiMeasuredValue {
  value: number;
  unit: string;
  recordedAt: string;
  rawSensorType: string;
}

export interface WokwiRawSample {
  id: string;
  zoneId: number;
  appZoneId: ZoneId | null;
  zoneName: string;
  sensorType: string;
  metric: WokwiMetricKey;
  value: number;
  unit: string;
  sourceLabel: string;
  recordedAt: string;
  recordedAtMs: number;
}

export interface WokwiZoneSnapshot {
  zoneId: number;
  appZoneId: ZoneId | null;
  zoneName: string;
  hasData: boolean;
  readingCount: number;
  occupancy: number | null;
  lightLevel: WokwiMeasuredValue | null;
  lightStatus: boolean | null;
  fanStatus: boolean | null;
  temperature: WokwiMeasuredValue | null;
  humidity: WokwiMeasuredValue | null;
  electricityUsage: WokwiMeasuredValue | null;
  waterFlow: WokwiMeasuredValue | null;
  lastRecordedAt: string | null;
  sourceLabel: string;
}

export interface WokwiAlertItem {
  id: string;
  zoneId: number;
  appZoneId: ZoneId | null;
  zoneName: string;
  alertType: string;
  message: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  sourceLabel: string;
  createdAt: string | null;
}

export interface WokwiTelemetrySnapshot {
  zones: WokwiZoneSnapshot[];
  byAppZone: Record<ZoneId, WokwiZoneSnapshot | null>;
  samples: WokwiRawSample[];
  alerts: WokwiAlertItem[];
  activeZoneCount: number;
  readingRowsLoaded: number;
  rawRowsReturned: number;
  totalReadingCount: number | null;
  totalAlertCount: number | null;
  latestRecordedAt: string | null;
  earliestRecordedAt: string | null;
  distinctSources: string[];
  unmappedSensorTypes: string[];
  zonesTableUsed: 'campus_zones' | 'fallback';
  alertsNote: string | null;
  fetchedAt: string;
}

export interface WokwiTimelinePoint {
  bucketKey: string;
  label: string;
  value: number;
  unit: string;
  sampleCount: number;
  zoneCount: number;
}

export interface WokwiZoneComparisonPoint {
  zoneId: number;
  appZoneId: ZoneId | null;
  zoneName: string;
  shortLabel: string;
  value: number | null;
  unit: string;
}

const DEFAULT_ZONES: Array<{ id: number; zone_name: string }> = [
  { id: 1, zone_name: 'Classroom' },
  { id: 2, zone_name: 'Computer Laboratory' },
  { id: 3, zone_name: 'Washroom' },
  { id: 4, zone_name: 'Seminar Hall' },
  { id: 5, zone_name: 'Canteen' },
];

const SHORT_ZONE_LABELS: Record<number, string> = {
  1: 'Classroom',
  2: 'Lab',
  3: 'Washroom',
  4: 'Seminar Hall',
  5: 'Canteen',
};

const ZONE_PREFIXES: Array<{ prefix: string; zoneId: number }> = [
  { prefix: 'computer_laboratory_', zoneId: 2 },
  { prefix: 'computerlaboratory_', zoneId: 2 },
  { prefix: 'computer_lab_', zoneId: 2 },
  { prefix: 'computerlab_', zoneId: 2 },
  { prefix: 'laboratory_', zoneId: 2 },
  { prefix: 'lab_', zoneId: 2 },
  { prefix: 'seminar_hall_', zoneId: 4 },
  { prefix: 'seminarhall_', zoneId: 4 },
  { prefix: 'seminar_', zoneId: 4 },
  { prefix: 'classroom_', zoneId: 1 },
  { prefix: 'class_', zoneId: 1 },
  { prefix: 'washroom_', zoneId: 3 },
  { prefix: 'restroom_', zoneId: 3 },
  { prefix: 'canteen_', zoneId: 5 },
  { prefix: 'cafeteria_', zoneId: 5 },
];

const METRIC_SYNONYMS: Record<string, WokwiMetricKey> = {
  occupancy: 'occupancy',
  people_count: 'occupancy',
  occupants: 'occupancy',
  motion: 'occupancy',
  light_level: 'light_level',
  lightlevel: 'light_level',
  ambient_light: 'light_level',
  lux: 'light_level',
  ldr: 'light_level',
  illuminance: 'light_level',
  light_status: 'light_status',
  lightstatus: 'light_status',
  lights_status: 'light_status',
  light: 'light_status',
  lights: 'light_status',
  lights_on: 'light_status',
  fan_status: 'fan_status',
  fanstatus: 'fan_status',
  fans_status: 'fan_status',
  fan: 'fan_status',
  fans: 'fan_status',
  fan_on: 'fan_status',
  temperature: 'temperature',
  temp: 'temperature',
  temp_c: 'temperature',
  humidity: 'humidity',
  humidity_pct: 'humidity',
  rh: 'humidity',
  electricity_usage: 'electricity_usage',
  electricityusage: 'electricity_usage',
  electricity_kwh: 'electricity_usage',
  electricity: 'electricity_usage',
  power_usage: 'electricity_usage',
  power: 'electricity_usage',
  power_kwh: 'electricity_usage',
  energy_usage: 'electricity_usage',
  energy: 'electricity_usage',
  water_flow: 'water_flow',
  waterflow: 'water_flow',
  water_flow_lpm: 'water_flow',
  flow_rate: 'water_flow',
  water_usage: 'water_flow',
  water: 'water_flow',
  water_litres: 'water_flow',
  water_liters: 'water_flow',
};

export const WOKWI_DEFAULT_UNITS: Record<WokwiMetricKey, string> = {
  occupancy: 'count',
  light_level: 'lux',
  light_status: 'state',
  fan_status: 'state',
  temperature: '°C',
  humidity: '%',
  electricity_usage: 'kWh',
  water_flow: 'L/min',
};

export const WOKWI_METRIC_LABELS: Record<WokwiTimelineMetric, string> = {
  electricity_usage: 'Electricity',
  water_flow: 'Water Flow',
  temperature: 'Temperature',
  humidity: 'Humidity',
  light_level: 'Light Level',
  occupancy: 'Occupancy',
};

const ADDITIVE_METRICS = new Set<WokwiTimelineMetric>(['electricity_usage', 'water_flow', 'occupancy']);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parsePgTimestamp(raw: unknown): { iso: string; ms: number } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(trimmed) ? trimmed.replace(' ', 'T') : trimmed;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(normalized)) {
    normalized = `${normalized}Z`;
  } else if (/[+-]\d{2}$/.test(normalized)) {
    normalized = `${normalized}:00`;
  } else if (/[+-]\d{4}$/.test(normalized)) {
    normalized = normalized.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  }
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return null;
  return { iso: new Date(ms).toISOString(), ms };
}

function parseNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    const cleaned = raw.trim();
    if (!cleaned) return null;
    const lower = cleaned.toLowerCase();
    if (lower === 'on' || lower === 'true') return 1;
    if (lower === 'off' || lower === 'false') return 0;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  return null;
}

/**
 * Parses both zone-prefixed ESP32 sensor_type names (e.g. `Classroom_temperature`,
 * `Laboratory_electricity_usage`, `SeminarHall_water_flow`, `Washroom_light_level`,
 * `Canteen_humidity`) and unprefixed metric names (e.g. `temperature`, `water_flow`).
 */
export function parseWokwiSensorType(raw: unknown): { metric: WokwiMetricKey; inferredZoneId: number | null } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const normalized = trimmed.toLowerCase().replace(/[\s-]+/g, '_');
  const direct = METRIC_SYNONYMS[normalized];
  if (direct) {
    return { metric: direct, inferredZoneId: null };
  }

  for (const { prefix, zoneId } of ZONE_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      const suffix = normalized.slice(prefix.length);
      const metric = METRIC_SYNONYMS[suffix];
      if (metric) {
        return { metric, inferredZoneId: zoneId };
      }
    }
  }

  return null;
}

function normalizeSeverity(raw: unknown): 'low' | 'medium' | 'high' | 'critical' {
  if (typeof raw !== 'string') return 'medium';
  const s = raw.trim().toLowerCase();
  if (s === 'low' || s === 'medium' || s === 'high' || s === 'critical') return s;
  return 'medium';
}

function formatSimulatedSource(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return 'SIMULATED';
  return s.toUpperCase().includes('SIMULATED') ? s : `SIMULATED (${s})`;
}

export function resolveAppZoneId(zoneId: number): ZoneId | null {
  return SUPABASE_ZONE_ID_TO_APP_ZONE[zoneId] ?? null;
}

export function groupLatestWokwiTelemetry(input: {
  zoneRows: Array<Record<string, unknown>>;
  readingRows: Array<Record<string, unknown>>;
  alertRows: Array<Record<string, unknown>>;
  totalReadingCount?: number | null;
  totalAlertCount?: number | null;
  zonesTableUsed?: 'campus_zones' | 'fallback';
  alertsNote?: string | null;
  fetchedAt?: string;
}): WokwiTelemetrySnapshot {
  const zoneMeta = new Map<number, string>();
  for (const row of input.zoneRows) {
    const id = parseNumber(row.id);
    const name = typeof row.zone_name === 'string' ? row.zone_name.trim() : '';
    if (id !== null && Number.isInteger(id) && name) {
      zoneMeta.set(id, name);
    }
  }
  const usedFallbackZones = zoneMeta.size === 0;
  if (usedFallbackZones) {
    for (const z of DEFAULT_ZONES) {
      zoneMeta.set(z.id, z.zone_name);
    }
  }

  interface MetricTracker {
    value: number;
    unit: string;
    iso: string;
    ms: number;
    rawSensorType: string;
  }

  const latestByZone = new Map<
    number,
    {
      metrics: Partial<Record<WokwiMetricKey, MetricTracker>>;
      count: number;
      lastMs: number;
      lastIso: string | null;
      sources: Set<string>;
    }
  >();

  const samples: WokwiRawSample[] = [];
  const allSources = new Set<string>();
  const unmappedTypes = new Set<string>();
  let globalLatestMs = -Infinity;
  let globalLatestIso: string | null = null;
  let globalEarliestMs = Infinity;
  let globalEarliestIso: string | null = null;

  for (let i = 0; i < input.readingRows.length; i++) {
    const row = input.readingRows[i];
    const rawTypeStr = typeof row.sensor_type === 'string' ? row.sensor_type.trim() : '';
    const parsedType = parseWokwiSensorType(rawTypeStr);
    if (!parsedType) {
      if (rawTypeStr) unmappedTypes.add(rawTypeStr);
      continue;
    }

    const explicitZoneId = parseNumber(row.zone_id);
    const zoneId =
      explicitZoneId !== null && Number.isInteger(explicitZoneId) ? explicitZoneId : parsedType.inferredZoneId;
    const value = parseNumber(row.value);
    const ts = parsePgTimestamp(row.recorded_at);
    if (zoneId === null || value === null || !ts) {
      continue;
    }

    if (!zoneMeta.has(zoneId)) {
      zoneMeta.set(zoneId, `Zone ${zoneId}`);
    }
    const zoneName = zoneMeta.get(zoneId)!;
    const appZoneId = resolveAppZoneId(zoneId);
    const unit =
      typeof row.unit === 'string' && row.unit.trim() ? row.unit.trim() : WOKWI_DEFAULT_UNITS[parsedType.metric];
    const sourceLabel = formatSimulatedSource(row.source_type);
    allSources.add(sourceLabel);

    samples.push({
      id: row.id !== undefined && row.id !== null ? String(row.id) : `sample_${i}`,
      zoneId,
      appZoneId,
      zoneName,
      sensorType: rawTypeStr,
      metric: parsedType.metric,
      value,
      unit,
      sourceLabel,
      recordedAt: ts.iso,
      recordedAtMs: ts.ms,
    });

    const bucket = latestByZone.get(zoneId) ?? {
      metrics: {},
      count: 0,
      lastMs: -Infinity,
      lastIso: null,
      sources: new Set<string>(),
    };

    bucket.count += 1;
    const existing = bucket.metrics[parsedType.metric];
    if (!existing || ts.ms >= existing.ms) {
      bucket.metrics[parsedType.metric] = {
        value,
        unit,
        iso: ts.iso,
        ms: ts.ms,
        rawSensorType: rawTypeStr,
      };
    }
    if (ts.ms > bucket.lastMs) {
      bucket.lastMs = ts.ms;
      bucket.lastIso = ts.iso;
    }
    bucket.sources.add(sourceLabel);
    latestByZone.set(zoneId, bucket);

    if (ts.ms > globalLatestMs) {
      globalLatestMs = ts.ms;
      globalLatestIso = ts.iso;
    }
    if (ts.ms < globalEarliestMs) {
      globalEarliestMs = ts.ms;
      globalEarliestIso = ts.iso;
    }
  }

  samples.sort((a, b) => a.recordedAtMs - b.recordedAtMs);

  const zones: WokwiZoneSnapshot[] = Array.from(zoneMeta.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([zoneId, zoneName]) => {
      const appZoneId = resolveAppZoneId(zoneId);
      const bucket = latestByZone.get(zoneId);
      if (!bucket) {
        return {
          zoneId,
          appZoneId,
          zoneName,
          hasData: false,
          readingCount: 0,
          occupancy: null,
          lightLevel: null,
          lightStatus: null,
          fanStatus: null,
          temperature: null,
          humidity: null,
          electricityUsage: null,
          waterFlow: null,
          lastRecordedAt: null,
          sourceLabel: 'SIMULATED',
        };
      }
      const m = bucket.metrics;
      const toMeasured = (entry?: MetricTracker): WokwiMeasuredValue | null =>
        entry
          ? { value: entry.value, unit: entry.unit, recordedAt: entry.iso, rawSensorType: entry.rawSensorType }
          : null;

      return {
        zoneId,
        appZoneId,
        zoneName,
        hasData: true,
        readingCount: bucket.count,
        occupancy: m.occupancy ? Math.round(m.occupancy.value) : null,
        lightLevel: toMeasured(m.light_level),
        lightStatus: m.light_status ? m.light_status.value >= 0.5 : null,
        fanStatus: m.fan_status ? m.fan_status.value >= 0.5 : null,
        temperature: toMeasured(m.temperature),
        humidity: toMeasured(m.humidity),
        electricityUsage: toMeasured(m.electricity_usage),
        waterFlow: toMeasured(m.water_flow),
        lastRecordedAt: bucket.lastIso,
        sourceLabel: Array.from(bucket.sources).sort().join(', ') || 'SIMULATED',
      };
    });

  const byAppZone: Record<ZoneId, WokwiZoneSnapshot | null> = {
    classroom: null,
    lab: null,
    washroom: null,
    seminar: null,
    canteen: null,
  };
  for (const z of zones) {
    if (z.appZoneId) {
      byAppZone[z.appZoneId] = z;
    }
  }

  const alerts: Array<WokwiAlertItem & { _ms: number }> = [];
  for (let i = 0; i < input.alertRows.length; i++) {
    const row = input.alertRows[i];
    const zoneId = parseNumber(row.zone_id);
    const message = typeof row.message === 'string' ? row.message.trim() : '';
    if (zoneId === null || !Number.isInteger(zoneId) || !message) continue;
    const alertType =
      typeof row.alert_type === 'string' && row.alert_type.trim() ? row.alert_type.trim() : 'anomaly_alert';
    const ts = parsePgTimestamp(row.created_at);
    const sourceLabel = formatSimulatedSource(row.source_type);
    allSources.add(sourceLabel);

    alerts.push({
      id: row.id !== undefined && row.id !== null ? String(row.id) : `alert_${i}`,
      zoneId,
      appZoneId: resolveAppZoneId(zoneId),
      zoneName: zoneMeta.get(zoneId) ?? `Zone ${zoneId}`,
      alertType,
      message,
      severity: normalizeSeverity(row.severity),
      sourceLabel,
      createdAt: ts ? ts.iso : null,
      _ms: ts ? ts.ms : -Infinity,
    });
  }

  alerts.sort((a, b) => b._ms - a._ms);

  return {
    zones,
    byAppZone,
    samples,
    alerts: alerts.map(({ _ms: _ignored, ...item }) => item),
    activeZoneCount: zones.filter((z) => z.hasData).length,
    readingRowsLoaded: samples.length,
    rawRowsReturned: input.readingRows.length,
    totalReadingCount: input.totalReadingCount ?? null,
    totalAlertCount: input.totalAlertCount ?? null,
    latestRecordedAt: globalLatestIso,
    earliestRecordedAt: globalEarliestIso,
    distinctSources: Array.from(allSources).sort(),
    unmappedSensorTypes: Array.from(unmappedTypes).sort(),
    zonesTableUsed: input.zonesTableUsed ?? (usedFallbackZones ? 'fallback' : 'campus_zones'),
    alertsNote: input.alertsNote ?? null,
    fetchedAt: input.fetchedAt ?? new Date().toISOString(),
  };
}

export function getZoneMetricReading(
  zone: WokwiZoneSnapshot | null | undefined,
  metric: WokwiTimelineMetric,
): { value: number; unit: string } | null {
  if (!zone || !zone.hasData) return null;
  if (metric === 'occupancy') {
    return zone.occupancy !== null ? { value: zone.occupancy, unit: 'count' } : null;
  }
  const map: Record<Exclude<WokwiTimelineMetric, 'occupancy'>, WokwiMeasuredValue | null> = {
    electricity_usage: zone.electricityUsage,
    water_flow: zone.waterFlow,
    temperature: zone.temperature,
    humidity: zone.humidity,
    light_level: zone.lightLevel,
  };
  const hit = map[metric];
  return hit ? { value: hit.value, unit: hit.unit } : null;
}

/**
 * Builds chronological time-series points strictly from fetched Supabase SIMULATED samples.
 * Never fabricates zero/interpolated gaps when no readings exist.
 * When scope is 'all', additive metrics (electricity, water flow, occupancy) sum across zones
 * per minute bucket, while intensive metrics (temperature, humidity, light level) average.
 */
export function buildWokwiTimelineSeries(
  samples: WokwiRawSample[],
  options: {
    scope: ZoneId | 'all';
    metric: WokwiTimelineMetric;
    windowHours: WokwiTimelineWindow;
  },
): { points: WokwiTimelinePoint[]; unit: string; aggregation: 'sum' | 'average' | 'zone' } {
  const matched = samples.filter((s) => {
    if (s.metric !== options.metric) return false;
    if (options.scope !== 'all' && s.appZoneId !== options.scope) return false;
    return true;
  });

  if (matched.length === 0) {
    return {
      points: [],
      unit: WOKWI_DEFAULT_UNITS[options.metric],
      aggregation:
        options.scope !== 'all'
          ? 'zone'
          : ADDITIVE_METRICS.has(options.metric)
            ? 'sum'
            : 'average',
    };
  }

  let scoped = matched;
  if (options.windowHours !== 'all') {
    const latestMs = matched[matched.length - 1].recordedAtMs;
    const cutoff = latestMs - options.windowHours * 3600_000;
    scoped = matched.filter((s) => s.recordedAtMs >= cutoff);
  }

  const unit = scoped[scoped.length - 1]?.unit ?? WOKWI_DEFAULT_UNITS[options.metric];

  // Single-zone scope: keep exact timestamp resolution (to the second) so fast ESP32 cycles remain visible
  if (options.scope !== 'all') {
    const bySec = new Map<string, { label: string; sum: number; count: number }>();
    for (const s of scoped) {
      const key = s.recordedAt.slice(0, 19);
      const label = `${s.recordedAt.slice(5, 10)} ${s.recordedAt.slice(11, 16)}`;
      const cur = bySec.get(key) ?? { label, sum: 0, count: 0 };
      cur.sum += s.value;
      cur.count += 1;
      bySec.set(key, cur);
    }
    const points = Array.from(bySec.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([bucketKey, b]) => ({
        bucketKey,
        label: b.label,
        value: round2(b.sum / b.count),
        unit,
        sampleCount: b.count,
        zoneCount: 1,
      }));
    return { points, unit, aggregation: 'zone' };
  }

  // All-zones scope: group to the minute and take each zone's latest reading inside that bucket
  const buckets = new Map<string, { label: string; perZone: Map<number, { value: number; ms: number }>; sampleCount: number }>();
  for (const s of scoped) {
    const key = s.recordedAt.slice(0, 16);
    const label = `${s.recordedAt.slice(5, 10)} ${s.recordedAt.slice(11, 16)}`;
    const cur = buckets.get(key) ?? { label, perZone: new Map(), sampleCount: 0 };
    const prev = cur.perZone.get(s.zoneId);
    if (!prev || s.recordedAtMs >= prev.ms) {
      cur.perZone.set(s.zoneId, { value: s.value, ms: s.recordedAtMs });
    }
    cur.sampleCount += 1;
    buckets.set(key, cur);
  }

  const isAdditive = ADDITIVE_METRICS.has(options.metric);
  const points = Array.from(buckets.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([bucketKey, b]) => {
      const vals = Array.from(b.perZone.values()).map((v) => v.value);
      const sum = vals.reduce((acc, v) => acc + v, 0);
      return {
        bucketKey,
        label: b.label,
        value: round2(isAdditive ? sum : sum / vals.length),
        unit,
        sampleCount: b.sampleCount,
        zoneCount: vals.length,
      };
    });

  return { points, unit, aggregation: isAdditive ? 'sum' : 'average' };
}

export function buildWokwiZoneComparison(
  zones: WokwiZoneSnapshot[],
  metric: WokwiTimelineMetric,
): { points: WokwiZoneComparisonPoint[]; unit: string; hasAnyValue: boolean } {
  let detectedUnit = WOKWI_DEFAULT_UNITS[metric];
  let hasAnyValue = false;
  const points = zones.map((z) => {
    const reading = getZoneMetricReading(z, metric);
    if (reading) {
      detectedUnit = reading.unit;
      hasAnyValue = true;
    }
    return {
      zoneId: z.zoneId,
      appZoneId: z.appZoneId,
      zoneName: z.zoneName,
      shortLabel: SHORT_ZONE_LABELS[z.zoneId] ?? z.zoneName,
      value: reading ? round2(reading.value) : null,
      unit: reading ? reading.unit : detectedUnit,
    };
  });
  return { points, unit: detectedUnit, hasAnyValue };
}

/**
 * Fetches latest simulated ESP32 hardware sensor readings and anomaly alerts
 * read-only from Supabase `campus_zones`, `sensor_readings`, and `ai_alerts`.
 * Scoped strictly to `SIMULATED` rows; never modifies tables, policies, or `resource_readings`,
 * and never fabricates rows.
 */
export async function fetchWokwiTelemetry(client: SupabaseClient): Promise<WokwiTelemetrySnapshot> {
  const [zonesRes, readingsRes, alertsRes] = await Promise.all([
    client.from('campus_zones').select('id,zone_name').order('id', { ascending: true }).limit(50),
    client
      .from('sensor_readings')
      .select('id,zone_id,sensor_type,value,unit,source_type,recorded_at', { count: 'exact' })
      .ilike('source_type', '%SIMULATED%')
      .order('recorded_at', { ascending: false })
      .limit(1000),
    client
      .from('ai_alerts')
      .select('id,zone_id,alert_type,message,severity,source_type,created_at', { count: 'exact' })
      .ilike('source_type', '%SIMULATED%')
      .order('created_at', { ascending: false })
      .limit(30),
  ]);

  if (readingsRes.error) {
    throw new Error(readingsRes.error.message || 'Unable to read sensor_readings from Supabase.');
  }

  const zoneRows = !zonesRes.error && Array.isArray(zonesRes.data)
    ? (zonesRes.data as Array<Record<string, unknown>>)
    : [];
  const readingRows = Array.isArray(readingsRes.data)
    ? (readingsRes.data as Array<Record<string, unknown>>)
    : [];
  const alertRows = !alertsRes.error && Array.isArray(alertsRes.data)
    ? (alertsRes.data as Array<Record<string, unknown>>)
    : [];
  const alertsNote = alertsRes.error
    ? `Unable to read ai_alerts (${alertsRes.error.message}).`
    : null;

  return groupLatestWokwiTelemetry({
    zoneRows,
    readingRows,
    alertRows,
    totalReadingCount: typeof readingsRes.count === 'number' ? readingsRes.count : null,
    totalAlertCount: !alertsRes.error && typeof alertsRes.count === 'number' ? alertsRes.count : null,
    zonesTableUsed: zoneRows.length > 0 ? 'campus_zones' : 'fallback',
    alertsNote,
  });
}
