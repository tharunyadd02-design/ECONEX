import type { SupabaseClient } from '@supabase/supabase-js';

export type ResearchResourceType = 'electricity' | 'water';
export type TrendGranularity = 'daily' | 'weekly' | 'monthly';

export interface NormalizedResearchReading {
  id: string;
  timestamp: string;
  timestampMs: number;
  building: string;
  zoneKey: string;
  resourceType: ResearchResourceType;
  value: number;
  unit: string;
  source: string;
}

export interface ResourceMetricSummary {
  count: number;
  total: number;
  average: number;
  min: number | null;
  max: number | null;
  unit: string;
  mixedUnits: string[];
  earliestTimestamp: string | null;
  latestTimestamp: string | null;
}

export interface BuildingResourceRow {
  building: string;
  electricityCount: number;
  electricityTotal: number;
  electricityAverage: number;
  electricityUnit: string;
  waterCount: number;
  waterTotal: number;
  waterAverage: number;
  waterUnit: string;
  totalRecords: number;
  sources: string[];
  latestTimestamp: string | null;
}

export interface TrendBucketPoint {
  bucketKey: string;
  label: string;
  total: number;
  average: number;
  count: number;
}

export interface HistoricalResearchAggregation {
  electricity: ResourceMetricSummary;
  water: ResourceMetricSummary;
  buildings: BuildingResourceRow[];
  electricityByBuilding: Array<{ building: string; total: number; average: number; count: number; unit: string }>;
  waterByBuilding: Array<{ building: string; total: number; average: number; count: number; unit: string }>;
  electricityTrend: TrendBucketPoint[];
  waterTrend: TrendBucketPoint[];
  electricityTrendMean: number;
  waterTrendMean: number;
  recentSample: NormalizedResearchReading[];
}

export interface HistoricalResearchLoadResult {
  readings: NormalizedResearchReading[];
  exactRowCount: number | null;
  rawRowsFetched: number;
  skippedRows: number;
  truncated: boolean;
  detectedColumns: string[];
  distinctDatasets: string[];
  distinctSources: string[];
  distinctBuildings: string[];
  distinctTimezones: string[];
  zonesLookupCount: number;
  zonesNote: string | null;
  earliestTimestamp: string | null;
  latestTimestamp: string | null;
  fetchedAt: string;
}

const TIMESTAMP_KEYS = [
  'timestamp',
  'recorded_at',
  'reading_timestamp',
  'reading_time',
  'measured_at',
  'observed_at',
  'datetime',
  'date_time',
  'reading_date',
  'date',
  'created_at',
] as const;

const ZONE_ID_KEYS = ['zone_id', 'campus_zone_id', 'building_id', 'location_id', 'zone_code'] as const;

const BUILDING_NAME_KEYS = [
  'building_name',
  'building',
  'zone_name',
  'zone',
  'facility_name',
  'facility',
  'site_name',
  'location_name',
  'location',
  'meter_name',
  'block',
] as const;

const RESOURCE_TYPE_KEYS = [
  'metric',
  'resource_type',
  'utility_type',
  'resource',
  'utility',
  'metric_type',
  'meter_type',
  'energy_type',
  'type',
  'category',
  'parameter',
] as const;

const VALUE_KEYS = [
  'value',
  'reading_value',
  'consumption',
  'consumption_value',
  'usage',
  'usage_value',
  'amount',
  'measurement',
  'reading',
  'quantity',
  'metric_value',
  'total',
] as const;

const UNIT_KEYS = ['unit', 'units', 'measurement_unit', 'uom'] as const;

const SOURCE_KEYS = ['data_source', 'source_label', 'source', 'source_type', 'provenance', 'origin'] as const;

