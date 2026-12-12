import type {
  AnomalyEvent,
  BaselineProfileRow,
  CsvImportPreviewResponse,
  CsvImportPreviewRow,
  DataMiningResponse,
  DataSource,
  DayType,
  DayTypeProfilePoint,
  HeatmapCell,
  MiningQualitySummary,
  RepeatedPattern,
  ResourceType,
  SensorReading,
  TimeBucketAggregate,
  ZoneAggregateRow,
  ZoneId,
} from '../../shared/types.ts';
import { ZONE_MAP } from '../virtual_sensors/base_sensor.ts';
import { round2 } from '../virtual_sensors/prng.ts';
import { ZONE_ORDER } from '../virtual_sensors/sensor_manager.ts';
import type { CampusDatabase } from './database.ts';
import { computeRobustStat } from './feature_engineering.ts';

const VALID_ZONES = new Set<string>(ZONE_ORDER);
const VALID_DAY_TYPES = new Set<string>(['weekday', 'weekend', 'holiday']);
const VALID_OP_STATUS = new Set<string>(['operating', 'standby', 'closed', 'event']);
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function runQualityAuditAndFlag(db: CampusDatabase): MiningQualitySummary {
  const allRows = db.getReadings({ includeDuplicates: true, order: 'ASC' });
  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  const validRows: SensorReading[] = [];

  for (const r of allRows) {
    const key = `${r.sensorId}|${r.timestamp}`;
    if (seen.has(key)) {
      duplicateIds.push(r.id);
    } else {
      seen.add(key);
      validRows.push(r);
    }
  }

  // IQR outlier check grouped by zone + operating status — flag ONLY, never silently delete genuine anomalies
  const elecGroups = new Map<string, number[]>();
  const waterGroups = new Map<string, number[]>();
  for (const r of validRows) {
    const k = `${r.zoneId}|${r.operatingStatus}`;
    const ea = elecGroups.get(k) ?? [];
    ea.push(r.electricityKwh);
    elecGroups.set(k, ea);
    const wa = waterGroups.get(k) ?? [];
    wa.push(r.waterLitres);
    waterGroups.set(k, wa);
  }

  const elecBounds = new Map<string, number>();
  const waterBounds = new Map<string, number>();
  for (const [k, vals] of elecGroups.entries()) {
    const st = computeRobustStat(vals, 0.35);
    elecBounds.set(k, st.q3 + 2.2 * Math.max(0.5, st.q3 - st.q1));
  }
  for (const [k, vals] of waterGroups.entries()) {
    const st = computeRobustStat(vals, 1.5);
    waterBounds.set(k, st.q3 + 2.2 * Math.max(2.5, st.q3 - st.q1));
  }

  const outlierIds: string[] = [];
  for (const r of validRows) {
    const k = `${r.zoneId}|${r.operatingStatus}`;
    if (r.electricityKwh > (elecBounds.get(k) ?? Infinity) || r.waterLitres > (waterBounds.get(k) ?? Infinity)) {
      outlierIds.push(r.id);
    }
  }

  db.updateReadingQualityFlags(duplicateIds, outlierIds);
  const rejectedCount = Number(db.getState('csv_rejected_rows') ?? '0');
  const now = new Date().toISOString();
  db.setState('last_mining_run_at', now);

  return {
    totalRawRows: allRows.length,
    validRows: validRows.length,
    invalidOrMissingRejected: rejectedCount,
    duplicatesFlagged: duplicateIds.length,
    outliersFlaggedPreserved: outlierIds.length,
    simulatedRows: validRows.filter((r) => r.dataSource === 'simulation').length,
    importedRows: validRows.filter((r) => r.dataSource === 'imported').length,
    measuredRows: validRows.filter((r) => r.dataSource === 'measured').length,
    lastRunAt: now,
  };
}

function getIsoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function buildDataMiningReport(
  db: CampusDatabase,
  anomalies: AnomalyEvent[],
  options: {
    granularity: 'hourly' | 'daily' | 'weekly';
    zoneId: ZoneId | 'all';
    dayType: DayType | 'all';
    dataSource: DataSource | 'all';
    resourceType: ResourceType;
  },
): DataMiningResponse {
  const allUnfiltered = db.getReadings({ includeDuplicates: true, order: 'ASC' });
  const validUnfiltered = allUnfiltered.filter((r) => !r.isDuplicate);
  const rejectedCount = Number(db.getState('csv_rejected_rows') ?? '0');
  const lastRunAt = db.getState('last_mining_run_at') ?? new Date().toISOString();

  const quality: MiningQualitySummary = {
    totalRawRows: allUnfiltered.length,
    validRows: validUnfiltered.length,
    invalidOrMissingRejected: rejectedCount,
    duplicatesFlagged: allUnfiltered.length - validUnfiltered.length,
    outliersFlaggedPreserved: validUnfiltered.filter((r) => r.isOutlierFlag).length,
    simulatedRows: validUnfiltered.filter((r) => r.dataSource === 'simulation').length,
    importedRows: validUnfiltered.filter((r) => r.dataSource === 'imported').length,
    measuredRows: validUnfiltered.filter((r) => r.dataSource === 'measured').length,
    lastRunAt,
  };

  const filtered = validUnfiltered.filter((r) => {
    if (options.zoneId !== 'all' && r.zoneId !== options.zoneId) return false;
    if (options.dayType !== 'all' && r.dayType !== options.dayType) return false;
    if (options.dataSource !== 'all' && r.dataSource !== options.dataSource) return false;
    return true;
  });

  // Zone-level aggregates (respect dayType + dataSource so all 5 remain comparable)
  const scopeForZones = validUnfiltered.filter((r) => {
    if (options.dayType !== 'all' && r.dayType !== options.dayType) return false;
    if (options.dataSource !== 'all' && r.dataSource !== options.dataSource) return false;
    return true;
  });

  const zoneAggregates: ZoneAggregateRow[] = ZONE_ORDER.map((zId) => {
    const rows = scopeForZones.filter((r) => r.zoneId === zId);
    const totalE = rows.reduce((s, r) => s + r.electricityKwh, 0);
    const totalW = rows.reduce((s, r) => s + r.waterLitres, 0);
    const occRows = rows.filter((r) => r.occupancy > 0);
    const occSum = occRows.reduce((s, r) => s + r.occupancy, 0);
    const occE = occRows.reduce((s, r) => s + r.electricityKwh, 0);
    const occW = occRows.reduce((s, r) => s + r.waterLitres, 0);
    const offE = rows.filter((r) => r.operatingStatus === 'closed' || (r.operatingStatus === 'standby' && r.occupancy === 0)).reduce((s, r) => s + r.electricityKwh, 0);
    const offW = rows.filter((r) => r.operatingStatus === 'closed' || (r.operatingStatus === 'standby' && r.occupancy === 0)).reduce((s, r) => s + r.waterLitres, 0);

    return {
      zoneId: zId,
      zoneName: ZONE_MAP[zId].name,
      readingCount: rows.length,
      totalElectricityKwh: round2(totalE),
      meanElectricityKwh: rows.length > 0 ? round2(totalE / rows.length) : 0,
      peakElectricityKwh: rows.length > 0 ? round2(Math.max(...rows.map((r) => r.electricityKwh))) : 0,
      totalWaterLitres: round2(totalW),
      meanWaterLitres: rows.length > 0 ? round2(totalW / rows.length) : 0,
      peakWaterLitres: rows.length > 0 ? round2(Math.max(...rows.map((r) => r.waterLitres))) : 0,
      meanOccupancy: rows.length > 0 ? round2(rows.reduce((s, r) => s + r.occupancy, 0) / rows.length) : 0,
      occupiedReadings: occRows.length,
      kwhPerOccupant: occSum >= 5 ? Math.round((occE / occSum) * 1000) / 1000 : null,
      litresPerOccupant: occSum >= 5 ? round2(occW / occSum) : null,
      offHoursElectricitySharePct: totalE > 0 ? round2((offE / totalE) * 100) : 0,
      offHoursWaterSharePct: totalW > 0 ? round2((offW / totalW) * 100) : 0,
    };
  });

  // Temporal aggregation buckets
  const bucketMap = new Map<string, { label: string; e: number; w: number; occ: number; count: number }>();
  for (const r of filtered) {
    const dt = new Date(r.timestamp);
    let key = '';
    let label = '';
    if (options.granularity === 'hourly') {
      key = r.timestamp.slice(0, 13);
      label = `${r.timestamp.slice(5, 10)} ${r.timestamp.slice(11, 13)}:00`;
    } else if (options.granularity === 'daily') {
      key = r.timestamp.slice(0, 10);
      label = `${DAY_NAMES[dt.getUTCDay()]} ${r.timestamp.slice(5, 10)}`;
    } else {
      key = getIsoWeekKey(dt);
      label = key;
    }
    const existing = bucketMap.get(key) ?? { label, e: 0, w: 0, occ: 0, count: 0 };
    existing.e += r.electricityKwh;
    existing.w += r.waterLitres;
    existing.occ += r.occupancy;
    existing.count += 1;
    bucketMap.set(key, existing);
  }

  const timeBuckets: TimeBucketAggregate[] = Array.from(bucketMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(options.granularity === 'hourly' ? -72 : -60)
    .map(([bucket, agg]) => ({
      bucket,
      label: agg.label,
      zoneId: options.zoneId,
      electricityKwh: round2(agg.e),
      waterLitres: round2(agg.w),
      avgOccupancy: round2(agg.occ / Math.max(1, agg.count)),
      readingCount: agg.count,
    }));

  // Weekday vs Weekend vs Holiday hourly profile
  const profileSource = validUnfiltered.filter((r) => {
    if (options.zoneId !== 'all' && r.zoneId !== options.zoneId) return false;
    if (options.dataSource !== 'all' && r.dataSource !== options.dataSource) return false;
    return true;
  });

  const getVal = (r: SensorReading) => (options.resourceType === 'electricity' ? r.electricityKwh : r.waterLitres);
  const dayTypeProfiles: DayTypeProfilePoint[] = [];
  for (let h = 0; h < 24; h++) {
    const avgFor = (dt: DayType): number | null => {
      const vals = profileSource.filter((r) => r.dayType === dt && new Date(r.timestamp).getUTCHours() === h);
      if (vals.length === 0) return null;
      // When viewing all zones combined, compute average per hour timestamp rather than diluting by 5
      if (options.zoneId === 'all') {
        const byTs = new Map<string, number>();
        for (const v of vals) {
          byTs.set(v.timestamp, (byTs.get(v.timestamp) ?? 0) + getVal(v));
        }
        const sums = Array.from(byTs.values());
        return round2(sums.reduce((a, b) => a + b, 0) / sums.length);
      }
      return round2(vals.reduce((a, b) => a + getVal(b), 0) / vals.length);
    };
    dayTypeProfiles.push({
      hour: h,
      hourLabel: `${String(h).padStart(2, '0')}:00`,
      weekday: avgFor('weekday'),
      weekend: avgFor('weekend'),
      holiday: avgFor('holiday'),
    });
  }

  // 7 x 24 heatmap matrix
  const heatCells: HeatmapCell[] = [];
  const heatAccum = new Map<string, { sum: number; count: number }>();
  if (options.zoneId === 'all') {
    const byTs = new Map<string, { dow: number; hour: number; total: number }>();
    for (const r of profileSource) {
      const dt = new Date(r.timestamp);
      const entry = byTs.get(r.timestamp) ?? { dow: dt.getUTCDay(), hour: dt.getUTCHours(), total: 0 };
      entry.total += getVal(r);
      byTs.set(r.timestamp, entry);
    }
    for (const entry of byTs.values()) {
      const k = `${entry.dow}|${entry.hour}`;
      const acc = heatAccum.get(k) ?? { sum: 0, count: 0 };
      acc.sum += entry.total;
      acc.count += 1;
      heatAccum.set(k, acc);
    }
  } else {
    for (const r of profileSource) {
      const dt = new Date(r.timestamp);
      const k = `${dt.getUTCDay()}|${dt.getUTCHours()}`;
      const acc = heatAccum.get(k) ?? { sum: 0, count: 0 };
      acc.sum += getVal(r);
      acc.count += 1;
      heatAccum.set(k, acc);
    }
  }

  const orderedDays = [1, 2, 3, 4, 5, 6, 0]; // Mon -> Sun
  let minVal = Infinity;
  let maxVal = 0;
  for (const dow of orderedDays) {
    for (let h = 0; h < 24; h++) {
      const acc = heatAccum.get(`${dow}|${h}`);
      const val = acc && acc.count > 0 ? round2(acc.sum / acc.count) : 0;
      if (acc && acc.count > 0 && val < minVal) minVal = val;
      if (val > maxVal) maxVal = val;
      heatCells.push({
        dayIndex: dow,
        dayName: DAY_NAMES[dow],
        hour: h,
        value: val,
        count: acc?.count ?? 0,
      });
    }
  }
  if (!Number.isFinite(minVal)) minVal = 0;

  // Mine repeated unusual consumption patterns grouped by zone + resource + dayType + 4-hour block
  const patMap = new Map<
    string,
    {
      zoneId: ZoneId;
      resourceType: ResourceType;
      dayType: DayType;
      blockStart: number;
      obs: number[];
      exp: number[];
      pcts: number[];
      fps: Map<string, number>;
    }
  >();
  for (const a of anomalies) {
    if (options.zoneId !== 'all' && a.zoneId !== options.zoneId) continue;
    const h = new Date(a.timestamp).getUTCHours();
    const blockStart = Math.floor(h / 4) * 4;
    const k = `${a.zoneId}|${a.resourceType}|${a.dayType}|${blockStart}`;
    const entry = patMap.get(k) ?? {
      zoneId: a.zoneId,
      resourceType: a.resourceType,
      dayType: a.dayType,
      blockStart,
      obs: [] as number[],
      exp: [] as number[],
      pcts: [] as number[],
      fps: new Map<string, number>(),
    };
    entry.obs.push(a.observedValue);
    entry.exp.push(a.expectedValue);
    entry.pcts.push(a.deviationPercent);
    entry.fps.set(a.wasteFingerprint, (entry.fps.get(a.wasteFingerprint) ?? 0) + 1);
    patMap.set(k, entry);
  }

  const repeatedPatterns: RepeatedPattern[] = Array.from(patMap.entries())
    .filter(([, v]) => v.obs.length >= 2)
    .map(([k, v]) => {
      const topFp = Array.from(v.fps.entries()).sort((a, b) => b[1] - a[1])[0][0] as RepeatedPattern['dominantFingerprint'];
      return {
        id: `pat_${k}`,
        zoneId: v.zoneId,
        zoneName: ZONE_MAP[v.zoneId].name,
        resourceType: v.resourceType,
        dayType: v.dayType,
        hourWindow: `${String(v.blockStart).padStart(2, '0')}:00–${String(v.blockStart + 4).padStart(2, '0')}:00 UTC`,
        occurrences: v.obs.length,
        meanObserved: round2(v.obs.reduce((s, x) => s + x, 0) / v.obs.length),
        meanExpected: round2(v.exp.reduce((s, x) => s + x, 0) / v.exp.length),
        meanExcessPct: round2(v.pcts.reduce((s, x) => s + x, 0) / v.pcts.length),
        unit: (v.resourceType === 'electricity' ? 'kWh' : 'L') as 'kWh' | 'L',
        dominantFingerprint: topFp,
      };
    })
    .sort((a, b) => b.occurrences - a.occurrences || b.meanExcessPct - a.meanExcessPct);

  // Historical baseline profiles by zone + dayType + operating/off_hours
  const baselineProfiles: BaselineProfileRow[] = [];
  for (const zId of ZONE_ORDER) {
    for (const dt of ['weekday', 'weekend', 'holiday'] as DayType[]) {
      for (const period of ['operating', 'off_hours'] as const) {
        const subset = validUnfiltered.filter((r) => {
          if (r.zoneId !== zId || r.dayType !== dt) return false;
          const isOp = r.operatingStatus === 'operating' || r.operatingStatus === 'event';
          return period === 'operating' ? isOp : !isOp;
        });
        if (subset.length === 0) continue;
        const eStat = computeRobustStat(subset.map((r) => r.electricityKwh), 0.1);
        const wStat = computeRobustStat(subset.map((r) => r.waterLitres), 0.1);
        baselineProfiles.push({
          zoneId: zId,
          zoneName: ZONE_MAP[zId].name,
          dayType: dt,
          period,
          meanElectricityKwh: round2(eStat.mean),
          stdElectricityKwh: round2(eStat.std),
          meanWaterLitres: round2(wStat.mean),
          stdWaterLitres: round2(wStat.std),
          meanOccupancy: round2(subset.reduce((s, r) => s + r.occupancy, 0) / subset.length),
          sampleCount: subset.length,
        });
      }
    }
  }

  return {
    quality,
    granularity: options.granularity,
    zoneAggregates,
    timeBuckets,
    dayTypeProfiles,
    heatmap: {
      resourceType: options.resourceType,
      min: round2(minVal),
      mid: round2((minVal + maxVal) / 2),
      max: round2(maxVal),
      unit: options.resourceType === 'electricity' ? 'kWh' : 'L',
      cells: heatCells,
    },
    repeatedPatterns,
    baselineProfiles,
  };
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

export function previewCsvImport(
  csvText: string,
  existingKeys: Set<string>,
  dataSource: 'imported' | 'measured',
): { preview: CsvImportPreviewResponse; validReadings: SensorReading[] } {
  const rawLines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (rawLines.length < 2) {
    return {
      preview: {
        totalRows: 0,
        validCount: 0,
        duplicateCount: 0,
        invalidCount: 0,
        outlierWarningCount: 0,
        dataSource,
        rows: [],
      },
      validReadings: [],
    };
  }

  const headers = splitCsvLine(rawLines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9_]/g, ''));
  const colIndex = (candidates: string[]) => candidates.map((c) => headers.indexOf(c)).find((idx) => idx >= 0) ?? -1;

  const idxZone = colIndex(['zone_id', 'zoneid', 'zone']);
  const idxSensor = colIndex(['sensor_id', 'sensorid', 'sensor']);
  const idxTs = colIndex(['timestamp', 'datetime', 'time', 'date']);
  const idxOcc = colIndex(['occupancy', 'occupants', 'simulated_occupancy']);
  const idxElec = colIndex(['electricity_kwh', 'electricity', 'kwh', 'power_kwh']);
  const idxWater = colIndex(['water_litres', 'water_liters', 'water', 'litres', 'liters']);
  const idxDayType = colIndex(['day_type', 'daytype']);
  const idxOpStatus = colIndex(['operating_status', 'operatingstatus', 'status']);
  const idxOpHours = colIndex(['operating_hours', 'operatinghours']);

  const maxRows = Math.min(rawLines.length - 1, 5000);
  const rows: CsvImportPreviewRow[] = [];
  const validReadings: SensorReading[] = [];
  const batchSeen = new Set<string>();
  let validCount = 0;
  let duplicateCount = 0;
  let invalidCount = 0;
  let outlierWarningCount = 0;

  for (let i = 1; i <= maxRows; i++) {
    const cols = splitCsvLine(rawLines[i]);
    const zoneRaw = idxZone >= 0 ? (cols[idxZone] ?? '').toLowerCase().trim() : '';
    const tsRaw = idxTs >= 0 ? (cols[idxTs] ?? '').trim() : '';
    const occRaw = idxOcc >= 0 ? cols[idxOcc] : '';
    const elecRaw = idxElec >= 0 ? cols[idxElec] : '';
    const waterRaw = idxWater >= 0 ? cols[idxWater] : '';
    const dayRaw = idxDayType >= 0 ? (cols[idxDayType] ?? '').toLowerCase().trim() : '';
    const opRaw = idxOpStatus >= 0 ? (cols[idxOpStatus] ?? '').toLowerCase().trim() : '';
    const opHoursRaw = idxOpHours >= 0 ? (cols[idxOpHours] ?? '').trim() : '';

    const errors: string[] = [];
    if (!VALID_ZONES.has(zoneRaw)) {
      errors.push('Invalid zone_id (expected classroom, lab, washroom, seminar, or canteen)');
    }
    const parsedDate = new Date(tsRaw);
    const isoTs = Number.isNaN(parsedDate.getTime()) ? '' : parsedDate.toISOString();
    if (!isoTs) errors.push('Invalid ISO timestamp');

    const occ = occRaw === '' ? 0 : Number(occRaw);
    if (!Number.isFinite(occ) || occ < 0 || occ > 2000) errors.push('Invalid occupancy (0–2000)');

    const elec = Number(elecRaw);
    if (elecRaw === '' || !Number.isFinite(elec) || elec < 0 || elec > 5000) errors.push('Invalid electricity_kwh (0–5000)');

    const water = Number(waterRaw);
    if (waterRaw === '' || !Number.isFinite(water) || water < 0 || water > 50000) errors.push('Invalid water_litres (0–50000)');

    const zoneMeta = VALID_ZONES.has(zoneRaw) ? ZONE_MAP[zoneRaw as ZoneId] : null;
    const sensorId = (idxSensor >= 0 && cols[idxSensor] ? cols[idxSensor].slice(0, 32) : zoneMeta?.sensorId ?? 'UNKNOWN');
    const resolvedDayType: DayType = VALID_DAY_TYPES.has(dayRaw)
      ? (dayRaw as DayType)
      : parsedDate.getUTCDay() === 0 || parsedDate.getUTCDay() === 6
        ? 'weekend'
        : 'weekday';
    const resolvedOpStatus: SensorReading['operatingStatus'] = VALID_OP_STATUS.has(opRaw)
      ? (opRaw as SensorReading['operatingStatus'])
      : occ > 0
        ? 'operating'
        : 'closed';

    const key = `${sensorId}|${isoTs}`;
    let status: CsvImportPreviewRow['status'] = 'valid';
    let reason: string | null = null;
    const outlierWarning = Number.isFinite(elec) && Number.isFinite(water) && (elec > 45 || water > 450);

    if (errors.length > 0) {
      status = 'invalid';
      reason = errors.join('; ');
      invalidCount++;
    } else if (existingKeys.has(key) || batchSeen.has(key)) {
      status = 'duplicate';
      reason = existingKeys.has(key) ? 'Already exists in SQLite database' : 'Duplicate row inside uploaded CSV';
      duplicateCount++;
    } else {
      batchSeen.add(key);
      validCount++;
      if (outlierWarning) outlierWarningCount++;
      const compact = isoTs.replace(/[^0-9]/g, '').slice(0, 14);
      validReadings.push({
        id: `${dataSource === 'measured' ? 'msr' : 'imp'}_${sensorId.toLowerCase().replace(/[^a-z0-9_-]/g, '')}_${compact}`,
        sensorId,
        zoneId: zoneRaw as ZoneId,
        timestamp: isoTs,
        occupancy: Math.round(occ),
        electricityKwh: round2(elec),
        waterLitres: round2(water),
        operatingStatus: resolvedOpStatus,
        dayType: resolvedDayType,
        operatingHours: opHoursRaw || '08:00-18:00',
        sensorStatus: 'running',
        dataSource,
        scenarioLabel: dataSource === 'measured' ? 'Verified measured import' : 'Imported historical CSV',
        isDuplicate: false,
        isOutlierFlag: outlierWarning,
        qualityNote: outlierWarning ? 'Flagged during CSV preview (preserved)' : null,
      });
    }

    rows.push({
      lineNumber: i + 1,
      zoneId: zoneRaw,
      sensorId,
      timestamp: isoTs || tsRaw,
      occupancy: Number.isFinite(occ) ? Math.round(occ) : null,
      electricityKwh: elecRaw !== '' && Number.isFinite(elec) ? round2(elec) : null,
      waterLitres: waterRaw !== '' && Number.isFinite(water) ? round2(water) : null,
      dayType: resolvedDayType,
      operatingStatus: resolvedOpStatus,
      status,
      outlierWarning,
      reason,
    });
  }

  return {
    preview: {
      totalRows: maxRows,
      validCount,
      duplicateCount,
      invalidCount,
      outlierWarningCount,
      dataSource,
      rows: rows.slice(0, 200),
    },
    validReadings,
  };
}

export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Mitigate spreadsheet CSV formula injection on exported text cells
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function toCsvString(headers: string[], rows: unknown[][]): string {
  const headLine = headers.map((h) => escapeCsvCell(h)).join(',');
  const body = rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(',')).join('\n');
  return `${headLine}\n${body}\n`;
}
