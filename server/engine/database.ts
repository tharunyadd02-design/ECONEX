import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AnomalyDisposition,
  AnomalyEvent,
  DataSource,
  LeakageInvestigation,
  LeakageStatus,
  ModelMetadataRecord,
  PredictionPoint,
  ResourceType,
  SavedDecisionScenario,
  SensorConfig,
  SensorReading,
  SyncQueueItem,
  ZoneGreenScore,
  ZoneId,
} from '../../shared/types.ts';
import { CAMPUS_ZONES } from '../virtual_sensors/base_sensor.ts';

const WORKSPACE_ROOT = path.resolve(process.cwd());
const DEFAULT_DB_RELATIVE = process.env.DATABASE_PATH || 'data/campus.db';

function resolveSafeLocalPath(relOrAbs: string, fallbackRelative: string): string {
  const candidate = path.resolve(WORKSPACE_ROOT, relOrAbs);
  if (candidate === WORKSPACE_ROOT || !candidate.startsWith(WORKSPACE_ROOT + path.sep)) {
    return path.resolve(WORKSPACE_ROOT, fallbackRelative);
  }
  return candidate;
}

export const DATABASE_FILE = resolveSafeLocalPath(DEFAULT_DB_RELATIVE, 'data/campus.db');
export const MODELS_DIRECTORY = resolveSafeLocalPath(process.env.MODELS_DIR || 'models', 'models');

export class CampusDatabase {
  private db: DatabaseSync;
  readonly dbPath: string;

  get rawConnection(): DatabaseSync {
    return this.db;
  }