const WIDE_ELECTRICITY_KEYS: Array<{ key: string; defaultUnit: string }> = [
  { key: 'electricity_kwh', defaultUnit: 'kWh' },
  { key: 'power_kwh', defaultUnit: 'kWh' },
  { key: 'energy_kwh', defaultUnit: 'kWh' },
  { key: 'electricity_mwh', defaultUnit: 'MWh' },
  { key: 'electricity_wh', defaultUnit: 'Wh' },
  { key: 'electricity', defaultUnit: 'kWh' },
];

const WIDE_WATER_KEYS: Array<{ key: string; defaultUnit: string }> = [
  { key: 'water_litres', defaultUnit: 'L' },
  { key: 'water_liters', defaultUnit: 'L' },
  { key: 'water_l', defaultUnit: 'L' },
  { key: 'water_m3', defaultUnit: 'm³' },
  { key: 'water_kl', defaultUnit: 'kL' },
  { key: 'water_gallons', defaultUnit: 'gal' },
  { key: 'water', defaultUnit: 'L' },
];

function getCaseInsensitiveValue(row: Record<string, unknown>, candidates: readonly string[]): { key: string; value: unknown } | null {
  const lowerMap = new Map<string, string>();
  for (const k of Object.keys(row)) {
    lowerMap.set(k.toLowerCase(), k);
  }
  for (const cand of candidates) {
    const actual = lowerMap.get(cand);
    if (actual !== undefined && row[actual] !== null && row[actual] !== undefined && row[actual] !== '') {
      return { key: actual, value: row[actual] };
    }
  }
  return null;
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/,/g, '');
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeResourceType(raw: unknown): ResearchResourceType | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (
    v.includes('elec') ||
    v.includes('power') ||
    v.includes('kwh') ||
    v.includes('mwh') ||
    v.includes('watt') ||
    v === 'energy'
  ) {
    return 'electricity';
  }
  if (
    v.includes('water') ||
    v.includes('h2o') ||
    v.includes('litre') ||
    v.includes('liter') ||
    v.includes('m3') ||
    v.includes('gallon') ||
    v.includes('flow')
  ) {
    return 'water';
  }
  return null;
}

function parseTimestamp(raw: unknown): { iso: string; ms: number } | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? { iso: d.toISOString(), ms: d.getTime() } : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Support PostgreSQL space-separated timestamps, naive local timestamps, and short offsets like "+00"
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

export function buildZoneLookupMap(zoneRows: Array<Record<string, unknown>>): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of zoneRows) {
    const labelHit = getCaseInsensitiveValue(row, [
      'building_name',
      'building',
      'name',
      'zone_name',
      'display_name',
      'title',
      'wing',
    ]);
    if (!labelHit) continue;
    const label = String(labelHit.value).trim();
    if (!label) continue;

    for (const idCand of ['id', 'zone_id', 'campus_zone_id', 'code', 'zone_code', 'slug']) {
      const hit = getCaseInsensitiveValue(row, [idCand]);
      if (hit) {
        map.set(String(hit.value).trim().toLowerCase(), label);
      }
    }
  }
  return map;
}

function defaultUnitForResource(resourceType: ResearchResourceType): string {
  return resourceType === 'electricity' ? 'kWh' : 'units';
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function normalizeResearchReadings(
  rawRows: Array<Record<string, unknown>>,
  zoneRows: Array<Record<string, unknown>> = [],
): {
  readings: NormalizedResearchReading[];
  skippedRows: number;
  detectedColumns: string[];
  distinctDatasets: string[];
  distinctSources: string[];
  distinctBuildings: string[];
  distinctTimezones: string[];
} {
  const zoneLookup = buildZoneLookupMap(zoneRows);
  const colSet = new Set<string>();
  const datasetSet = new Set<string>();
  const sourceSet = new Set<string>();
  const buildingSet = new Set<string>();
  const timezoneSet = new Set<string>();
  const readings: NormalizedResearchReading[] = [];
  let skippedRows = 0;

  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (i < 5) {
      for (const k of Object.keys(row)) colSet.add(k);
    }

    const tsHit = getCaseInsensitiveValue(row, TIMESTAMP_KEYS);
    const parsedTs = tsHit ? parseTimestamp(tsHit.value) : null;
    if (!parsedTs) {
      skippedRows++;
      continue;
    }

    const directBuilding = getCaseInsensitiveValue(row, BUILDING_NAME_KEYS);
    const zoneIdHit = getCaseInsensitiveValue(row, ZONE_ID_KEYS);
    const zoneKey = zoneIdHit ? String(zoneIdHit.value).trim() : '';
    const mappedZone = zoneKey ? zoneLookup.get(zoneKey.toLowerCase()) : undefined;
    const building = directBuilding
      ? String(directBuilding.value).trim()
      : mappedZone || zoneKey || 'Unassigned Building';

    const sourceHit = getCaseInsensitiveValue(row, SOURCE_KEYS);
    const source = sourceHit ? String(sourceHit.value).trim() : 'UNSPECIFIED';
    const datasetHit = getCaseInsensitiveValue(row, ['dataset_name', 'dataset']);
    const datasetName = datasetHit ? String(datasetHit.value).trim() : '';
    const tzHit = getCaseInsensitiveValue(row, ['timezone', 'time_zone', 'tz']);
    const timezone = tzHit ? String(tzHit.value).trim() : '';

    const rawIdHit = getCaseInsensitiveValue(row, ['id', 'reading_id', 'uuid']);
    const baseId = rawIdHit ? String(rawIdHit.value) : `row_${i}`;

    const resourceHit = getCaseInsensitiveValue(row, RESOURCE_TYPE_KEYS);
    const valueHit = getCaseInsensitiveValue(row, VALUE_KEYS);
    const unitHit = getCaseInsensitiveValue(row, UNIT_KEYS);

    const normalizedResource = resourceHit ? normalizeResourceType(resourceHit.value) : null;
    const numericVal = valueHit ? parseFiniteNumber(valueHit.value) : null;

    if (normalizedResource && numericVal !== null) {
      const unit = unitHit ? String(unitHit.value).trim() : defaultUnitForResource(normalizedResource);
      readings.push({
        id: baseId,
        timestamp: parsedTs.iso,
        timestampMs: parsedTs.ms,
        building,
        zoneKey: zoneKey || building,
        resourceType: normalizedResource,
        value: numericVal,
        unit,
        source,
      });
      sourceSet.add(source);
      buildingSet.add(building);
      if (datasetName) datasetSet.add(datasetName);
      if (timezone) timezoneSet.add(timezone);
      continue;
    }

    // Wide-format fallback when electricity and water live in separate columns on the same row
    let emittedWide = false;
    for (const spec of WIDE_ELECTRICITY_KEYS) {
      const hit = getCaseInsensitiveValue(row, [spec.key]);
      const val = hit ? parseFiniteNumber(hit.value) : null;
      if (val !== null) {
        readings.push({
          id: `${baseId}_e`,
          timestamp: parsedTs.iso,
          timestampMs: parsedTs.ms,
          building,
          zoneKey: zoneKey || building,
          resourceType: 'electricity',
          value: val,
          unit: spec.defaultUnit,
          source,
        });
        emittedWide = true;
        break;
      }
    }
    for (const spec of WIDE_WATER_KEYS) {
      const hit = getCaseInsensitiveValue(row, [spec.key]);
      const val = hit ? parseFiniteNumber(hit.value) : null;
      if (val !== null) {
        readings.push({
          id: `${baseId}_w`,
          timestamp: parsedTs.iso,
          timestampMs: parsedTs.ms,
          building,
          zoneKey: zoneKey || building,
          resourceType: 'water',
          value: val,
          unit: spec.defaultUnit,
          source,
        });
        emittedWide = true;
        break;
      }
    }
    if (emittedWide) {
      sourceSet.add(source);
      buildingSet.add(building);
      if (datasetName) datasetSet.add(datasetName);
      if (timezone) timezoneSet.add(timezone);
    } else {
      skippedRows++;
    }
  }

  return {
    readings,
    skippedRows,
    detectedColumns: Array.from(colSet),
    distinctDatasets: Array.from(datasetSet).sort(),
    distinctSources: Array.from(sourceSet).sort(),
    distinctBuildings: Array.from(buildingSet).sort((a, b) => a.localeCompare(b)),
    distinctTimezones: Array.from(timezoneSet).sort(),
  };
}