  constructor(customPath?: string) {
    this.dbPath = customPath ?? DATABASE_FILE;
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    fs.mkdirSync(MODELS_DIRECTORY, { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.seedZones();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS campus_zones (
        zone_id TEXT PRIMARY KEY,
        code TEXT NOT NULL,
        name TEXT NOT NULL,
        wing TEXT NOT NULL,
        sensor_id TEXT NOT NULL UNIQUE,
        water_branch TEXT NOT NULL,
        electrical_feeder TEXT NOT NULL,
        shared_water_group TEXT,
        floor_area_sqm REAL NOT NULL,
        max_capacity INTEGER NOT NULL,
        min_electricity_per_occupant REAL NOT NULL,
        min_water_per_occupant REAL NOT NULL,
        description TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sensor_configurations (
        sensor_id TEXT PRIMARY KEY,
        zone_id TEXT NOT NULL UNIQUE,
        zone_name TEXT NOT NULL,
        zone_code TEXT NOT NULL,
        status TEXT NOT NULL,
        operating_start_hour INTEGER NOT NULL,
        operating_end_hour INTEGER NOT NULL,
        sampling_interval_minutes INTEGER NOT NULL,
        day_type_override TEXT NOT NULL,
        peak_occupancy INTEGER NOT NULL,
        base_electricity_kwh REAL NOT NULL,
        base_water_litres REAL NOT NULL,
        active_fault TEXT NOT NULL,
        fault_started_at TEXT,
        seed INTEGER NOT NULL,
        schedule_summary TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (zone_id) REFERENCES campus_zones(zone_id)
      );

      CREATE TABLE IF NOT EXISTS sensor_readings (
        id TEXT PRIMARY KEY,
        sensor_id TEXT NOT NULL,
        zone_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        occupancy INTEGER NOT NULL,
        electricity_kwh REAL NOT NULL,
        water_litres REAL NOT NULL,
        operating_status TEXT NOT NULL,
        day_type TEXT NOT NULL,
        operating_hours TEXT NOT NULL,
        sensor_status TEXT NOT NULL,
        data_source TEXT NOT NULL,
        scenario_label TEXT NOT NULL,
        is_duplicate INTEGER NOT NULL DEFAULT 0,
        is_outlier_flag INTEGER NOT NULL DEFAULT 0,
        quality_note TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (zone_id) REFERENCES campus_zones(zone_id)
      );

      CREATE INDEX IF NOT EXISTS idx_readings_zone_ts ON sensor_readings(zone_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_readings_sensor_ts ON sensor_readings(sensor_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_readings_ts ON sensor_readings(timestamp);

      CREATE TABLE IF NOT EXISTS anomaly_events (
        id TEXT PRIMARY KEY,
        reading_id TEXT NOT NULL,
        sensor_id TEXT NOT NULL,
        zone_id TEXT NOT NULL,
        zone_name TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        observed_value REAL NOT NULL,
        expected_value REAL NOT NULL,
        expected_std REAL NOT NULL,
        deviation_percent REAL NOT NULL,
        anomaly_score REAL NOT NULL,
        is_anomaly INTEGER NOT NULL,
        severity TEXT NOT NULL,
        detection_method TEXT NOT NULL,
        model_version TEXT NOT NULL,
        waste_fingerprint TEXT NOT NULL,
        occupancy INTEGER NOT NULL,
        operating_status TEXT NOT NULL,
        day_type TEXT NOT NULL,
        data_source TEXT NOT NULL,
        summary TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        hypotheses_json TEXT NOT NULL,
        recommended_action TEXT NOT NULL,
        estimated_excess_value REAL NOT NULL,
        unit TEXT NOT NULL,
        disposition TEXT NOT NULL DEFAULT 'open',
        analyst_note TEXT NOT NULL DEFAULT '',
        detected_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_anomalies_ts ON anomaly_events(timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_anomalies_zone ON anomaly_events(zone_id, resource_type);

      CREATE TABLE IF NOT EXISTS prediction_records (
        id TEXT PRIMARY KEY,
        zone_id TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        horizon_step INTEGER NOT NULL,
        predicted_value REAL NOT NULL,
        lower_bound REAL NOT NULL,
        upper_bound REAL NOT NULL,
        actual_value REAL,
        residual REAL,
        early_warning INTEGER NOT NULL DEFAULT 0,
        warning_reason TEXT,
        model_type TEXT NOT NULL,
        generated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS leakage_investigations (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        scope TEXT NOT NULL,
        water_branch TEXT NOT NULL,
        affected_zones_json TEXT NOT NULL,
        affected_zone_names_json TEXT NOT NULL,
        affected_sensors_json TEXT NOT NULL,
        start_timestamp TEXT NOT NULL,
        end_timestamp TEXT NOT NULL,
        duration_hours INTEGER NOT NULL,
        observed_total_litres REAL NOT NULL,
        expected_total_litres REAL NOT NULL,
        estimated_wasted_litres REAL NOT NULL,
        peak_flow_lph REAL NOT NULL,
        zero_occupancy_hours INTEGER NOT NULL,
        off_hours_count INTEGER NOT NULL,
        continuous_streak_hours INTEGER NOT NULL,
        confidence_level TEXT NOT NULL,
        confidence_score REAL NOT NULL,
        indicators_json TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        hypotheses_json TEXT NOT NULL,
        recommendation TEXT NOT NULL,
        data_source TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        analyst_note TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sustainability_metrics (
        id TEXT PRIMARY KEY,
        zone_id TEXT NOT NULL,
        zone_name TEXT NOT NULL,
        total_score REAL NOT NULL,
        efficiency_sub_score REAL NOT NULL,
        off_hours_restraint_sub_score REAL NOT NULL,
        anomaly_control_sub_score REAL NOT NULL,
        essential_service_sub_score REAL NOT NULL,
        essential_service_compliant INTEGER NOT NULL,
        recent_waste_change_pct REAL NOT NULL,
        open_anomaly_count INTEGER NOT NULL,
        calculated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS decision_scenarios (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        zone_id TEXT NOT NULL,
        horizon_days INTEGER NOT NULL,
        saved_electricity_kwh REAL NOT NULL,
        saved_water_litres REAL NOT NULL,
        estimated_cost_savings REAL NOT NULL,
        estimated_co2_avoided_kg REAL NOT NULL,
        input_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sync_queue (
        id TEXT PRIMARY KEY,
        table_name TEXT NOT NULL,
        record_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        queued_at TEXT NOT NULL,
        synced_at TEXT,
        UNIQUE(table_name, record_id)
      );

      CREATE TABLE IF NOT EXISTS model_metadata (
        model_key TEXT PRIMARY KEY,
        resource_type TEXT NOT NULL,
        algorithm TEXT NOT NULL,
        version TEXT NOT NULL,
        training_sample_count INTEGER NOT NULL,
        anomaly_count INTEGER NOT NULL,
        num_trees INTEGER NOT NULL,
        subsample_size INTEGER NOT NULL,
        threshold_score REAL NOT NULL,
        contamination REAL NOT NULL,
        features_json TEXT NOT NULL,
        artifact_path TEXT NOT NULL,
        trained_at TEXT NOT NULL,
        notes TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alert_recipients (
        id TEXT PRIMARY KEY,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL,
        building TEXT NOT NULL,
        floor TEXT NOT NULL,
        assigned_zones_json TEXT NOT NULL,
        assigned_rooms_json TEXT NOT NULL,
        responsibility TEXT NOT NULL,
        available INTEGER NOT NULL DEFAULT 1,
        nearby_zone TEXT,
        private_email TEXT NOT NULL DEFAULT '',
        private_phone TEXT NOT NULL DEFAULT '',
        student_code TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS alert_routing_rules (
        id TEXT PRIMARY KEY,
        zone_id TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        alert_category TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        target_roles_json TEXT NOT NULL,
        escalation_roles_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS smart_alerts (
        alert_id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        zone_id TEXT NOT NULL,
        zone_name TEXT NOT NULL,
        room_id TEXT NOT NULL,
        room_label TEXT NOT NULL,
        sensor_id TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        alert_category TEXT NOT NULL,
        device_ids_json TEXT NOT NULL,
        device_summary TEXT NOT NULL,
        condition_key TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        detection_reason TEXT NOT NULL,
        detection_source TEXT NOT NULL,
        anomaly_id TEXT,
        anomaly_score REAL NOT NULL DEFAULT 0,
        observed_value REAL NOT NULL DEFAULT 0,
        expected_value REAL NOT NULL DEFAULT 0,
        unit TEXT NOT NULL,
        occupancy INTEGER NOT NULL DEFAULT 0,
        operating_status TEXT NOT NULL,
        event_scheduled INTEGER NOT NULL DEFAULT 0,
        persistence_minutes INTEGER NOT NULL DEFAULT 0,
        severity TEXT NOT NULL,
        status TEXT NOT NULL,
        recommended_action TEXT NOT NULL,
        recipient_role TEXT NOT NULL,
        recipient_id TEXT,
        assigned_recipients_json TEXT NOT NULL,
        no_recipient_warning TEXT,
        acknowledgement_status TEXT NOT NULL DEFAULT 'unacknowledged',
        acknowledged_by TEXT,
        acknowledged_at TEXT,
        acknowledgement_note TEXT NOT NULL DEFAULT '',
        action_status TEXT NOT NULL DEFAULT 'pending',
        action_reported_by TEXT,
        action_reported_at TEXT,
        action_note TEXT NOT NULL DEFAULT '',
        verification_status TEXT NOT NULL DEFAULT 'pending',
        verified_by TEXT,
        verified_at TEXT,
        verification_method TEXT,
        verification_note TEXT NOT NULL DEFAULT '',
        escalated_at TEXT,
        escalation_reason TEXT,
        resolved_at TEXT,
        data_source TEXT NOT NULL,
        estimated_savings TEXT NOT NULL,
        workflow_step INTEGER NOT NULL DEFAULT 6,
        history_json TEXT NOT NULL,
        duplicate_suppressed_count INTEGER NOT NULL DEFAULT 0,
        last_seen_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_smart_alerts_status ON smart_alerts(status, timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_smart_alerts_cond ON smart_alerts(condition_key, status);

      CREATE TABLE IF NOT EXISTS alert_deliveries (
        id TEXT PRIMARY KEY,
        alert_id TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        recipient_role TEXT NOT NULL,
        recipient_label TEXT NOT NULL,
        channel TEXT NOT NULL,
        status TEXT NOT NULL,
        message TEXT NOT NULL,
        read_at TEXT,
        created_at TEXT NOT NULL,
        delivered_at TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        data_source TEXT NOT NULL,
        FOREIGN KEY (alert_id) REFERENCES smart_alerts(alert_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_alert_deliveries_recipient ON alert_deliveries(recipient_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_alert_deliveries_status ON alert_deliveries(status);

      CREATE TABLE IF NOT EXISTS virtual_device_states (
        device_id TEXT PRIMARY KEY,
        zone_id TEXT NOT NULL,
        room_id TEXT NOT NULL,
        room_label TEXT NOT NULL,
        sensor_id TEXT NOT NULL,
        device_type TEXT NOT NULL,
        device_name TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        status TEXT NOT NULL,
        rated_load_per_hour REAL NOT NULL,
        unit TEXT NOT NULL,
        is_protected INTEGER NOT NULL DEFAULT 0,
        protection_reason TEXT,
        last_changed_at TEXT NOT NULL,
        last_changed_by TEXT NOT NULL,
        change_source TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_simulation_logs (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        zone_id TEXT NOT NULL,
        room_id TEXT NOT NULL,
        room_label TEXT NOT NULL,
        device_id TEXT NOT NULL,
        device_name TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        previous_state TEXT NOT NULL,
        new_state TEXT NOT NULL,
        triggered_by TEXT NOT NULL,
        triggered_by_role TEXT NOT NULL,
        linked_alert_id TEXT,
        estimated_hourly_reduction REAL NOT NULL,
        unit TEXT NOT NULL,
        simulated_savings_amount REAL NOT NULL,
        simulated_cost_savings REAL NOT NULL,
        data_source TEXT NOT NULL DEFAULT 'simulation',
        physical_actuation_occurred INTEGER NOT NULL DEFAULT 0,
        note TEXT NOT NULL
      );
    `);
  }

  private seedZones(): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO campus_zones (
        zone_id, code, name, wing, sensor_id, water_branch, electrical_feeder,
        shared_water_group, floor_area_sqm, max_capacity,
        min_electricity_per_occupant, min_water_per_occupant, description
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const z of CAMPUS_ZONES) {
      stmt.run(
        z.zoneId,
        z.code,
        z.name,
        z.wing,
        z.sensorId,
        z.waterBranch,
        z.electricalFeeder,
        z.sharedWaterGroup,
        z.floorAreaSqm,
        z.maxCapacity,
        z.minElectricityPerOccupant,
        z.minWaterPerOccupant,
        z.description,
      );
    }
  }

  getState(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_state WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setState(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)').run(key, value);
  }

  saveSensorConfigs(configs: SensorConfig[]): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO sensor_configurations (
        sensor_id, zone_id, zone_name, zone_code, status,
        operating_start_hour, operating_end_hour, sampling_interval_minutes,
        day_type_override, peak_occupancy, base_electricity_kwh, base_water_litres,
        active_fault, fault_started_at, seed, schedule_summary, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const c of configs) {
      stmt.run(
        c.sensorId,
        c.zoneId,
        c.zoneName,
        c.zoneCode,
        c.status,
        c.operatingStartHour,
        c.operatingEndHour,
        c.samplingIntervalMinutes,
        c.dayTypeOverride,
        c.peakOccupancy,
        c.baseElectricityKwh,
        c.baseWaterLitres,
        c.activeFault,
        c.faultStartedAt,
        c.seed,
        c.scheduleSummary,
        c.updatedAt,
      );
    }
  }

  getSensorConfigs(): SensorConfig[] {
    const rows = this.db.prepare('SELECT * FROM sensor_configurations ORDER BY zone_code ASC').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      sensorId: String(r.sensor_id),
      zoneId: String(r.zone_id) as ZoneId,
      zoneName: String(r.zone_name),
      zoneCode: String(r.zone_code),
      status: String(r.status) as SensorConfig['status'],
      operatingStartHour: Number(r.operating_start_hour),
      operatingEndHour: Number(r.operating_end_hour),
      samplingIntervalMinutes: Number(r.sampling_interval_minutes),
      dayTypeOverride: String(r.day_type_override) as SensorConfig['dayTypeOverride'],
      peakOccupancy: Number(r.peak_occupancy),
      baseElectricityKwh: Number(r.base_electricity_kwh),
      baseWaterLitres: Number(r.base_water_litres),
      activeFault: String(r.active_fault) as SensorConfig['activeFault'],
      faultStartedAt: r.fault_started_at ? String(r.fault_started_at) : null,
      seed: Number(r.seed),
      scheduleSummary: String(r.schedule_summary),
      updatedAt: String(r.updated_at),
    }));
  }

  insertReadings(readings: SensorReading[]): number {
    if (readings.length === 0) return 0;
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO sensor_readings (
        id, sensor_id, zone_id, timestamp, occupancy, electricity_kwh, water_litres,
        operating_status, day_type, operating_hours, sensor_status, data_source,
        scenario_label, is_duplicate, is_outlier_flag, quality_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.db.exec('BEGIN');
    try {
      for (const r of readings) {
        stmt.run(
          r.id,
          r.sensorId,
          r.zoneId,
          r.timestamp,
          r.occupancy,
          r.electricityKwh,
          r.waterLitres,
          r.operatingStatus,
          r.dayType,
          r.operatingHours,
          r.sensorStatus,
          r.dataSource,
          r.scenarioLabel,
          r.isDuplicate ? 1 : 0,
          r.isOutlierFlag ? 1 : 0,
          r.qualityNote,
        );
      }
      this.db.exec('COMMIT');
      return readings.length;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  clearAllOperationalData(): void {
    this.db.exec(`
      DELETE FROM sensor_readings;
      DELETE FROM anomaly_events;
      DELETE FROM prediction_records;
      DELETE FROM leakage_investigations;
      DELETE FROM sustainability_metrics;
      DELETE FROM sync_queue;
      DELETE FROM alert_deliveries;
      DELETE FROM smart_alerts;
      DELETE FROM automation_simulation_logs;
    `);
  }

  private mapReading(r: Record<string, unknown>): SensorReading {
    return {
      id: String(r.id),
      sensorId: String(r.sensor_id),
      zoneId: String(r.zone_id) as ZoneId,
      timestamp: String(r.timestamp),
      occupancy: Number(r.occupancy),
      electricityKwh: Number(r.electricity_kwh),
      waterLitres: Number(r.water_litres),
      operatingStatus: String(r.operating_status) as SensorReading['operatingStatus'],
      dayType: String(r.day_type) as SensorReading['dayType'],
      operatingHours: String(r.operating_hours),
      sensorStatus: String(r.sensor_status) as SensorReading['sensorStatus'],
      dataSource: String(r.data_source) as DataSource,
      scenarioLabel: String(r.scenario_label),
      isDuplicate: Number(r.is_duplicate) === 1,
      isOutlierFlag: Number(r.is_outlier_flag) === 1,
      qualityNote: r.quality_note ? String(r.quality_note) : null,
    };
  }

  getReadings(options?: {
    zoneId?: ZoneId | 'all';
    dataSource?: DataSource | 'all';
    dayType?: string;
    includeDuplicates?: boolean;
    limit?: number;
    order?: 'ASC' | 'DESC';
    sinceIso?: string;
  }): SensorReading[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.zoneId && options.zoneId !== 'all') {
      clauses.push('zone_id = ?');
      params.push(options.zoneId);
    }
    if (options?.dataSource && options.dataSource !== 'all') {
      clauses.push('data_source = ?');
      params.push(options.dataSource);
    }
    if (options?.dayType && options.dayType !== 'all') {
      clauses.push('day_type = ?');
      params.push(options.dayType);
    }
    if (!options?.includeDuplicates) {
      clauses.push('is_duplicate = 0');
    }
    if (options?.sinceIso) {
      clauses.push('timestamp >= ?');
      params.push(options.sinceIso);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const order = options?.order === 'DESC' ? 'DESC' : 'ASC';
    const limitSql = options?.limit && options.limit > 0 ? 'LIMIT ?' : '';
    if (limitSql && options?.limit) {
      params.push(Math.min(20000, Math.floor(options.limit)));
    }

    const sql = `SELECT * FROM sensor_readings ${where} ORDER BY timestamp ${order}, zone_id ASC ${limitSql}`;
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapReading(r));
  }

  getReadingKeysSet(): Set<string> {
    const rows = this.db.prepare('SELECT sensor_id, timestamp FROM sensor_readings').all() as Array<{
      sensor_id: string;
      timestamp: string;
    }>;
    const set = new Set<string>();
    for (const r of rows) {
      set.add(`${r.sensor_id}|${r.timestamp}`);
    }
    return set;
  }

  getReadingCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) as c FROM sensor_readings').get() as { c: number };
    return Number(row.c);
  }

  getProvenanceCounts(): { simulation: number; imported: number; measured: number } {
    const rows = this.db
      .prepare('SELECT data_source, COUNT(*) as c FROM sensor_readings WHERE is_duplicate = 0 GROUP BY data_source')
      .all() as Array<{ data_source: string; c: number }>;
    const out = { simulation: 0, imported: 0, measured: 0 };
    for (const r of rows) {
      if (r.data_source === 'simulation') out.simulation = Number(r.c);
      else if (r.data_source === 'imported') out.imported = Number(r.c);
      else if (r.data_source === 'measured') out.measured = Number(r.c);
    }
    return out;
  }

  getLatestReadingTimestamp(): string | null {
    const row = this.db.prepare('SELECT MAX(timestamp) as ts FROM sensor_readings').get() as { ts: string | null };
    return row?.ts ?? null;
  }

  updateReadingQualityFlags(duplicateIds: string[], outlierIds: string[]): void {
    this.db.exec('BEGIN');
    try {
      this.db.exec('UPDATE sensor_readings SET is_duplicate = 0, is_outlier_flag = 0');
      const dupStmt = this.db.prepare(
        "UPDATE sensor_readings SET is_duplicate = 1, quality_note = 'Duplicate sensor timestamp flagged (preserved for audit)' WHERE id = ?",
      );
      for (const id of duplicateIds) dupStmt.run(id);

      const outStmt = this.db.prepare(
        "UPDATE sensor_readings SET is_outlier_flag = 1, quality_note = 'Statistical IQR outlier flagged and preserved for anomaly analysis' WHERE id = ?",
      );
      for (const id of outlierIds) outStmt.run(id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  upsertAnomalies(events: AnomalyEvent[], replaceAll = false): void {
    // Preserve user analyst dispositions and notes across recomputation
    const existing = this.db
      .prepare('SELECT id, disposition, analyst_note FROM anomaly_events')
      .all() as Array<{ id: string; disposition: string; analyst_note: string }>;
    const dispositionMap = new Map<string, { disposition: AnomalyDisposition; analystNote: string }>();
    for (const e of existing) {
      dispositionMap.set(e.id, {
        disposition: e.disposition as AnomalyDisposition,
        analystNote: e.analyst_note,
      });
    }

    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO anomaly_events (
        id, reading_id, sensor_id, zone_id, zone_name, resource_type, timestamp,
        observed_value, expected_value, expected_std, deviation_percent, anomaly_score,
        is_anomaly, severity, detection_method, model_version, waste_fingerprint,
        occupancy, operating_status, day_type, data_source, summary,
        evidence_json, hypotheses_json, recommended_action, estimated_excess_value,
        unit, disposition, analyst_note, detected_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec('BEGIN');
    try {
      if (replaceAll) {
        this.db.exec('DELETE FROM anomaly_events');
      }
      for (const a of events) {
        const prev = dispositionMap.get(a.id);
        stmt.run(
          a.id,
          a.readingId,
          a.sensorId,
          a.zoneId,
          a.zoneName,
          a.resourceType,
          a.timestamp,
          a.observedValue,
          a.expectedValue,
          a.expectedStd,
          a.deviationPercent,
          a.anomalyScore,
          a.isAnomaly ? 1 : 0,
          a.severity,
          a.detectionMethod,
          a.modelVersion,
          a.wasteFingerprint,
          a.occupancy,
          a.operatingStatus,
          a.dayType,
          a.dataSource,
          a.summary,
          JSON.stringify(a.evidence),
          JSON.stringify(a.hypotheses),
          a.recommendedAction,
          a.estimatedExcessValue,
          a.unit,
          prev ? prev.disposition : a.disposition,
          prev ? prev.analystNote : a.analystNote,
          a.detectedAt,
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getAnomalies(options?: {
    zoneId?: ZoneId | 'all';
    resourceType?: ResourceType | 'all';
    severity?: string;
    fingerprint?: string;
    disposition?: string;
    limit?: number;
  }): AnomalyEvent[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.zoneId && options.zoneId !== 'all') {
      clauses.push('zone_id = ?');
      params.push(options.zoneId);
    }
    if (options?.resourceType && options.resourceType !== 'all') {
      clauses.push('resource_type = ?');
      params.push(options.resourceType);
    }
    if (options?.severity && options.severity !== 'all') {
      clauses.push('severity = ?');
      params.push(options.severity);
    }
    if (options?.fingerprint && options.fingerprint !== 'all') {
      clauses.push('waste_fingerprint = ?');
      params.push(options.fingerprint);
    }
    if (options?.disposition && options.disposition !== 'all') {
      clauses.push('disposition = ?');
      params.push(options.disposition);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(2000, Math.max(1, options?.limit ?? 300));
    params.push(limit);

    const rows = this.db
      .prepare(`SELECT * FROM anomaly_events ${where} ORDER BY timestamp DESC, anomaly_score DESC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      readingId: String(r.reading_id),
      sensorId: String(r.sensor_id),
      zoneId: String(r.zone_id) as ZoneId,
      zoneName: String(r.zone_name),
      resourceType: String(r.resource_type) as ResourceType,
      timestamp: String(r.timestamp),
      observedValue: Number(r.observed_value),
      expectedValue: Number(r.expected_value),
      expectedStd: Number(r.expected_std),
      deviationPercent: Number(r.deviation_percent),
      anomalyScore: Number(r.anomaly_score),
      isAnomaly: Number(r.is_anomaly) === 1,
      severity: String(r.severity) as AnomalyEvent['severity'],
      detectionMethod: String(r.detection_method) as AnomalyEvent['detectionMethod'],
      modelVersion: String(r.model_version),
      wasteFingerprint: String(r.waste_fingerprint) as AnomalyEvent['wasteFingerprint'],
      occupancy: Number(r.occupancy),
      operatingStatus: String(r.operating_status) as AnomalyEvent['operatingStatus'],
      dayType: String(r.day_type) as AnomalyEvent['dayType'],
      dataSource: String(r.data_source) as DataSource,
      summary: String(r.summary),
      evidence: JSON.parse(String(r.evidence_json)) as string[],
      hypotheses: JSON.parse(String(r.hypotheses_json)) as string[],
      recommendedAction: String(r.recommended_action),
      estimatedExcessValue: Number(r.estimated_excess_value),
      unit: String(r.unit) as 'kWh' | 'L',
      disposition: String(r.disposition) as AnomalyDisposition,
      analystNote: String(r.analyst_note),
      detectedAt: String(r.detected_at),
    }));
  }

  updateAnomalyDisposition(id: string, disposition: AnomalyDisposition, analystNote: string): boolean {
    const info = this.db
      .prepare('UPDATE anomaly_events SET disposition = ?, analyst_note = ? WHERE id = ?')
      .run(disposition, analystNote.slice(0, 800), id);
    return Number(info.changes) > 0;
  }

  saveModelMetadata(record: ModelMetadataRecord): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO model_metadata (
          model_key, resource_type, algorithm, version, training_sample_count,
          anomaly_count, num_trees, subsample_size, threshold_score, contamination,
          features_json, artifact_path, trained_at, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.modelKey,
        record.resourceType,
        record.algorithm,
        record.version,
        record.trainingSampleCount,
        record.anomalyCount,
        record.numTrees,
        record.subsampleSize,
        record.thresholdScore,
        record.contamination,
        JSON.stringify(record.features),
        record.artifactPath,
        record.trainedAt,
        record.notes,
      );
  }

  getModelMetadata(): ModelMetadataRecord[] {
    const rows = this.db.prepare('SELECT * FROM model_metadata ORDER BY resource_type ASC').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      modelKey: String(r.model_key),
      resourceType: String(r.resource_type) as ResourceType,
      algorithm: String(r.algorithm) as ModelMetadataRecord['algorithm'],
      version: String(r.version),
      trainingSampleCount: Number(r.training_sample_count),
      anomalyCount: Number(r.anomaly_count),
      numTrees: Number(r.num_trees),
      subsampleSize: Number(r.subsample_size),
      thresholdScore: Number(r.threshold_score),
      contamination: Number(r.contamination),
      features: JSON.parse(String(r.features_json)) as string[],
      artifactPath: String(r.artifact_path),
      trainedAt: String(r.trained_at),
      notes: String(r.notes),
    }));
  }

  savePredictions(points: PredictionPoint[]): void {
    const future = points.filter((p) => p.dataKind === 'predicted');
    if (future.length === 0) return;
    const zoneId = future[0].zoneId;
    const resourceType = future[0].resourceType;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO prediction_records (
        id, zone_id, resource_type, timestamp, horizon_step,
        predicted_value, lower_bound, upper_bound, actual_value, residual,
        early_warning, warning_reason, model_type, generated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM prediction_records WHERE zone_id = ? AND resource_type = ?').run(zoneId, resourceType);
      for (const p of future) {
        stmt.run(
          p.id,
          p.zoneId,
          p.resourceType,
          p.timestamp,
          p.horizonStep,
          p.predictedValue,
          p.lowerBound,
          p.upperBound,
          p.actualValue,
          p.residual,
          p.earlyWarning ? 1 : 0,
          p.warningReason,
          p.modelType,
          now,
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  upsertLeakageInvestigations(items: LeakageInvestigation[]): void {
    const existing = this.db
      .prepare('SELECT id, status, analyst_note FROM leakage_investigations')
      .all() as Array<{ id: string; status: string; analyst_note: string }>;
    const prevMap = new Map<string, { status: LeakageStatus; analystNote: string }>();
    for (const r of existing) {
      prevMap.set(r.id, { status: r.status as LeakageStatus, analystNote: r.analyst_note });
    }
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO leakage_investigations (
        id, label, scope, water_branch, affected_zones_json, affected_zone_names_json,
        affected_sensors_json, start_timestamp, end_timestamp, duration_hours,
        observed_total_litres, expected_total_litres, estimated_wasted_litres,
        peak_flow_lph, zero_occupancy_hours, off_hours_count, continuous_streak_hours,
        confidence_level, confidence_score, indicators_json, evidence_json,
        hypotheses_json, recommendation, data_source, status, analyst_note, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.db.exec('BEGIN');
    try {
      for (const item of items) {
        const prev = prevMap.get(item.id);
        stmt.run(
          item.id,
          item.label,
          item.scope,
          item.waterBranch,
          JSON.stringify(item.affectedZones),
          JSON.stringify(item.affectedZoneNames),
          JSON.stringify(item.affectedSensors),
          item.startTimestamp,
          item.endTimestamp,
          item.durationHours,
          item.observedTotalLitres,
          item.expectedTotalLitres,
          item.estimatedWastedLitres,
          item.peakFlowLitresPerHour,
          item.zeroOccupancyHours,
          item.offHoursCount,
          item.continuousStreakHours,
          item.confidenceLevel,
          item.confidenceScore,
          JSON.stringify(item.indicators),
          JSON.stringify(item.evidence),
          JSON.stringify(item.hypotheses),
          item.recommendation,
          item.dataSource,
          prev ? prev.status : item.status,
          prev ? prev.analystNote : item.analystNote,
          item.updatedAt,
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getLeakageInvestigations(): LeakageInvestigation[] {
    const rows = this.db
      .prepare('SELECT * FROM leakage_investigations ORDER BY end_timestamp DESC, confidence_score DESC LIMIT 100')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      label: String(r.label) as LeakageInvestigation['label'],
      scope: String(r.scope) as LeakageInvestigation['scope'],
      waterBranch: String(r.water_branch),
      affectedZones: JSON.parse(String(r.affected_zones_json)) as ZoneId[],
      affectedZoneNames: JSON.parse(String(r.affected_zone_names_json)) as string[],
      affectedSensors: JSON.parse(String(r.affected_sensors_json)) as string[],
      startTimestamp: String(r.start_timestamp),
      endTimestamp: String(r.end_timestamp),
      durationHours: Number(r.duration_hours),
      observedTotalLitres: Number(r.observed_total_litres),
      expectedTotalLitres: Number(r.expected_total_litres),
      estimatedWastedLitres: Number(r.estimated_wasted_litres),
      peakFlowLitresPerHour: Number(r.peak_flow_lph),
      zeroOccupancyHours: Number(r.zero_occupancy_hours),
      offHoursCount: Number(r.off_hours_count),
      continuousStreakHours: Number(r.continuous_streak_hours),
      confidenceLevel: String(r.confidence_level) as LeakageInvestigation['confidenceLevel'],
      confidenceScore: Number(r.confidence_score),
      indicators: JSON.parse(String(r.indicators_json)) as string[],
      evidence: JSON.parse(String(r.evidence_json)) as string[],
      hypotheses: JSON.parse(String(r.hypotheses_json)) as string[],
      recommendation: String(r.recommendation),
      dataSource: String(r.data_source) as DataSource,
      status: String(r.status) as LeakageStatus,
      analystNote: String(r.analyst_note),
      updatedAt: String(r.updated_at),
    }));
  }

  updateLeakageStatus(id: string, status: LeakageStatus, analystNote: string): boolean {
    const info = this.db
      .prepare('UPDATE leakage_investigations SET status = ?, analyst_note = ?, updated_at = ? WHERE id = ?')
      .run(status, analystNote.slice(0, 800), new Date().toISOString(), id);
    return Number(info.changes) > 0;
  }

  saveSustainabilitySnapshot(scores: ZoneGreenScore[], calculatedAt: string): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO sustainability_metrics (
        id, zone_id, zone_name, total_score, efficiency_sub_score,
        off_hours_restraint_sub_score, anomaly_control_sub_score,
        essential_service_sub_score, essential_service_compliant,
        recent_waste_change_pct, open_anomaly_count, calculated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const dayKey = calculatedAt.slice(0, 13);
    for (const s of scores) {
      stmt.run(
        `sust_${s.zoneId}_${dayKey}`,
        s.zoneId,
        s.zoneName,
        s.totalScore,
        s.efficiencySubScore,
        s.offHoursRestraintSubScore,
        s.anomalyControlSubScore,
        s.essentialServiceSubScore,
        s.essentialServiceCompliant ? 1 : 0,
        s.recentWasteChangePct,
        s.openAnomalyCount,
        calculatedAt,
      );
    }
  }

  saveDecisionScenario(scenario: SavedDecisionScenario): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO decision_scenarios (
          id, name, zone_id, horizon_days, saved_electricity_kwh,
          saved_water_litres, estimated_cost_savings, estimated_co2_avoided_kg,
          input_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        scenario.id,
        scenario.name,
        scenario.zoneId,
        scenario.horizonDays,
        scenario.savedElectricityKwh,
        scenario.savedWaterLitres,
        scenario.estimatedCostSavings,
        scenario.estimatedCo2AvoidedKg,
        scenario.inputJson,
        scenario.createdAt,
      );
  }

  getDecisionScenarios(): SavedDecisionScenario[] {
    const rows = this.db
      .prepare('SELECT * FROM decision_scenarios ORDER BY created_at DESC LIMIT 30')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      zoneId: String(r.zone_id) as ZoneId | 'all',
      horizonDays: Number(r.horizon_days),
      savedElectricityKwh: Number(r.saved_electricity_kwh),
      savedWaterLitres: Number(r.saved_water_litres),
      estimatedCostSavings: Number(r.estimated_cost_savings),
      estimatedCo2AvoidedKg: Number(r.estimated_co2_avoided_kg),
      inputJson: String(r.input_json),
      createdAt: String(r.created_at),
    }));
  }

  enqueueSyncRecords(tableName: string, records: Array<{ id: string; payload: unknown }>): number {
    const allowedTables = new Set([
      'campus_zones',
      'sensor_readings',
      'anomaly_events',
      'prediction_records',
      'sensor_configurations',
      'sustainability_metrics',
      'model_metadata',
    ]);
    if (!allowedTables.has(tableName) || records.length === 0) return 0;

    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO sync_queue (id, table_name, record_id, payload_json, status, attempts, last_error, queued_at, synced_at)
      VALUES (?, ?, ?, ?, 'pending', 0, NULL, ?, NULL)
      ON CONFLICT(table_name, record_id) DO UPDATE SET
        payload_json = excluded.payload_json,
        status = CASE WHEN sync_queue.status = 'synced' THEN 'synced' ELSE 'pending' END
    `);
    let count = 0;
    this.db.exec('BEGIN');
    try {
      for (const r of records) {
        stmt.run(`sq_${tableName}_${r.id}`, tableName, r.id, JSON.stringify(r.payload), now);
        count++;
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return count;
  }

  getSyncQueueCounts(): { pending: number; synced: number; failed: number } {
    const rows = this.db
      .prepare('SELECT status, COUNT(*) as c FROM sync_queue GROUP BY status')
      .all() as Array<{ status: string; c: number }>;
    const out = { pending: 0, synced: 0, failed: 0 };
    for (const r of rows) {
      if (r.status === 'pending') out.pending = Number(r.c);
      else if (r.status === 'synced') out.synced = Number(r.c);
      else if (r.status === 'failed') out.failed = Number(r.c);
    }
    return out;
  }

  getPendingSyncBatch(limit = 50): Array<{ id: string; tableName: string; recordId: string; payloadJson: string }> {
    const rows = this.db
      .prepare("SELECT id, table_name, record_id, payload_json FROM sync_queue WHERE status IN ('pending', 'failed') ORDER BY queued_at ASC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tableName: String(r.table_name),
      recordId: String(r.record_id),
      payloadJson: String(r.payload_json),
    }));
  }

  markSyncItem(id: string, status: 'synced' | 'failed', errorMessage: string | null): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE sync_queue SET status = ?, attempts = attempts + 1, last_error = ?, synced_at = CASE WHEN ? = \'synced\' THEN ? ELSE synced_at END WHERE id = ?',
      )
      .run(status, errorMessage, status, now, id);
  }

  getRecentSyncQueue(limit = 40): SyncQueueItem[] {
    const rows = this.db
      .prepare('SELECT id, table_name, record_id, status, attempts, last_error, queued_at, synced_at FROM sync_queue ORDER BY queued_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      tableName: String(r.table_name),
      recordId: String(r.record_id),
      status: String(r.status) as SyncQueueItem['status'],
      attempts: Number(r.attempts),
      lastError: r.last_error ? String(r.last_error) : null,
      queuedAt: String(r.queued_at),
      syncedAt: r.synced_at ? String(r.synced_at) : null,
    }));
  }

  getTableCounts(): Record<string, number> {
    const tables = [
      'campus_zones',
      'sensor_configurations',
      'sensor_readings',
      'anomaly_events',
      'prediction_records',
      'leakage_investigations',
      'sustainability_metrics',
      'decision_scenarios',
      'model_metadata',
      'sync_queue',
      'smart_alerts',
      'alert_deliveries',
      'alert_recipients',
      'alert_routing_rules',
      'virtual_device_states',
      'automation_simulation_logs',
    ] as const;
    const out: Record<string, number> = {};
    for (const t of tables) {
      const row = this.db.prepare(`SELECT COUNT(*) as c FROM ${t}`).get() as { c: number };
      out[t] = Number(row.c);
    }
    return out;
  }

  getRawRowsForTable(tableName: string, limit = 250): Array<Record<string, unknown>> {
    const allow = new Set([
      'campus_zones',
      'sensor_configurations',
      'sensor_readings',
      'anomaly_events',
      'prediction_records',
      'sustainability_metrics',
      'model_metadata',
    ]);
    if (!allow.has(tableName)) return [];
    const hasTs = tableName === 'sensor_readings' || tableName === 'anomaly_events' || tableName === 'prediction_records';
    const orderSql = hasTs ? 'ORDER BY timestamp DESC' : '';
    return this.db.prepare(`SELECT * FROM ${tableName} ${orderSql} LIMIT ?`).all(limit) as Array<Record<string, unknown>>;
  }

  close(): void {
    this.db.close();
  }
}