function summarizeResource(items: NormalizedResearchReading[], fallbackUnit: string): ResourceMetricSummary {
  if (items.length === 0) {
    return {
      count: 0,
      total: 0,
      average: 0,
      min: null,
      max: null,
      unit: fallbackUnit,
      mixedUnits: [],
      earliestTimestamp: null,
      latestTimestamp: null,
    };
  }
  let total = 0;
  let min = Infinity;
  let max = -Infinity;
  let minMs = Infinity;
  let maxMs = -Infinity;
  let earliestTimestamp: string | null = null;
  let latestTimestamp: string | null = null;
  const units = new Set<string>();

  for (const r of items) {
    total += r.value;
    if (r.value < min) min = r.value;
    if (r.value > max) max = r.value;
    if (r.timestampMs < minMs) {
      minMs = r.timestampMs;
      earliestTimestamp = r.timestamp;
    }
    if (r.timestampMs > maxMs) {
      maxMs = r.timestampMs;
      latestTimestamp = r.timestamp;
    }
    if (r.unit) units.add(r.unit);
  }
  const unitList = Array.from(units);
  return {
    count: items.length,
    total: round2(total),
    average: round2(total / items.length),
    min: round2(min),
    max: round2(max),
    unit: unitList[0] ?? fallbackUnit,
    mixedUnits: unitList.length > 1 ? unitList : [],
    earliestTimestamp,
    latestTimestamp,
  };
}

function toBucketKey(ms: number, granularity: TrendGranularity): { key: string; label: string } {
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');

  if (granularity === 'monthly') {
    const key = `${year}-${month}`;
    return { key, label: key };
  }
  if (granularity === 'weekly') {
    const copy = new Date(Date.UTC(year, d.getUTCMonth(), d.getUTCDate()));
    const weekday = (copy.getUTCDay() + 6) % 7; // Monday start
    copy.setUTCDate(copy.getUTCDate() - weekday);
    const wy = copy.getUTCFullYear();
    const wm = String(copy.getUTCMonth() + 1).padStart(2, '0');
    const wd = String(copy.getUTCDate()).padStart(2, '0');
    const key = `${wy}-${wm}-${wd}`;
    return { key, label: `${wm}-${wd}` };
  }
  const key = `${year}-${month}-${day}`;
  return { key, label: `${year}-${month}-${day}` };
}

function buildTrend(items: NormalizedResearchReading[], granularity: TrendGranularity): {
  points: TrendBucketPoint[];
  mean: number;
} {
  if (items.length === 0) return { points: [], mean: 0 };
  const buckets = new Map<string, { label: string; total: number; count: number }>();
  for (const r of items) {
    const { key, label } = toBucketKey(r.timestampMs, granularity);
    const cur = buckets.get(key) ?? { label, total: 0, count: 0 };
    cur.total += r.value;
    cur.count += 1;
    buckets.set(key, cur);
  }
  const points = Array.from(buckets.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([bucketKey, b]) => ({
      bucketKey,
      label: b.label,
      total: round2(b.total),
      average: round2(b.total / b.count),
      count: b.count,
    }));
  const mean = points.length > 0 ? round2(points.reduce((s, p) => s + p.total, 0) / points.length) : 0;
  return { points, mean };
}

export function aggregateResearchDataset(
  allReadings: NormalizedResearchReading[],
  filters: {
    building: string;
    source: string;
    granularity: TrendGranularity;
    sampleResource?: ResearchResourceType | 'all';
  },
): HistoricalResearchAggregation {
  const filtered = allReadings.filter((r) => {
    if (filters.building !== 'all' && r.building !== filters.building) return false;
    if (filters.source !== 'all' && r.source !== filters.source) return false;
    return true;
  });

  const elecItems = filtered.filter((r) => r.resourceType === 'electricity');
  const waterItems = filtered.filter((r) => r.resourceType === 'water');

  const electricity = summarizeResource(elecItems, 'kWh');
  const water = summarizeResource(waterItems, 'units');

  const byBuilding = new Map<
    string,
    {
      eCount: number;
      eTotal: number;
      eUnit: string;
      wCount: number;
      wTotal: number;
      wUnit: string;
      sources: Set<string>;
      latestMs: number;
      latestIso: string | null;
    }
  >();

  for (const r of filtered) {
    const entry = byBuilding.get(r.building) ?? {
      eCount: 0,
      eTotal: 0,
      eUnit: electricity.unit,
      wCount: 0,
      wTotal: 0,
      wUnit: water.unit,
      sources: new Set<string>(),
      latestMs: -Infinity,
      latestIso: null,
    };
    if (r.resourceType === 'electricity') {
      entry.eCount += 1;
      entry.eTotal += r.value;
      if (r.unit) entry.eUnit = r.unit;
    } else {
      entry.wCount += 1;
      entry.wTotal += r.value;
      if (r.unit) entry.wUnit = r.unit;
    }
    entry.sources.add(r.source);
    if (r.timestampMs > entry.latestMs) {
      entry.latestMs = r.timestampMs;
      entry.latestIso = r.timestamp;
    }
    byBuilding.set(r.building, entry);
  }

  const buildings: BuildingResourceRow[] = Array.from(byBuilding.entries())
    .map(([building, b]) => ({
      building,
      electricityCount: b.eCount,
      electricityTotal: round2(b.eTotal),
      electricityAverage: b.eCount > 0 ? round2(b.eTotal / b.eCount) : 0,
      electricityUnit: b.eUnit,
      waterCount: b.wCount,
      waterTotal: round2(b.wTotal),
      waterAverage: b.wCount > 0 ? round2(b.wTotal / b.wCount) : 0,
      waterUnit: b.wUnit,
      totalRecords: b.eCount + b.wCount,
      sources: Array.from(b.sources).sort(),
      latestTimestamp: b.latestIso,
    }))
    .sort((a, b) => a.building.localeCompare(b.building));

  const electricityByBuilding = buildings
    .filter((b) => b.electricityCount > 0)
    .map((b) => ({
      building: b.building,
      total: b.electricityTotal,
      average: b.electricityAverage,
      count: b.electricityCount,
      unit: b.electricityUnit,
    }))
    .sort((a, b) => b.total - a.total);

  const waterByBuilding = buildings
    .filter((b) => b.waterCount > 0)
    .map((b) => ({
      building: b.building,
      total: b.waterTotal,
      average: b.waterAverage,
      count: b.waterCount,
      unit: b.waterUnit,
    }))
    .sort((a, b) => b.total - a.total);

  const elecTrend = buildTrend(elecItems, filters.granularity);
  const waterTrend = buildTrend(waterItems, filters.granularity);

  const samplePool =
    filters.sampleResource && filters.sampleResource !== 'all'
      ? filtered.filter((r) => r.resourceType === filters.sampleResource)
      : filtered;
  const recentSample = [...samplePool].sort((a, b) => b.timestampMs - a.timestampMs).slice(0, 50);

  return {
    electricity,
    water,
    buildings,
    electricityByBuilding,
    waterByBuilding,
    electricityTrend: elecTrend.points,
    waterTrend: waterTrend.points,
    electricityTrendMean: elecTrend.mean,
    waterTrendMean: waterTrend.mean,
    recentSample,
  };
}

const PAGE_SIZE = 1000;
const MAX_ROWS_CAP = 25000;

/**
 * Fetches historical research readings read-only from Supabase `resource_readings`
 * in 1,000-row pages so datasets larger than PostgREST's default 1,000-row cap
 * (such as 7,161 readings) load completely while fully respecting RLS policies.
 */
export async function fetchHistoricalResearchDataset(
  client: SupabaseClient,
  onProgress?: (loaded: number, total: number | null) => void,
): Promise<HistoricalResearchLoadResult> {
  // Optional lookup on campus_zones to resolve readable building/zone names when permitted by RLS
  let zoneRows: Array<Record<string, unknown>> = [];
  let zonesNote: string | null = null;
  const zonesRes = await client.from('campus_zones').select('*').limit(500);
  if (zonesRes.error) {
    zonesNote = `campus_zones lookup skipped (${zonesRes.error.message}); using building/zone identifiers directly from resource_readings.`;
  } else if (Array.isArray(zonesRes.data)) {
    zoneRows = zonesRes.data as Array<Record<string, unknown>>;
  }

  const rawRows: Array<Record<string, unknown>> = [];
  let exactRowCount: number | null = null;
  let offset = 0;
  let useIdOrder = true;

  while (offset < MAX_ROWS_CAP) {
    const base =
      offset === 0
        ? client.from('resource_readings').select('*', { count: 'exact' })
        : client.from('resource_readings').select('*');
    let res = useIdOrder
      ? await base.order('id', { ascending: true }).range(offset, offset + PAGE_SIZE - 1)
      : await base.range(offset, offset + PAGE_SIZE - 1);

    // Gracefully fall back if a table does not expose an `id` column for ordering
    if (res.error && offset === 0 && useIdOrder && /column.*id/i.test(res.error.message || '')) {
      useIdOrder = false;
      res = await client.from('resource_readings').select('*', { count: 'exact' }).range(offset, offset + PAGE_SIZE - 1);
    }

    const { data, error, count } = res;
    if (error) {
      throw new Error(error.message || 'Supabase denied or failed reading resource_readings.');
    }
    if (offset === 0 && typeof count === 'number') {
      exactRowCount = count;
    }
    const batch = (data ?? []) as Array<Record<string, unknown>>;
    rawRows.push(...batch);
    onProgress?.(rawRows.length, exactRowCount);

    if (batch.length < PAGE_SIZE) {
      break;
    }
    offset += batch.length;
    if (exactRowCount !== null && rawRows.length >= exactRowCount) {
      break;
    }
  }

  const truncated = exactRowCount !== null ? rawRows.length < exactRowCount : rawRows.length >= MAX_ROWS_CAP;
  const normalized = normalizeResearchReadings(rawRows, zoneRows);

  let earliestMs = Infinity;
  let latestMs = -Infinity;
  let earliestTimestamp: string | null = null;
  let latestTimestamp: string | null = null;
  for (const r of normalized.readings) {
    if (r.timestampMs < earliestMs) {
      earliestMs = r.timestampMs;
      earliestTimestamp = r.timestamp;
    }
    if (r.timestampMs > latestMs) {
      latestMs = r.timestampMs;
      latestTimestamp = r.timestamp;
    }
  }

  return {
    readings: normalized.readings,
    exactRowCount,
    rawRowsFetched: rawRows.length,
    skippedRows: normalized.skippedRows,
    truncated,
    detectedColumns: normalized.detectedColumns,
    distinctDatasets: normalized.distinctDatasets,
    distinctSources: normalized.distinctSources,
    distinctBuildings: normalized.distinctBuildings,
    distinctTimezones: normalized.distinctTimezones,
    zonesLookupCount: zoneRows.length,
    zonesNote,
    earliestTimestamp,
    latestTimestamp,
    fetchedAt: new Date().toISOString(),
  };
}
