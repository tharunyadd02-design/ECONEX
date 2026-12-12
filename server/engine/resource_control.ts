import crypto from 'node:crypto';
import type {
  ActuatorCommandRecord,
  ActuatorCommandStatus,
  ActuatorCommandValue,
  ActuatorKind,
  BinaryActuatorState,
  CommandInitiator,
  ConfirmedActuatorState,
  ConservationAnalyticsSummary,
  ConservationEventRecord,
  ConservationZonePerformance,
  ControlOperatingMode,
  ElectricityLoadClassification,
  LeakageControlStatus,
  MqttAckMessage,
  MqttBridgeStatus,
  MqttCommandEnvelope,
  MqttStatusMessage,
  ResourceControlAlertCategory,
  ResourceControlAlertRecord,
  ResourceControlAuthStatus,
  ResourceControlSnapshot,
  ResourceControlZoneState,
  ResourceControlZoneTelemetry,
  RestorePolicy,
  ValveActuatorState,
  ZoneId,
} from '../../shared/types.ts';
import type { CampusDatabase } from './database.ts';
import type { CommandTransport } from './mqtt_bridge.ts';

interface ZoneSeedSpec {
  zoneId: ZoneId;
  numericZoneId: 1 | 2 | 3 | 4 | 5;
  zoneCode: string;
  zoneName: string;
  lightDeviceId: string;
  fanDeviceId: string;
  valveDeviceId: string;
  defaultElecMinThresholdKwh: number;
  defaultWaterLeakThresholdLpm: number;
  estimatedLightLoadKwh: number;
  estimatedFanLoadKwh: number;
}

export const RESOURCE_ZONE_SPECS: readonly ZoneSeedSpec[] = [
  {
    zoneId: 'classroom',
    numericZoneId: 1,
    zoneCode: 'Z-01',
    zoneName: 'Classroom',
    lightDeviceId: 'esp32-z1-light',
    fanDeviceId: 'esp32-z1-fan',
    valveDeviceId: 'esp32-z1-valve',
    defaultElecMinThresholdKwh: 0.65,
    defaultWaterLeakThresholdLpm: 1.5,
    estimatedLightLoadKwh: 1.2,
    estimatedFanLoadKwh: 1.4,
  },
  {
    zoneId: 'lab',
    numericZoneId: 2,
    zoneCode: 'Z-02',
    zoneName: 'Computer Laboratory',
    lightDeviceId: 'esp32-z2-light',
    fanDeviceId: 'esp32-z2-fan',
    valveDeviceId: 'esp32-z2-valve',
    // Accounts for persistent local server rack & UPS standby load
    defaultElecMinThresholdKwh: 3.2,
    defaultWaterLeakThresholdLpm: 1.5,
    estimatedLightLoadKwh: 1.5,
    estimatedFanLoadKwh: 1.8,
  },
  {
    zoneId: 'washroom',
    numericZoneId: 3,
    zoneCode: 'Z-03',
    zoneName: 'Washroom',
    lightDeviceId: 'esp32-z3-light',
    fanDeviceId: 'esp32-z3-fan',
    valveDeviceId: 'esp32-z3-valve',
    defaultElecMinThresholdKwh: 0.4,
    defaultWaterLeakThresholdLpm: 1.5,
    estimatedLightLoadKwh: 0.5,
    estimatedFanLoadKwh: 0.4,
  },
  {
    zoneId: 'seminar',
    numericZoneId: 4,
    zoneCode: 'Z-04',
    zoneName: 'Seminar Hall',
    lightDeviceId: 'esp32-z4-light',
    fanDeviceId: 'esp32-z4-fan',
    valveDeviceId: 'esp32-z4-valve',
    defaultElecMinThresholdKwh: 1.1,
    defaultWaterLeakThresholdLpm: 1.8,
    estimatedLightLoadKwh: 3.2,
    estimatedFanLoadKwh: 4.5,
  },
  {
    zoneId: 'canteen',
    numericZoneId: 5,
    zoneCode: 'Z-05',
    zoneName: 'Canteen',
    lightDeviceId: 'esp32-z5-light',
    fanDeviceId: 'esp32-z5-fan',
    valveDeviceId: 'esp32-z5-valve',
    // Accounts for overnight cold-chain refrigeration baseline
    defaultElecMinThresholdKwh: 3.2,
    defaultWaterLeakThresholdLpm: 2.0,
    estimatedLightLoadKwh: 1.6,
    estimatedFanLoadKwh: 2.2,
  },
];

const SPEC_BY_KEY = new Map<ZoneId, ZoneSeedSpec>(RESOURCE_ZONE_SPECS.map((s) => [s.zoneId, s]));
const SPEC_BY_NUM = new Map<number, ZoneSeedSpec>(RESOURCE_ZONE_SPECS.map((s) => [s.numericZoneId, s]));

const STATE_KEY_MASTER = 'iot_rc_master_enabled';
const STATE_KEY_MODE = 'iot_rc_operating_mode';
const STATE_KEY_MODE_BY = 'iot_rc_mode_changed_by';
const STATE_KEY_MODE_AT = 'iot_rc_mode_changed_at';

const ESTIMATED_ELEC_HORIZON_HOURS = 1.0;
const ESTIMATED_WATER_HORIZON_MINUTES = 10.0;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 45_000;

export class ResourceControlError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'ResourceControlError';
    this.statusCode = statusCode;
  }
}

export interface ZoneConfigPatch {
  autoElectricityEnabled?: boolean;
  autoWaterEnabled?: boolean;
  authorizedElecOverride?: boolean;
  authorizedWaterUse?: boolean;
  elecMinThresholdKwh?: number;
  elecGraceSeconds?: number;
  restorePolicy?: RestorePolicy;
  waterLeakThresholdLpm?: number;
  waterGraceSeconds?: number;
  safeLightState?: 'ON' | 'OFF';
  safeFanState?: 'ON' | 'OFF';
  safeValveState?: 'OPEN' | 'CLOSED';
}

export interface ZoneTelemetryEvaluationInput {
  zoneId: ZoneId | 1 | 2 | 3 | 4 | 5;
  occupancy: number | null;
  electricityKwh: number | null;
  waterFlowLpm: number | null;
  sourceLabel?: string | null;
  recordedAt?: string | null;
  sensorError?: boolean;
  sensorErrorMessage?: string | null;
}

export interface DispatchCommandInput {
  zoneId: ZoneId | 1 | 2 | 3 | 4 | 5;
  actuator: ActuatorKind;
  command: ActuatorCommandValue;
  initiatedBy: CommandInitiator;
  actorLabel: string;
  reason: string;
  isAutoShutoff?: boolean;
  isAutoRestore?: boolean;
  nowMs?: number;
}

export interface DispatchCommandOutcome {
  ok: boolean;
  command: ActuatorCommandRecord;
  error: string | null;
}

interface PendingCommandMeta {
  isAutoShutoff: boolean;
  isAutoRestore: boolean;
  beforeRate: number;
}

interface PostActionMeasurementTracker {
  resourceType: 'electricity' | 'water';
  beforeRate: number;
  eventId: string;
  recordedAtMs: number;
}

interface ZoneDbRow {
  zone_id: string;
  numeric_zone_id: number;
  auto_electricity_enabled: number;
  auto_water_enabled: number;
  light_confirmed_state: string;
  fan_confirmed_state: string;
  valve_confirmed_state: string;
  light_pending_command: string | null;
  fan_pending_command: string | null;
  valve_pending_command: string | null;
  light_pending_command_id: string | null;
  fan_pending_command_id: string | null;
  valve_pending_command_id: string | null;
  light_manual_override: number;
  fan_manual_override: number;
  valve_manual_override: number;
  auto_shutoff_light: number;
  auto_shutoff_fan: number;
  authorized_elec_override: number;
  authorized_water_use: number;
  elec_min_threshold_kwh: number;
  elec_grace_seconds: number;
  elec_grace_started_at: string | null;
  restore_policy: string;
  water_leak_threshold_lpm: number;
  water_grace_seconds: number;
  water_grace_started_at: string | null;
  safe_light_state: string;
  safe_fan_state: string;
  safe_valve_state: string;
  latest_occupancy: number | null;
  latest_electricity_kwh: number | null;
  latest_water_flow_lpm: number | null;
  latest_source_label: string | null;
  latest_recorded_at: string | null;
  latest_sensor_error: number;
  latest_sensor_error_msg: string | null;
  est_unoccupied_waste_kwh: number;
  last_initiated_by: string;
  last_action_at: string | null;
  last_valve_op_at: string | null;
  last_valve_op_summary: string | null;
  esp32_online: number;
  last_heartbeat_at: string | null;
  config_synced: number;
  updated_at: string;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function resolveResourceZoneSpec(zoneRef: unknown): ZoneSeedSpec | null {
  if (typeof zoneRef === 'number' && Number.isInteger(zoneRef)) {
    return SPEC_BY_NUM.get(zoneRef) ?? null;
  }
  if (typeof zoneRef === 'string') {
    const trimmed = zoneRef.trim().toLowerCase();
    if (/^[1-5]$/.test(trimmed)) {
      return SPEC_BY_NUM.get(Number(trimmed)) ?? null;
    }
    return SPEC_BY_KEY.get(trimmed as ZoneId) ?? null;
  }
  return null;
}

export function commandToExpectedConfirmedState(
  actuator: ActuatorKind,
  command: ActuatorCommandValue,
): 'ON' | 'OFF' | 'OPEN' | 'CLOSED' {
  if (actuator === 'valve') {
    if (command === 'OPEN') return 'OPEN';
    if (command === 'CLOSE') return 'CLOSED';
    throw new ResourceControlError('Water valve commands must be OPEN or CLOSE.', 400);
  }
  if (command === 'ON') return 'ON';
  if (command === 'OFF') return 'OFF';
  throw new ResourceControlError(`${actuator === 'light' ? 'Light' : 'Fan'} commands must be ON or OFF.`, 400);
}

function isValidConfirmedStateForActuator(
  actuator: ActuatorKind,
  state: string | undefined,
): state is 'ON' | 'OFF' | 'OPEN' | 'CLOSED' {
  if (!state) return false;
  if (actuator === 'valve') return state === 'OPEN' || state === 'CLOSED';
  return state === 'ON' || state === 'OFF';
}

export function classifyElectricityLoad(params: {
  occupancy: number | null;
  electricityKwh: number | null;
  thresholdKwh: number;
  lightState: BinaryActuatorState;
  fanState: BinaryActuatorState;
}): ElectricityLoadClassification {
  const { occupancy, electricityKwh, thresholdKwh, lightState, fanState } = params;
  if (occupancy === null || electricityKwh === null || !Number.isFinite(occupancy) || !Number.isFinite(electricityKwh)) {
    return 'awaiting_telemetry';
  }
  if (occupancy > 0) {
    return 'occupied_load';
  }
  if (electricityKwh <= thresholdKwh) {
    return 'idle_below_threshold';
  }
  if (lightState === 'OFF' && fanState === 'OFF') {
    return 'appliances_off_standby';
  }
  return 'unoccupied_waste_candidate';
}

export function classifyWaterLeakage(params: {
  occupancy: number | null;
  waterFlowLpm: number | null;
  thresholdLpm: number;
  authorizedWaterUse: boolean;
  valveState: ValveActuatorState;
  valvePendingCommand: 'OPEN' | 'CLOSE' | null;
  graceStartedAt: string | null;
  graceSeconds: number;
  nowMs: number;
}): LeakageControlStatus {
  const {
    waterFlowLpm,
    thresholdLpm,
    authorizedWaterUse,
    valveState,
    valvePendingCommand,
    graceStartedAt,
    graceSeconds,
    nowMs,
  } = params;
  if (valveState === 'CLOSED' && (waterFlowLpm === null || waterFlowLpm < thresholdLpm)) {
    return 'isolated_confirmed';
  }
  if (waterFlowLpm === null || !Number.isFinite(waterFlowLpm)) {
    return 'awaiting_telemetry';
  }
  if (authorizedWaterUse) {
    return 'authorized_use';
  }
  if (waterFlowLpm >= thresholdLpm && (params.occupancy === null || params.occupancy === 0)) {
    if (valvePendingCommand === 'CLOSE') return 'possible_leak_valve_pending';
    if (graceStartedAt) {
      const elapsed = nowMs - Date.parse(graceStartedAt);
      if (elapsed >= graceSeconds * 1000) return 'possible_leak_valve_pending';
      return 'grace_monitoring';
    }
    return 'grace_monitoring';
  }
  return 'normal';
}

export class ResourceControlEngine {
  private readonly db: CampusDatabase;
  private readonly transport: CommandTransport;
  private readonly pendingMeta = new Map<string, PendingCommandMeta>();
  private readonly measurementTrackers = new Map<string, PostActionMeasurementTracker>();
  private readonly heartbeatTimeoutMs: number;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    db: CampusDatabase,
    transport: CommandTransport,
    options?: { startBackgroundSweep?: boolean; heartbeatTimeoutMs?: number },
  ) {
    this.db = db;
    this.transport = transport;
    this.heartbeatTimeoutMs = options?.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
    this.initSchema();
    this.seedDefaults();

    this.transport.onAck((ack) => {
      this.handleAck(ack);
    });
    this.transport.onStatus((statusMsg) => {
      this.handleDeviceStatus(statusMsg);
    });
    this.transport.onConnectionChange((status) => {
      this.handleConnectionChange(status);
    });

    if (options?.startBackgroundSweep !== false) {
      this.sweepTimer = setInterval(() => {
        this.sweepTimeouts();
        this.checkDeviceHealth();
      }, 2000);
      if (typeof this.sweepTimer.unref === 'function') {
        this.sweepTimer.unref();
      }
    }
  }

  dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  private initSchema(): void {
    this.db.rawConnection.exec(`
      CREATE TABLE IF NOT EXISTS iot_resource_zones (
        zone_id TEXT PRIMARY KEY,
        numeric_zone_id INTEGER NOT NULL UNIQUE,
        auto_electricity_enabled INTEGER NOT NULL DEFAULT 1,
        auto_water_enabled INTEGER NOT NULL DEFAULT 1,
        light_confirmed_state TEXT NOT NULL DEFAULT 'UNKNOWN',
        fan_confirmed_state TEXT NOT NULL DEFAULT 'UNKNOWN',
        valve_confirmed_state TEXT NOT NULL DEFAULT 'UNKNOWN',
        light_pending_command TEXT,
        fan_pending_command TEXT,
        valve_pending_command TEXT,
        light_pending_command_id TEXT,
        fan_pending_command_id TEXT,
        valve_pending_command_id TEXT,
        light_manual_override INTEGER NOT NULL DEFAULT 0,
        fan_manual_override INTEGER NOT NULL DEFAULT 0,
        valve_manual_override INTEGER NOT NULL DEFAULT 0,
        auto_shutoff_light INTEGER NOT NULL DEFAULT 0,
        auto_shutoff_fan INTEGER NOT NULL DEFAULT 0,
        authorized_elec_override INTEGER NOT NULL DEFAULT 0,
        authorized_water_use INTEGER NOT NULL DEFAULT 0,
        elec_min_threshold_kwh REAL NOT NULL DEFAULT 0.65,
        elec_grace_seconds INTEGER NOT NULL DEFAULT 60,
        elec_grace_started_at TEXT,
        restore_policy TEXT NOT NULL DEFAULT 'previous_auto',
        water_leak_threshold_lpm REAL NOT NULL DEFAULT 1.5,
        water_grace_seconds INTEGER NOT NULL DEFAULT 60,
        water_grace_started_at TEXT,
        safe_light_state TEXT NOT NULL DEFAULT 'OFF',
        safe_fan_state TEXT NOT NULL DEFAULT 'OFF',
        safe_valve_state TEXT NOT NULL DEFAULT 'CLOSED',
        latest_occupancy REAL,
        latest_electricity_kwh REAL,
        latest_water_flow_lpm REAL,
        latest_source_label TEXT,
        latest_recorded_at TEXT,
        latest_sensor_error INTEGER NOT NULL DEFAULT 0,
        latest_sensor_error_msg TEXT,
        est_unoccupied_waste_kwh REAL NOT NULL DEFAULT 0,
        last_initiated_by TEXT NOT NULL DEFAULT 'SYSTEM',
        last_action_at TEXT,
        last_valve_op_at TEXT,
        last_valve_op_summary TEXT,
        esp32_online INTEGER NOT NULL DEFAULT 0,
        last_heartbeat_at TEXT,
        config_synced INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS iot_actuator_commands (
        command_id TEXT PRIMARY KEY,
        numeric_zone_id INTEGER NOT NULL,
        zone_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        actuator TEXT NOT NULL,
        command TEXT NOT NULL,
        previous_confirmed_state TEXT NOT NULL,
        confirmed_state TEXT,
        operating_mode TEXT NOT NULL,
        initiated_by TEXT NOT NULL,
        actor_label TEXT NOT NULL,
        status TEXT NOT NULL,
        topic TEXT,
        reason TEXT NOT NULL,
        error_message TEXT,
        source_type TEXT NOT NULL DEFAULT 'SIMULATED',
        created_at TEXT NOT NULL,
        acknowledged_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_iot_cmd_created ON iot_actuator_commands(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_iot_cmd_status ON iot_actuator_commands(status, created_at ASC);

      CREATE TABLE IF NOT EXISTS iot_conservation_events (
        id TEXT PRIMARY KEY,
        numeric_zone_id INTEGER NOT NULL,
        zone_id TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        event_type TEXT NOT NULL,
        initiated_by TEXT NOT NULL,
        before_rate REAL NOT NULL DEFAULT 0,
        after_rate REAL NOT NULL DEFAULT 0,
        unit TEXT NOT NULL,
        electricity_saved_kwh REAL NOT NULL DEFAULT 0,
        water_saved_litres REAL NOT NULL DEFAULT 0,
        savings_basis TEXT NOT NULL DEFAULT 'ESTIMATED',
        note TEXT NOT NULL,
        source_type TEXT NOT NULL DEFAULT 'SIMULATED',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_iot_events_created ON iot_conservation_events(created_at DESC);

      CREATE TABLE IF NOT EXISTS iot_control_alerts (
        id TEXT PRIMARY KEY,
        dedupe_key TEXT NOT NULL,
        numeric_zone_id INTEGER,
        zone_id TEXT,
        zone_name TEXT NOT NULL,
        category TEXT NOT NULL,
        severity TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        occurrence_count INTEGER NOT NULL DEFAULT 1,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        resolved_at TEXT,
        source_type TEXT NOT NULL DEFAULT 'SIMULATED'
      );

      CREATE INDEX IF NOT EXISTS idx_iot_alerts_status ON iot_control_alerts(status, last_seen_at DESC);
      CREATE INDEX IF NOT EXISTS idx_iot_alerts_dedupe ON iot_control_alerts(dedupe_key, status);
    `);
  }

  private seedDefaults(): void {
    const nowIso = new Date().toISOString();
    const insertState = this.db.rawConnection.prepare('INSERT OR IGNORE INTO app_state (key, value) VALUES (?, ?)');
    insertState.run(STATE_KEY_MASTER, 'false');
    insertState.run(STATE_KEY_MODE, 'MANUAL');
    insertState.run(STATE_KEY_MODE_BY, 'SYSTEM');
    insertState.run(STATE_KEY_MODE_AT, nowIso);

    const insertZone = this.db.rawConnection.prepare(`
      INSERT OR IGNORE INTO iot_resource_zones (
        zone_id, numeric_zone_id, elec_min_threshold_kwh, elec_grace_seconds,
        water_leak_threshold_lpm, water_grace_seconds, updated_at
      ) VALUES (?, ?, ?, 60, ?, 60, ?)
    `);
    for (const spec of RESOURCE_ZONE_SPECS) {
      insertZone.run(
        spec.zoneId,
        spec.numericZoneId,
        spec.defaultElecMinThresholdKwh,
        spec.defaultWaterLeakThresholdLpm,
        nowIso,
      );
    }
  }

  getMasterAutomationEnabled(): boolean {
    return this.db.getState(STATE_KEY_MASTER) === 'true';
  }

  getOperatingMode(): ControlOperatingMode {
    const raw = this.db.getState(STATE_KEY_MODE);
    if (raw === 'AUTOMATIC' || raw === 'SAFE' || raw === 'MANUAL') return raw;
    return 'MANUAL';
  }

  private getZoneRow(zoneId: ZoneId): ZoneDbRow {
    const row = this.db.rawConnection
      .prepare('SELECT * FROM iot_resource_zones WHERE zone_id = ?')
      .get(zoneId) as unknown as ZoneDbRow | undefined;
    if (!row) {
      throw new ResourceControlError(`Unknown campus zone: ${zoneId}`, 404);
    }
    return row;
  }

  private getAllZoneRows(): ZoneDbRow[] {
    return this.db.rawConnection
      .prepare('SELECT * FROM iot_resource_zones ORDER BY numeric_zone_id ASC')
      .all() as unknown as ZoneDbRow[];
  }

  private getZoneSavingsTotals(zoneId: ZoneId): {
    estElec: number;
    measElec: number;
    estWater: number;
    measWater: number;
  } {
    const row = this.db.rawConnection
      .prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN savings_basis = 'ESTIMATED' THEN electricity_saved_kwh ELSE 0 END), 0) AS est_elec,
          COALESCE(SUM(CASE WHEN savings_basis = 'MEASURED' THEN electricity_saved_kwh ELSE 0 END), 0) AS meas_elec,
          COALESCE(SUM(CASE WHEN savings_basis = 'ESTIMATED' THEN water_saved_litres ELSE 0 END), 0) AS est_water,
          COALESCE(SUM(CASE WHEN savings_basis = 'MEASURED' THEN water_saved_litres ELSE 0 END), 0) AS meas_water
        FROM iot_conservation_events
        WHERE zone_id = ?
      `)
      .get(zoneId) as Record<string, number> | undefined;
    return {
      estElec: round3(Number(row?.est_elec ?? 0)),
      measElec: round3(Number(row?.meas_elec ?? 0)),
      estWater: round3(Number(row?.est_water ?? 0)),
      measWater: round3(Number(row?.meas_water ?? 0)),
    };
  }

  private mapZoneRow(row: ZoneDbRow, nowMs: number): ResourceControlZoneState {
    const zoneId = row.zone_id as ZoneId;
    const spec = SPEC_BY_KEY.get(zoneId)!;
    const lightState = (row.light_confirmed_state as BinaryActuatorState) || 'UNKNOWN';
    const fanState = (row.fan_confirmed_state as BinaryActuatorState) || 'UNKNOWN';
    const valveState = (row.valve_confirmed_state as ValveActuatorState) || 'UNKNOWN';

    const elecGraceRemainingSeconds = row.elec_grace_started_at
      ? Math.max(0, Math.ceil((row.elec_grace_seconds * 1000 - (nowMs - Date.parse(row.elec_grace_started_at))) / 1000))
      : null;

    const waterGraceRemainingSeconds = row.water_grace_started_at
      ? Math.max(0, Math.ceil((row.water_grace_seconds * 1000 - (nowMs - Date.parse(row.water_grace_started_at))) / 1000))
      : null;

    const electricityClassification = classifyElectricityLoad({
      occupancy: row.latest_occupancy,
      electricityKwh: row.latest_electricity_kwh,
      thresholdKwh: row.elec_min_threshold_kwh,
      lightState,
      fanState,
    });

    const leakageStatus = classifyWaterLeakage({
      occupancy: row.latest_occupancy,
      waterFlowLpm: row.latest_water_flow_lpm,
      thresholdLpm: row.water_leak_threshold_lpm,
      authorizedWaterUse: row.authorized_water_use === 1,
      valveState,
      valvePendingCommand: (row.valve_pending_command as 'OPEN' | 'CLOSE' | null) ?? null,
      graceStartedAt: row.water_grace_started_at,
      graceSeconds: row.water_grace_seconds,
      nowMs,
    });

    const savings = this.getZoneSavingsTotals(zoneId);
    const currentWaste =
      electricityClassification === 'unoccupied_waste_candidate' && row.latest_electricity_kwh !== null
        ? round3(Math.max(0, row.latest_electricity_kwh - row.elec_min_threshold_kwh))
        : 0;

    return {
      zoneId,
      numericZoneId: spec.numericZoneId,
      zoneCode: spec.zoneCode,
      zoneName: spec.zoneName,
      lightDeviceId: spec.lightDeviceId,
      fanDeviceId: spec.fanDeviceId,
      valveDeviceId: spec.valveDeviceId,
      autoElectricityEnabled: row.auto_electricity_enabled === 1,
      autoWaterEnabled: row.auto_water_enabled === 1,
      lightConfirmedState: lightState,
      fanConfirmedState: fanState,
      valveConfirmedState: valveState,
      lightPendingCommand: (row.light_pending_command as 'ON' | 'OFF' | null) ?? null,
      fanPendingCommand: (row.fan_pending_command as 'ON' | 'OFF' | null) ?? null,
      valvePendingCommand: (row.valve_pending_command as 'OPEN' | 'CLOSE' | null) ?? null,
      lightPendingCommandId: row.light_pending_command_id,
      fanPendingCommandId: row.fan_pending_command_id,
      valvePendingCommandId: row.valve_pending_command_id,
      lightManualOverride: row.light_manual_override === 1,
      fanManualOverride: row.fan_manual_override === 1,
      valveManualOverride: row.valve_manual_override === 1,
      autoShutoffLight: row.auto_shutoff_light === 1,
      autoShutoffFan: row.auto_shutoff_fan === 1,
      authorizedElecOverride: row.authorized_elec_override === 1,
      authorizedWaterUse: row.authorized_water_use === 1,
      elecMinThresholdKwh: row.elec_min_threshold_kwh,
      elecGraceSeconds: row.elec_grace_seconds,
      elecGraceStartedAt: row.elec_grace_started_at,
      elecGraceRemainingSeconds,
      restorePolicy: (row.restore_policy as RestorePolicy) || 'previous_auto',
      waterLeakThresholdLpm: row.water_leak_threshold_lpm,
      waterGraceSeconds: row.water_grace_seconds,
      waterGraceStartedAt: row.water_grace_started_at,
      waterGraceRemainingSeconds,
      safeLightState: row.safe_light_state === 'ON' ? 'ON' : 'OFF',
      safeFanState: row.safe_fan_state === 'ON' ? 'ON' : 'OFF',
      safeValveState: row.safe_valve_state === 'OPEN' ? 'OPEN' : 'CLOSED',
      electricityClassification,
      leakageStatus,
      latestTelemetry: {
        occupancy: row.latest_occupancy,
        electricityKwh: row.latest_electricity_kwh,
        waterFlowLpm: row.latest_water_flow_lpm,
        sourceLabel: row.latest_source_label,
        recordedAt: row.latest_recorded_at,
        sensorError: row.latest_sensor_error === 1,
        sensorErrorMessage: row.latest_sensor_error_msg,
      } satisfies ResourceControlZoneTelemetry,
      estimatedUnoccupiedWasteKwh: round3(Math.max(row.est_unoccupied_waste_kwh, currentWaste)),
      estimatedElectricitySavedKwh: savings.estElec,
      measuredElectricitySavedKwh: savings.measElec,
      estimatedWaterSavedLitres: savings.estWater,
      measuredWaterSavedLitres: savings.measWater,
      lastInitiatedBy: (row.last_initiated_by as CommandInitiator) || 'SYSTEM',
      lastActionAt: row.last_action_at,
      lastValveOpAt: row.last_valve_op_at,
      lastValveOpSummary: row.last_valve_op_summary,
      esp32Online: row.esp32_online === 1,
      lastHeartbeatAt: row.last_heartbeat_at,
      configSyncedToEsp32: row.config_synced === 1,
      updatedAt: row.updated_at,
    };
  }

  private upsertActiveAlert(params: {
    dedupeKey: string;
    numericZoneId: 1 | 2 | 3 | 4 | 5 | null;
    zoneId: ZoneId | null;
    zoneName: string;
    category: ResourceControlAlertCategory;
    severity: 'low' | 'medium' | 'high' | 'critical';
    title: string;
    message: string;
    nowIso: string;
  }): void {
    const existing = this.db.rawConnection
      .prepare('SELECT id, occurrence_count FROM iot_control_alerts WHERE dedupe_key = ? AND status = ? LIMIT 1')
      .get(params.dedupeKey, 'active') as { id: string; occurrence_count: number } | undefined;

    if (existing) {
      this.db.rawConnection
        .prepare(`
          UPDATE iot_control_alerts
          SET message = ?, severity = ?, occurrence_count = ?, last_seen_at = ?
          WHERE id = ?
        `)
        .run(params.message, params.severity, existing.occurrence_count + 1, params.nowIso, existing.id);
      return;
    }

    const id = `rca_${crypto.randomUUID()}`;
    this.db.rawConnection
      .prepare(`
        INSERT INTO iot_control_alerts (
          id, dedupe_key, numeric_zone_id, zone_id, zone_name, category, severity,
          status, title, message, occurrence_count, first_seen_at, last_seen_at, source_type
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, 1, ?, ?, 'SIMULATED')
      `)
      .run(
        id,
        params.dedupeKey,
        params.numericZoneId,
        params.zoneId,
        params.zoneName,
        params.category,
        params.severity,
        params.title,
        params.message,
        params.nowIso,
        params.nowIso,
      );
  }

  private resolveAlertByKey(dedupeKey: string, nowIso: string): void {
    this.db.rawConnection
      .prepare(`
        UPDATE iot_control_alerts
        SET status = 'resolved', resolved_at = ?, last_seen_at = ?
        WHERE dedupe_key = ? AND status = 'active'
      `)
      .run(nowIso, nowIso, dedupeKey);
  }

  resolveAlertById(alertId: string, nowMs = Date.now()): void {
    const nowIso = new Date(nowMs).toISOString();
    this.db.rawConnection
      .prepare(`UPDATE iot_control_alerts SET status = 'resolved', resolved_at = ? WHERE id = ?`)
      .run(nowIso, alertId);
  }

  private insertConservationEvent(params: {
    numericZoneId: 1 | 2 | 3 | 4 | 5;
    zoneId: ZoneId;
    resourceType: 'electricity' | 'water';
    eventType: ConservationEventRecord['eventType'];
    initiatedBy: CommandInitiator;
    beforeRate: number;
    afterRate: number;
    unit: 'kWh' | 'L/min';
    electricitySavedKwh: number;
    waterSavedLitres: number;
    savingsBasis: 'ESTIMATED' | 'MEASURED';
    note: string;
    nowIso: string;
  }): string {
    const id = `ce_${crypto.randomUUID()}`;
    this.db.rawConnection
      .prepare(`
        INSERT INTO iot_conservation_events (
          id, numeric_zone_id, zone_id, resource_type, event_type, initiated_by,
          before_rate, after_rate, unit, electricity_saved_kwh, water_saved_litres,
          savings_basis, note, source_type, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED', ?)
      `)
      .run(
        id,
        params.numericZoneId,
        params.zoneId,
        params.resourceType,
        params.eventType,
        params.initiatedBy,
        round3(params.beforeRate),
        round3(params.afterRate),
        params.unit,
        round3(params.electricitySavedKwh),
        round3(params.waterSavedLitres),
        params.savingsBasis,
        params.note.slice(0, 320),
        params.nowIso,
      );
    return id;
  }

  async setMasterControl(params: {
    masterAutomationEnabled?: boolean;
    operatingMode?: ControlOperatingMode;
    initiatedBy: CommandInitiator;
    actorLabel: string;
    nowMs?: number;
  }): Promise<{ dispatches: DispatchCommandOutcome[] }> {
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (typeof params.masterAutomationEnabled === 'boolean') {
      this.db.setState(STATE_KEY_MASTER, params.masterAutomationEnabled ? 'true' : 'false');
    }

    let enteredSafe = false;
    if (params.operatingMode) {
      if (params.operatingMode !== 'MANUAL' && params.operatingMode !== 'AUTOMATIC' && params.operatingMode !== 'SAFE') {
        throw new ResourceControlError('Operating mode must be MANUAL, AUTOMATIC, or SAFE.', 400);
      }
      const prevMode = this.getOperatingMode();
      this.db.setState(STATE_KEY_MODE, params.operatingMode);
      this.db.setState(STATE_KEY_MODE_BY, params.initiatedBy);
      this.db.setState(STATE_KEY_MODE_AT, nowIso);
      if (params.operatingMode === 'SAFE') {
        this.db.setState(STATE_KEY_MASTER, 'false');
        enteredSafe = prevMode !== 'SAFE' || true;
      }
    }

    // Clear active grace timers if leaving AUTOMATIC or disabling automation
    if (!this.getMasterAutomationEnabled() || this.getOperatingMode() !== 'AUTOMATIC') {
      this.db.rawConnection
        .prepare('UPDATE iot_resource_zones SET elec_grace_started_at = NULL, water_grace_started_at = NULL, config_synced = 0, updated_at = ?')
        .run(nowIso);
    } else {
      this.db.rawConnection
        .prepare('UPDATE iot_resource_zones SET config_synced = 0, updated_at = ?')
        .run(nowIso);
    }

    const dispatches: DispatchCommandOutcome[] = [];
    if (enteredSafe) {
      const rows = this.getAllZoneRows();
      for (const row of rows) {
        const zId = row.zone_id as ZoneId;
        const safeLight: ActuatorCommandValue = row.safe_light_state === 'ON' ? 'ON' : 'OFF';
        const safeFan: ActuatorCommandValue = row.safe_fan_state === 'ON' ? 'ON' : 'OFF';
        const safeValve: ActuatorCommandValue = row.safe_valve_state === 'OPEN' ? 'OPEN' : 'CLOSE';
        for (const [actuator, command] of [
          ['light', safeLight],
          ['fan', safeFan],
          ['valve', safeValve],
        ] as Array<[ActuatorKind, ActuatorCommandValue]>) {
          const outcome = await this.dispatchCommand({
            zoneId: zId,
            actuator,
            command,
            initiatedBy: params.initiatedBy === 'EMERGENCY' ? 'EMERGENCY' : 'SYSTEM',
            actorLabel: params.actorLabel,
            reason: 'SAFE MODE activated — applying configured safe actuator state (awaiting ESP32 confirmation).',
            nowMs,
          });
          dispatches.push(outcome);
        }
      }
    }

    return { dispatches };
  }

  async updateZoneConfig(zoneRef: unknown, patch: ZoneConfigPatch, nowMs = Date.now()): Promise<ResourceControlZoneState> {
    const spec = resolveResourceZoneSpec(zoneRef);
    if (!spec) throw new ResourceControlError('Unknown campus zone.', 404);
    const cur = this.getZoneRow(spec.zoneId);
    const nowIso = new Date(nowMs).toISOString();

    const nextAutoElec = patch.autoElectricityEnabled !== undefined ? (patch.autoElectricityEnabled ? 1 : 0) : cur.auto_electricity_enabled;
    const nextAutoWater = patch.autoWaterEnabled !== undefined ? (patch.autoWaterEnabled ? 1 : 0) : cur.auto_water_enabled;
    const nextAuthElec = patch.authorizedElecOverride !== undefined ? (patch.authorizedElecOverride ? 1 : 0) : cur.authorized_elec_override;
    const nextAuthWater = patch.authorizedWaterUse !== undefined ? (patch.authorizedWaterUse ? 1 : 0) : cur.authorized_water_use;
    const nextElecThresh = patch.elecMinThresholdKwh !== undefined
      ? round3(clamp(patch.elecMinThresholdKwh, 0.05, 100, cur.elec_min_threshold_kwh))
      : cur.elec_min_threshold_kwh;
    const nextElecGrace = patch.elecGraceSeconds !== undefined
      ? Math.floor(clamp(patch.elecGraceSeconds, 5, 3600, cur.elec_grace_seconds))
      : cur.elec_grace_seconds;
    const nextRestore: RestorePolicy =
      patch.restorePolicy === 'none' || patch.restorePolicy === 'lights_only' || patch.restorePolicy === 'previous_auto'
        ? patch.restorePolicy
        : (cur.restore_policy as RestorePolicy);
    const nextWaterThresh = patch.waterLeakThresholdLpm !== undefined
      ? round3(clamp(patch.waterLeakThresholdLpm, 0.1, 200, cur.water_leak_threshold_lpm))
      : cur.water_leak_threshold_lpm;
    const nextWaterGrace = patch.waterGraceSeconds !== undefined
      ? Math.floor(clamp(patch.waterGraceSeconds, 5, 3600, cur.water_grace_seconds))
      : cur.water_grace_seconds;
    const nextSafeLight = patch.safeLightState === 'ON' || patch.safeLightState === 'OFF' ? patch.safeLightState : cur.safe_light_state;
    const nextSafeFan = patch.safeFanState === 'ON' || patch.safeFanState === 'OFF' ? patch.safeFanState : cur.safe_fan_state;
    const nextSafeValve = patch.safeValveState === 'OPEN' || patch.safeValveState === 'CLOSED' ? patch.safeValveState : cur.safe_valve_state;

    const resetElecGrace = nextAutoElec === 0 || nextAuthElec === 1;
    const resetWaterGrace = nextAutoWater === 0 || nextAuthWater === 1;

    if (nextAuthWater === 1) {
      this.resolveAlertByKey(`water_continuous:${spec.zoneId}`, nowIso);
      this.resolveAlertByKey(`water_leak:${spec.zoneId}`, nowIso);
    }

    let configSynced = 0;
    if (this.transport.publishConfig) {
      const pub = await this.transport.publishConfig({
        zone_id: spec.numericZoneId,
        zone_key: spec.zoneId,
        operating_mode: this.getOperatingMode(),
        master_automation_enabled: this.getMasterAutomationEnabled(),
        auto_electricity_enabled: nextAutoElec === 1,
        auto_water_enabled: nextAutoWater === 1,
        elec_min_threshold_kwh: nextElecThresh,
        elec_grace_seconds: nextElecGrace,
        restore_policy: nextRestore,
        water_leak_threshold_lpm: nextWaterThresh,
        water_grace_seconds: nextWaterGrace,
        safe_light_state: nextSafeLight,
        safe_fan_state: nextSafeFan,
        safe_valve_state: nextSafeValve,
        timestamp: nowIso,
      });
      configSynced = pub.ok ? 1 : 0;
    }

    this.db.rawConnection
      .prepare(`
        UPDATE iot_resource_zones
        SET auto_electricity_enabled = ?,
            auto_water_enabled = ?,
            authorized_elec_override = ?,
            authorized_water_use = ?,
            elec_min_threshold_kwh = ?,
            elec_grace_seconds = ?,
            elec_grace_started_at = CASE WHEN ? = 1 THEN NULL ELSE elec_grace_started_at END,
            restore_policy = ?,
            water_leak_threshold_lpm = ?,
            water_grace_seconds = ?,
            water_grace_started_at = CASE WHEN ? = 1 THEN NULL ELSE water_grace_started_at END,
            safe_light_state = ?,
            safe_fan_state = ?,
            safe_valve_state = ?,
            config_synced = ?,
            updated_at = ?
        WHERE zone_id = ?
      `)
      .run(
        nextAutoElec,
        nextAutoWater,
        nextAuthElec,
        nextAuthWater,
        nextElecThresh,
        nextElecGrace,
        resetElecGrace ? 1 : 0,
        nextRestore,
        nextWaterThresh,
        nextWaterGrace,
        resetWaterGrace ? 1 : 0,
        nextSafeLight,
        nextSafeFan,
        nextSafeValve,
        configSynced,
        nowIso,
        spec.zoneId,
      );

    return this.mapZoneRow(this.getZoneRow(spec.zoneId), nowMs);
  }

  releaseOverride(zoneRef: unknown, target: ActuatorKind | 'all', nowMs = Date.now()): ResourceControlZoneState {
    const spec = resolveResourceZoneSpec(zoneRef);
    if (!spec) throw new ResourceControlError('Unknown campus zone.', 404);
    const nowIso = new Date(nowMs).toISOString();

    const clearLight = target === 'all' || target === 'light' ? 1 : 0;
    const clearFan = target === 'all' || target === 'fan' ? 1 : 0;
    const clearValve = target === 'all' || target === 'valve' ? 1 : 0;

    this.db.rawConnection
      .prepare(`
        UPDATE iot_resource_zones
        SET light_manual_override = CASE WHEN ? = 1 THEN 0 ELSE light_manual_override END,
            fan_manual_override = CASE WHEN ? = 1 THEN 0 ELSE fan_manual_override END,
            valve_manual_override = CASE WHEN ? = 1 THEN 0 ELSE valve_manual_override END,
            updated_at = ?
        WHERE zone_id = ?
      `)
      .run(clearLight, clearFan, clearValve, nowIso, spec.zoneId);

    return this.mapZoneRow(this.getZoneRow(spec.zoneId), nowMs);
  }

  private getDeviceId(spec: ZoneSeedSpec, actuator: ActuatorKind): string {
    if (actuator === 'light') return spec.lightDeviceId;
    if (actuator === 'fan') return spec.fanDeviceId;
    return spec.valveDeviceId;
  }

  private getConfirmedStateFromRow(row: ZoneDbRow, actuator: ActuatorKind): ConfirmedActuatorState {
    if (actuator === 'light') return (row.light_confirmed_state as BinaryActuatorState) || 'UNKNOWN';
    if (actuator === 'fan') return (row.fan_confirmed_state as BinaryActuatorState) || 'UNKNOWN';
    return (row.valve_confirmed_state as ValveActuatorState) || 'UNKNOWN';
  }

  private getPendingColumnNames(actuator: ActuatorKind): { cmdCol: string; idCol: string; stateCol: string; overrideCol: string } {
    if (actuator === 'light') {
      return {
        cmdCol: 'light_pending_command',
        idCol: 'light_pending_command_id',
        stateCol: 'light_confirmed_state',
        overrideCol: 'light_manual_override',
      };
    }
    if (actuator === 'fan') {
      return {
        cmdCol: 'fan_pending_command',
        idCol: 'fan_pending_command_id',
        stateCol: 'fan_confirmed_state',
        overrideCol: 'fan_manual_override',
      };
    }
    return {
      cmdCol: 'valve_pending_command',
      idCol: 'valve_pending_command_id',
      stateCol: 'valve_confirmed_state',
      overrideCol: 'valve_manual_override',
    };
  }

  /**
   * Publishes a validated actuator command over MQTT.
   * NEVER flips confirmed actuator state here — confirmed state updates only when ESP32 ACKs.
   */
  async dispatchCommand(input: DispatchCommandInput): Promise<DispatchCommandOutcome> {
    const spec = resolveResourceZoneSpec(input.zoneId);
    if (!spec) throw new ResourceControlError('Unknown campus zone.', 404);
    if (input.actuator !== 'light' && input.actuator !== 'fan' && input.actuator !== 'valve') {
      throw new ResourceControlError('Actuator must be light, fan, or valve.', 400);
    }
    commandToExpectedConfirmedState(input.actuator, input.command);

    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const row = this.getZoneRow(spec.zoneId);
    const previousConfirmed = this.getConfirmedStateFromRow(row, input.actuator);
    const operatingMode = this.getOperatingMode();
    const commandId = crypto.randomUUID();
    const deviceId = this.getDeviceId(spec, input.actuator);

    const envelope: MqttCommandEnvelope = {
      command_id: commandId,
      zone_id: spec.numericZoneId,
      zone_key: spec.zoneId,
      device_id: deviceId,
      actuator: input.actuator,
      command: input.command,
      operating_mode: operatingMode,
      initiated_by: input.initiatedBy,
      timestamp: nowIso,
      source_type: 'SIMULATED',
    };

    const publishResult = await this.transport.publishCommand(envelope);
    const cols = this.getPendingColumnNames(input.actuator);

    if (!publishResult.ok) {
      const errorMsg = publishResult.error ?? 'MQTT dispatch failed. Confirmed actuator state unchanged.';
      this.db.rawConnection
        .prepare(`
          INSERT INTO iot_actuator_commands (
            command_id, numeric_zone_id, zone_id, device_id, actuator, command,
            previous_confirmed_state, confirmed_state, operating_mode, initiated_by,
            actor_label, status, topic, reason, error_message, source_type, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'failed', ?, ?, ?, 'SIMULATED', ?)
        `)
        .run(
          commandId,
          spec.numericZoneId,
          spec.zoneId,
          deviceId,
          input.actuator,
          input.command,
          previousConfirmed,
          operatingMode,
          input.initiatedBy,
          input.actorLabel.slice(0, 64),
          publishResult.topic ?? null,
          input.reason.slice(0, 280),
          errorMsg.slice(0, 280),
          nowIso,
        );

      this.upsertActiveAlert({
        dedupeKey: `cmd_failed:${spec.zoneId}:${input.actuator}`,
        numericZoneId: spec.numericZoneId,
        zoneId: spec.zoneId,
        zoneName: spec.zoneName,
        category: 'command_failed',
        severity: input.actuator === 'valve' ? 'high' : 'medium',
        title: `${spec.zoneName} ${input.actuator} command failed`,
        message: errorMsg,
        nowIso,
      });

      return {
        ok: false,
        command: this.getCommandById(commandId)!,
        error: errorMsg,
      };
    }

    const beforeRate =
      input.actuator === 'valve'
        ? Number(row.latest_water_flow_lpm ?? 0)
        : Number(row.latest_electricity_kwh ?? 0);

    this.pendingMeta.set(commandId, {
      isAutoShutoff: Boolean(input.isAutoShutoff),
      isAutoRestore: Boolean(input.isAutoRestore),
      beforeRate,
    });

    this.db.rawConnection
      .prepare(`
        INSERT INTO iot_actuator_commands (
          command_id, numeric_zone_id, zone_id, device_id, actuator, command,
          previous_confirmed_state, confirmed_state, operating_mode, initiated_by,
          actor_label, status, topic, reason, error_message, source_type, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'pending_ack', ?, ?, NULL, 'SIMULATED', ?)
      `)
      .run(
        commandId,
        spec.numericZoneId,
        spec.zoneId,
        deviceId,
        input.actuator,
        input.command,
        previousConfirmed,
        operatingMode,
        input.initiatedBy,
        input.actorLabel.slice(0, 64),
        publishResult.topic ?? null,
        input.reason.slice(0, 280),
        nowIso,
      );

    // Track ONLY the pending command; confirmed_state stays unchanged until ACK arrives
    this.db.rawConnection
      .prepare(`
        UPDATE iot_resource_zones
        SET ${cols.cmdCol} = ?, ${cols.idCol} = ?, updated_at = ?
        WHERE zone_id = ?
      `)
      .run(input.command, commandId, nowIso, spec.zoneId);

    return {
      ok: true,
      command: this.getCommandById(commandId)!,
      error: null,
    };
  }

  /**
   * Processes an ESP32 acknowledgement message matched strictly by command_id and zone_id.
   */
  handleAck(ack: MqttAckMessage, nowMs = Date.now()): ActuatorCommandRecord | null {
    const existing = this.db.rawConnection
      .prepare('SELECT * FROM iot_actuator_commands WHERE command_id = ?')
      .get(ack.command_id) as Record<string, unknown> | undefined;

    if (!existing) return null;
    if (Number(existing.numeric_zone_id) !== ack.zone_id) return null;

    const currentStatus = String(existing.status) as ActuatorCommandStatus;
    if (currentStatus === 'acknowledged' || currentStatus === 'rejected') {
      return this.getCommandById(ack.command_id);
    }

    const nowIso = new Date(nowMs).toISOString();
    const zoneId = String(existing.zone_id) as ZoneId;
    const spec = SPEC_BY_KEY.get(zoneId);
    if (!spec) return null;

    const actuator = String(existing.actuator) as ActuatorKind;
    const commandVal = String(existing.command) as ActuatorCommandValue;
    const initiatedBy = String(existing.initiated_by) as CommandInitiator;
    const cols = this.getPendingColumnNames(actuator);
    const meta = this.pendingMeta.get(ack.command_id);
    this.pendingMeta.delete(ack.command_id);

    if (ack.status !== 'acknowledged') {
      const errMsg = ack.error_message || `ESP32 ${ack.status} command ${commandVal} for ${actuator}.`;
      this.db.rawConnection
        .prepare(`
          UPDATE iot_actuator_commands
          SET status = ?, error_message = ?, acknowledged_at = ?
          WHERE command_id = ?
        `)
        .run(ack.status, errMsg.slice(0, 280), nowIso, ack.command_id);

      this.db.rawConnection
        .prepare(`
          UPDATE iot_resource_zones
          SET ${cols.cmdCol} = CASE WHEN ${cols.idCol} = ? THEN NULL ELSE ${cols.cmdCol} END,
              ${cols.idCol} = CASE WHEN ${cols.idCol} = ? THEN NULL ELSE ${cols.idCol} END,
              esp32_online = 1,
              last_heartbeat_at = ?,
              updated_at = ?
          WHERE zone_id = ?
        `)
        .run(ack.command_id, ack.command_id, nowIso, nowIso, zoneId);

      this.upsertActiveAlert({
        dedupeKey: `cmd_failed:${zoneId}:${actuator}`,
        numericZoneId: spec.numericZoneId,
        zoneId,
        zoneName: spec.zoneName,
        category: 'command_failed',
        severity: actuator === 'valve' ? 'high' : 'medium',
        title: `${spec.zoneName} ${actuator} command ${ack.status}`,
        message: errMsg,
        nowIso,
      });

      return this.getCommandById(ack.command_id);
    }

    const expectedState = commandToExpectedConfirmedState(actuator, commandVal);
    const confirmedState = isValidConfirmedStateForActuator(actuator, ack.confirmed_state)
      ? ack.confirmed_state
      : expectedState;

    const prevRow = this.getZoneRow(zoneId);

    this.db.rawConnection
      .prepare(`
        UPDATE iot_actuator_commands
        SET status = 'acknowledged', confirmed_state = ?, error_message = NULL, acknowledged_at = ?
        WHERE command_id = ?
      `)
      .run(confirmedState, nowIso, ack.command_id);

    const setManualOverride = initiatedBy === 'MANUAL' ? 1 : null;
    const nextAutoShutoffLight =
      actuator === 'light'
        ? initiatedBy === 'MANUAL' || meta?.isAutoRestore || confirmedState === 'ON'
          ? 0
          : meta?.isAutoShutoff
            ? 1
            : prevRow.auto_shutoff_light
        : prevRow.auto_shutoff_light;

    const nextAutoShutoffFan =
      actuator === 'fan'
        ? initiatedBy === 'MANUAL' || meta?.isAutoRestore || confirmedState === 'ON'
          ? 0
          : meta?.isAutoShutoff
            ? 1
            : prevRow.auto_shutoff_fan
        : prevRow.auto_shutoff_fan;

    const valveOpSummary =
      actuator === 'valve'
        ? `${confirmedState} (${initiatedBy}) — confirmed by ESP32`
        : prevRow.last_valve_op_summary;
    const valveOpAt = actuator === 'valve' ? nowIso : prevRow.last_valve_op_at;

    this.db.rawConnection
      .prepare(`
        UPDATE iot_resource_zones
        SET ${cols.stateCol} = ?,
            ${cols.cmdCol} = CASE WHEN ${cols.idCol} = ? THEN NULL ELSE ${cols.cmdCol} END,
            ${cols.idCol} = CASE WHEN ${cols.idCol} = ? THEN NULL ELSE ${cols.idCol} END,
            ${cols.overrideCol} = COALESCE(?, ${cols.overrideCol}),
            auto_shutoff_light = ?,
            auto_shutoff_fan = ?,
            last_initiated_by = ?,
            last_action_at = ?,
            last_valve_op_at = ?,
            last_valve_op_summary = ?,
            esp32_online = 1,
            last_heartbeat_at = ?,
            updated_at = ?
        WHERE zone_id = ?
      `)
      .run(
        confirmedState,
        ack.command_id,
        ack.command_id,
        setManualOverride,
        nextAutoShutoffLight,
        nextAutoShutoffFan,
        initiatedBy,
        nowIso,
        valveOpAt,
        valveOpSummary,
        nowIso,
        nowIso,
        zoneId,
      );

    this.resolveAlertByKey(`cmd_failed:${zoneId}:${actuator}`, nowIso);
    this.resolveAlertByKey('esp32_offline:campus', nowIso);

    // Record conservation / control event
    if (actuator !== 'valve' && meta?.isAutoShutoff && confirmedState === 'OFF') {
      const beforeRate = meta.beforeRate;
      const rated = actuator === 'light' ? spec.estimatedLightLoadKwh : spec.estimatedFanLoadKwh;
      const excessAboveBase = Math.max(0, beforeRate - prevRow.elec_min_threshold_kwh);
      const estSavedKwh = round3((excessAboveBase > 0 ? Math.min(rated, excessAboveBase) : rated) * ESTIMATED_ELEC_HORIZON_HOURS);
      const afterEst = round3(Math.max(0, beforeRate - estSavedKwh));
      const eventId = this.insertConservationEvent({
        numericZoneId: spec.numericZoneId,
        zoneId,
        resourceType: 'electricity',
        eventType: 'auto_shutdown',
        initiatedBy,
        beforeRate,
        afterRate: afterEst,
        unit: 'kWh',
        electricitySavedKwh: estSavedKwh,
        waterSavedLitres: 0,
        savingsBasis: 'ESTIMATED',
        note: `Automatic ${actuator} shutdown confirmed by ESP32 after ${prevRow.elec_grace_seconds}s empty-room grace period (estimated ${ESTIMATED_ELEC_HORIZON_HOURS}h saving).`,
        nowIso,
      });
      this.measurementTrackers.set(`${zoneId}:electricity`, {
        resourceType: 'electricity',
        beforeRate,
        eventId,
        recordedAtMs: nowMs,
      });
    } else if (actuator !== 'valve' && meta?.isAutoRestore && confirmedState === 'ON') {
      this.insertConservationEvent({
        numericZoneId: spec.numericZoneId,
        zoneId,
        resourceType: 'electricity',
        eventType: 'occupancy_restore',
        initiatedBy,
        beforeRate: Number(prevRow.latest_electricity_kwh ?? 0),
        afterRate: Number(prevRow.latest_electricity_kwh ?? 0),
        unit: 'kWh',
        electricitySavedKwh: 0,
        waterSavedLitres: 0,
        savingsBasis: 'ESTIMATED',
        note: `Occupancy returned — ESP32 confirmed ${actuator} restored under policy "${prevRow.restore_policy}".`,
        nowIso,
      });
    } else if (actuator === 'valve' && initiatedBy === 'AUTOMATIC' && confirmedState === 'CLOSED') {
      const beforeFlow = meta?.beforeRate ?? Number(prevRow.latest_water_flow_lpm ?? 0);
      const estLitres = round3(Math.max(0, beforeFlow) * ESTIMATED_WATER_HORIZON_MINUTES);
      const eventId = this.insertConservationEvent({
        numericZoneId: spec.numericZoneId,
        zoneId,
        resourceType: 'water',
        eventType: 'leak_valve_close',
        initiatedBy,
        beforeRate: beforeFlow,
        afterRate: 0,
        unit: 'L/min',
        electricitySavedKwh: 0,
        waterSavedLitres: estLitres,
        savingsBasis: 'ESTIMATED',
        note: `Possible leakage confirmed after ${prevRow.water_grace_seconds}s continuous unauthorized flow (${beforeFlow.toFixed(2)} L/min). ESP32 confirmed valve CLOSED (estimated ${ESTIMATED_WATER_HORIZON_MINUTES} min saved).`,
        nowIso,
      });
      this.measurementTrackers.set(`${zoneId}:water`, {
        resourceType: 'water',
        beforeRate: beforeFlow,
        eventId,
        recordedAtMs: nowMs,
      });
    } else if (initiatedBy === 'MANUAL') {
      this.insertConservationEvent({
        numericZoneId: spec.numericZoneId,
        zoneId,
        resourceType: actuator === 'valve' ? 'water' : 'electricity',
        eventType: 'manual_override',
        initiatedBy: 'MANUAL',
        beforeRate: Number(actuator === 'valve' ? (prevRow.latest_water_flow_lpm ?? 0) : (prevRow.latest_electricity_kwh ?? 0)),
        afterRate: Number(actuator === 'valve' ? (prevRow.latest_water_flow_lpm ?? 0) : (prevRow.latest_electricity_kwh ?? 0)),
        unit: actuator === 'valve' ? 'L/min' : 'kWh',
        electricitySavedKwh: 0,
        waterSavedLitres: 0,
        savingsBasis: 'ESTIMATED',
        note: `Manual override locked: ESP32 confirmed ${actuator} = ${confirmedState}. Automatic switching paused for this actuator until released.`,
        nowIso,
      });
    } else if (this.getOperatingMode() === 'SAFE') {
      this.insertConservationEvent({
        numericZoneId: spec.numericZoneId,
        zoneId,
        resourceType: actuator === 'valve' ? 'water' : 'electricity',
        eventType: 'safe_mode',
        initiatedBy,
        beforeRate: 0,
        afterRate: 0,
        unit: actuator === 'valve' ? 'L/min' : 'kWh',
        electricitySavedKwh: 0,
        waterSavedLitres: 0,
        savingsBasis: 'ESTIMATED',
        note: `SAFE MODE: ESP32 confirmed ${actuator} = ${confirmedState}.`,
        nowIso,
      });
    }

    return this.getCommandById(ack.command_id);
  }

  /**
   * Handles incoming ESP32 state, heartbeat, LWT offline, or reboot recovery frames.
   */
  handleDeviceStatus(msg: MqttStatusMessage, nowMs = Date.now()): void {
    const nowIso = new Date(nowMs).toISOString();

    if (msg.online === false) {
      if (msg.zone_id) {
        const spec = SPEC_BY_NUM.get(msg.zone_id);
        if (spec) {
          this.db.rawConnection
            .prepare('UPDATE iot_resource_zones SET esp32_online = 0, updated_at = ? WHERE zone_id = ?')
            .run(nowIso, spec.zoneId);
        }
      } else {
        this.db.rawConnection
          .prepare('UPDATE iot_resource_zones SET esp32_online = 0, updated_at = ?')
          .run(nowIso);
      }
      this.upsertActiveAlert({
        dedupeKey: 'esp32_offline:campus',
        numericZoneId: msg.zone_id ?? null,
        zoneId: msg.zone_id ? (SPEC_BY_NUM.get(msg.zone_id)?.zoneId ?? null) : null,
        zoneName: msg.zone_id ? (SPEC_BY_NUM.get(msg.zone_id)?.zoneName ?? 'Campus ESP32') : 'Campus ESP32',
        category: 'esp32_offline',
        severity: 'high',
        title: 'Wokwi ESP32 reported offline',
        message: 'Received offline status from MQTT broker. Actuator commands cannot be confirmed until ESP32 reconnects.',
        nowIso,
      });
      return;
    }

    const targets = msg.zone_id ? [SPEC_BY_NUM.get(msg.zone_id)].filter((s): s is ZoneSeedSpec => Boolean(s)) : [...RESOURCE_ZONE_SPECS];
    for (const spec of targets) {
      const cur = this.getZoneRow(spec.zoneId);
      const nextLight = msg.light ?? cur.light_confirmed_state;
      const nextFan = msg.fan ?? cur.fan_confirmed_state;
      const nextValve = msg.valve ?? cur.valve_confirmed_state;

      this.db.rawConnection
        .prepare(`
          UPDATE iot_resource_zones
          SET light_confirmed_state = ?,
              fan_confirmed_state = ?,
              valve_confirmed_state = ?,
              light_pending_command = CASE WHEN ? IS NOT NULL AND ? = 1 THEN NULL ELSE light_pending_command END,
              fan_pending_command = CASE WHEN ? IS NOT NULL AND ? = 1 THEN NULL ELSE fan_pending_command END,
              valve_pending_command = CASE WHEN ? IS NOT NULL AND ? = 1 THEN NULL ELSE valve_pending_command END,
              esp32_online = 1,
              last_heartbeat_at = ?,
              config_synced = CASE WHEN ? = 1 THEN 0 ELSE config_synced END,
              latest_sensor_error = COALESCE(?, latest_sensor_error),
              latest_sensor_error_msg = COALESCE(?, latest_sensor_error_msg),
              updated_at = ?
          WHERE zone_id = ?
        `)
        .run(
          nextLight,
          nextFan,
          nextValve,
          msg.light ?? null,
          msg.boot ? 1 : 0,
          msg.fan ?? null,
          msg.boot ? 1 : 0,
          msg.valve ?? null,
          msg.boot ? 1 : 0,
          nowIso,
          msg.boot ? 1 : 0,
          msg.sensor_error === undefined ? null : msg.sensor_error ? 1 : 0,
          msg.sensor_error_message ?? null,
          nowIso,
          spec.zoneId,
        );

      if (msg.sensor_error) {
        this.upsertActiveAlert({
          dedupeKey: `sensor_failure:${spec.zoneId}`,
          numericZoneId: spec.numericZoneId,
          zoneId: spec.zoneId,
          zoneName: spec.zoneName,
          category: 'sensor_failure',
          severity: 'high',
          title: `${spec.zoneName} sensor communication error`,
          message: msg.sensor_error_message || 'ESP32 reported a sensor read failure. Automatic switching paused for safety.',
          nowIso,
        });
      } else if (msg.sensor_error === false) {
        this.resolveAlertByKey(`sensor_failure:${spec.zoneId}`, nowIso);
      }

      if (msg.boot) {
        this.insertConservationEvent({
          numericZoneId: spec.numericZoneId,
          zoneId: spec.zoneId,
          resourceType: 'electricity',
          eventType: 'esp32_restart_recovery',
          initiatedBy: 'SYSTEM',
          beforeRate: 0,
          afterRate: 0,
          unit: 'kWh',
          electricitySavedKwh: 0,
          waterSavedLitres: 0,
          savingsBasis: 'ESTIMATED',
          note: `ESP32 restart detected. Confirmed boot states: light=${nextLight}, fan=${nextFan}, valve=${nextValve}. Persisted mode "${this.getOperatingMode()}" retained.`,
          nowIso,
        });
        if (this.transport.publishConfig) {
          void this.transport
            .publishConfig({
              zone_id: spec.numericZoneId,
              zone_key: spec.zoneId,
              operating_mode: this.getOperatingMode(),
              master_automation_enabled: this.getMasterAutomationEnabled(),
              auto_electricity_enabled: cur.auto_electricity_enabled === 1,
              auto_water_enabled: cur.auto_water_enabled === 1,
              elec_min_threshold_kwh: cur.elec_min_threshold_kwh,
              elec_grace_seconds: cur.elec_grace_seconds,
              restore_policy: cur.restore_policy,
              water_leak_threshold_lpm: cur.water_leak_threshold_lpm,
              water_grace_seconds: cur.water_grace_seconds,
              safe_light_state: cur.safe_light_state,
              safe_fan_state: cur.safe_fan_state,
              safe_valve_state: cur.safe_valve_state,
              timestamp: nowIso,
            })
            .then((res) => {
              if (res.ok) {
                this.db.rawConnection
                  .prepare('UPDATE iot_resource_zones SET config_synced = 1 WHERE zone_id = ?')
                  .run(spec.zoneId);
              }
            });
        }
      }
    }

    this.resolveAlertByKey('esp32_offline:campus', nowIso);
  }

  private handleConnectionChange(status: MqttBridgeStatus): void {
    const nowIso = new Date().toISOString();
    if (status.state === 'disconnected' || status.state === 'error') {
      this.db.rawConnection.prepare('UPDATE iot_resource_zones SET esp32_online = 0').run();
      this.upsertActiveAlert({
        dedupeKey: 'mqtt_bridge:disconnected',
        numericZoneId: null,
        zoneId: null,
        zoneName: 'MQTT Broker',
        category: 'esp32_offline',
        severity: 'high',
        title: `MQTT broker ${status.state}`,
        message: status.lastError || 'Lost connection to MQTT broker. No actuator command will be reported as successful until reconnected and acknowledged.',
        nowIso,
      });
    } else if (status.state === 'connected') {
      this.resolveAlertByKey('mqtt_bridge:disconnected', nowIso);
    }
  }

  sweepTimeouts(nowMs = Date.now()): ActuatorCommandRecord[] {
    const timeoutMs = this.transport.getStatus().ackTimeoutMs;
    const cutoffIso = new Date(nowMs - timeoutMs).toISOString();
    const nowIso = new Date(nowMs).toISOString();

    const stale = this.db.rawConnection
      .prepare('SELECT command_id, zone_id, numeric_zone_id, actuator FROM iot_actuator_commands WHERE status = ? AND created_at <= ?')
      .all('pending_ack', cutoffIso) as Array<{ command_id: string; zone_id: string; numeric_zone_id: number; actuator: ActuatorKind }>;

    const timedOut: ActuatorCommandRecord[] = [];
    for (const item of stale) {
      const msg = `No ESP32 acknowledgement received within ${Math.round(timeoutMs / 1000)}s. Confirmed actuator state was not changed.`;
      this.pendingMeta.delete(item.command_id);
      this.db.rawConnection
        .prepare('UPDATE iot_actuator_commands SET status = ?, error_message = ?, acknowledged_at = ? WHERE command_id = ?')
        .run('timeout', msg, nowIso, item.command_id);

      const cols = this.getPendingColumnNames(item.actuator);
      this.db.rawConnection
        .prepare(`
          UPDATE iot_resource_zones
          SET ${cols.cmdCol} = CASE WHEN ${cols.idCol} = ? THEN NULL ELSE ${cols.cmdCol} END,
              ${cols.idCol} = CASE WHEN ${cols.idCol} = ? THEN NULL ELSE ${cols.idCol} END,
              updated_at = ?
          WHERE zone_id = ?
        `)
        .run(item.command_id, item.command_id, nowIso, item.zone_id);

      const spec = SPEC_BY_NUM.get(item.numeric_zone_id);
      this.upsertActiveAlert({
        dedupeKey: `cmd_failed:${item.zone_id}:${item.actuator}`,
        numericZoneId: (spec?.numericZoneId ?? 1) as 1 | 2 | 3 | 4 | 5,
        zoneId: item.zone_id as ZoneId,
        zoneName: spec?.zoneName ?? item.zone_id,
        category: 'command_failed',
        severity: item.actuator === 'valve' ? 'high' : 'medium',
        title: `${spec?.zoneName ?? item.zone_id} ${item.actuator} ACK timed out`,
        message: msg,
        nowIso,
      });

      const updated = this.getCommandById(item.command_id);
      if (updated) timedOut.push(updated);
    }

    return timedOut;
  }

  checkDeviceHealth(nowMs = Date.now()): void {
    const nowIso = new Date(nowMs).toISOString();
    const rows = this.getAllZoneRows();
    for (const row of rows) {
      if (row.esp32_online === 1 && row.last_heartbeat_at) {
        const age = nowMs - Date.parse(row.last_heartbeat_at);
        if (age > this.heartbeatTimeoutMs) {
          this.db.rawConnection
            .prepare('UPDATE iot_resource_zones SET esp32_online = 0, updated_at = ? WHERE zone_id = ?')
            .run(nowIso, row.zone_id);
          const spec = SPEC_BY_KEY.get(row.zone_id as ZoneId)!;
          this.upsertActiveAlert({
            dedupeKey: 'esp32_offline:campus',
            numericZoneId: spec.numericZoneId,
            zoneId: spec.zoneId,
            zoneName: spec.zoneName,
            category: 'esp32_offline',
            severity: 'high',
            title: 'Wokwi ESP32 heartbeat timeout',
            message: `No heartbeat or ACK heard from ESP32 for over ${Math.round(this.heartbeatTimeoutMs / 1000)}s.`,
            nowIso,
          });
        }
      }
    }
  }

  /**
   * Evaluates Phases 3 & 4 electricity and water conservation automation rules for one or more zones.
   * Respects grace periods, manual overrides, authorized overrides, appliances-OFF distinction, and ACK safety.
   */
  async evaluateTelemetry(
    inputs: ZoneTelemetryEvaluationInput[],
    nowMs = Date.now(),
  ): Promise<{ dispatches: DispatchCommandOutcome[] }> {
    this.sweepTimeouts(nowMs);
    const nowIso = new Date(nowMs).toISOString();
    const masterEnabled = this.getMasterAutomationEnabled();
    const mode = this.getOperatingMode();
    const automationActive = masterEnabled && mode === 'AUTOMATIC';
    const dispatches: DispatchCommandOutcome[] = [];

    for (const raw of inputs) {
      const spec = resolveResourceZoneSpec(raw.zoneId);
      if (!spec) continue;
      const cur = this.getZoneRow(spec.zoneId);

      const sensorFault =
        Boolean(raw.sensorError) ||
        (raw.electricityKwh !== null && !Number.isFinite(raw.electricityKwh)) ||
        (raw.waterFlowLpm !== null && !Number.isFinite(raw.waterFlowLpm)) ||
        (raw.occupancy !== null && !Number.isFinite(raw.occupancy));

      if (sensorFault) {
        this.db.rawConnection
          .prepare(`
            UPDATE iot_resource_zones
            SET latest_sensor_error = 1, latest_sensor_error_msg = ?, updated_at = ?
            WHERE zone_id = ?
          `)
          .run(raw.sensorErrorMessage ?? 'Invalid or missing sensor value detected.', nowIso, spec.zoneId);
        this.upsertActiveAlert({
          dedupeKey: `sensor_failure:${spec.zoneId}`,
          numericZoneId: spec.numericZoneId,
          zoneId: spec.zoneId,
          zoneName: spec.zoneName,
          category: 'sensor_failure',
          severity: 'high',
          title: `${spec.zoneName} sensor communication failure`,
          message: raw.sensorErrorMessage || 'Received invalid sensor readings; automatic actuator switching paused for this zone.',
          nowIso,
        });
        continue;
      }

      this.resolveAlertByKey(`sensor_failure:${spec.zoneId}`, nowIso);

      const occupancy = raw.occupancy !== null ? Math.max(0, Math.round(raw.occupancy)) : null;
      const elecKwh = raw.electricityKwh !== null ? round3(Math.max(0, raw.electricityKwh)) : null;
      const waterLpm = raw.waterFlowLpm !== null ? round3(Math.max(0, raw.waterFlowLpm)) : null;

      // Check if post-action measured telemetry confirms savings for a prior automatic shutdown/valve closure
      if (elecKwh !== null) {
        const tracker = this.measurementTrackers.get(`${spec.zoneId}:electricity`);
        if (tracker && nowMs > tracker.recordedAtMs && elecKwh < tracker.beforeRate) {
          const drop = round3(tracker.beforeRate - elecKwh);
          this.insertConservationEvent({
            numericZoneId: spec.numericZoneId,
            zoneId: spec.zoneId,
            resourceType: 'electricity',
            eventType: 'auto_shutdown',
            initiatedBy: 'SYSTEM',
            beforeRate: tracker.beforeRate,
            afterRate: elecKwh,
            unit: 'kWh',
            electricitySavedKwh: round3(drop * ESTIMATED_ELEC_HORIZON_HOURS),
            waterSavedLitres: 0,
            savingsBasis: 'MEASURED',
            note: `Post-shutdown reading dropped from ${tracker.beforeRate.toFixed(2)} to ${elecKwh.toFixed(2)} kWh (measured rate delta).`,
            nowIso,
          });
          this.measurementTrackers.delete(`${spec.zoneId}:electricity`);
        }
      }
      if (waterLpm !== null) {
        const tracker = this.measurementTrackers.get(`${spec.zoneId}:water`);
        if (tracker && nowMs > tracker.recordedAtMs && waterLpm < tracker.beforeRate) {
          const drop = round3(tracker.beforeRate - waterLpm);
          this.insertConservationEvent({
            numericZoneId: spec.numericZoneId,
            zoneId: spec.zoneId,
            resourceType: 'water',
            eventType: 'leak_valve_close',
            initiatedBy: 'SYSTEM',
            beforeRate: tracker.beforeRate,
            afterRate: waterLpm,
            unit: 'L/min',
            electricitySavedKwh: 0,
            waterSavedLitres: round3(drop * ESTIMATED_WATER_HORIZON_MINUTES),
            savingsBasis: 'MEASURED',
            note: `Post-isolation flow dropped from ${tracker.beforeRate.toFixed(2)} to ${waterLpm.toFixed(2)} L/min (measured flow drop).`,
            nowIso,
          });
          this.measurementTrackers.delete(`${spec.zoneId}:water`);
        }
      }

      const lightState = (cur.light_confirmed_state as BinaryActuatorState) || 'UNKNOWN';
      const fanState = (cur.fan_confirmed_state as BinaryActuatorState) || 'UNKNOWN';
      const valveState = (cur.valve_confirmed_state as ValveActuatorState) || 'UNKNOWN';

      const elecClass = classifyElectricityLoad({
        occupancy,
        electricityKwh: elecKwh,
        thresholdKwh: cur.elec_min_threshold_kwh,
        lightState,
        fanState,
      });

      let nextElecGrace = cur.elec_grace_started_at;
      let nextWasteKwh = cur.est_unoccupied_waste_kwh;

      if (elecClass === 'unoccupied_waste_candidate' && cur.authorized_elec_override === 0) {
        const excess = round3(Math.max(0, (elecKwh ?? 0) - cur.elec_min_threshold_kwh));
        nextWasteKwh = excess;

        this.upsertActiveAlert({
          dedupeKey: `elec_unoccupied:${spec.zoneId}`,
          numericZoneId: spec.numericZoneId,
          zoneId: spec.zoneId,
          zoneName: spec.zoneName,
          category: lightState === 'ON' || fanState === 'ON' ? 'elec_appliances_on_empty' : 'elec_unoccupied_waste',
          severity: 'medium',
          title: `${spec.zoneName} drawing power while unoccupied`,
          message: `Occupancy is 0 while electricity is ${(elecKwh ?? 0).toFixed(2)} kWh (threshold ${cur.elec_min_threshold_kwh.toFixed(2)} kWh; light=${lightState}, fan=${fanState}).`,
          nowIso,
        });

        const canShutLight = cur.light_manual_override === 0 && lightState !== 'OFF' && !cur.light_pending_command_id;
        const canShutFan = cur.fan_manual_override === 0 && fanState !== 'OFF' && !cur.fan_pending_command_id;

        if (automationActive && cur.auto_electricity_enabled === 1 && (canShutLight || canShutFan)) {
          if (!nextElecGrace) {
            nextElecGrace = nowIso;
          } else {
            const elapsedMs = nowMs - Date.parse(nextElecGrace);
            if (elapsedMs >= cur.elec_grace_seconds * 1000) {
              // Persist telemetry first so dispatchCommand captures beforeRate accurately
              this.persistTelemetrySnapshot(spec.zoneId, occupancy, elecKwh, waterLpm, raw.sourceLabel, raw.recordedAt, nextElecGrace, cur.water_grace_started_at, nextWasteKwh, nowIso);

              if (canShutLight) {
                dispatches.push(
                  await this.dispatchCommand({
                    zoneId: spec.zoneId,
                    actuator: 'light',
                    command: 'OFF',
                    initiatedBy: 'AUTOMATIC',
                    actorLabel: 'ECONEX Automation Engine',
                    reason: `Unoccupied (${occupancy}) with ${(elecKwh ?? 0).toFixed(2)} kWh draw persisted past ${cur.elec_grace_seconds}s grace period.`,
                    isAutoShutoff: true,
                    nowMs,
                  }),
                );
              }
              if (canShutFan) {
                dispatches.push(
                  await this.dispatchCommand({
                    zoneId: spec.zoneId,
                    actuator: 'fan',
                    command: 'OFF',
                    initiatedBy: 'AUTOMATIC',
                    actorLabel: 'ECONEX Automation Engine',
                    reason: `Unoccupied (${occupancy}) with ${(elecKwh ?? 0).toFixed(2)} kWh draw persisted past ${cur.elec_grace_seconds}s grace period.`,
                    isAutoShutoff: true,
                    nowMs,
                  }),
                );
              }
            }
          }
        } else {
          nextElecGrace = null;
        }
      } else if (elecClass === 'appliances_off_standby') {
        // Both lights & fans are confirmed OFF — do NOT dispatch redundant OFF commands or assume lighting waste
        nextElecGrace = null;
        this.resolveAlertByKey(`elec_unoccupied:${spec.zoneId}`, nowIso);
        this.upsertActiveAlert({
          dedupeKey: `elec_standby:${spec.zoneId}`,
          numericZoneId: spec.numericZoneId,
          zoneId: spec.zoneId,
          zoneName: spec.zoneName,
          category: 'elec_unoccupied_waste',
          severity: 'low',
          title: `${spec.zoneName} standby load with appliances OFF`,
          message: `Electricity is ${(elecKwh ?? 0).toFixed(2)} kWh while lights and fans are already confirmed OFF. Inspect non-lighting / standby equipment.`,
          nowIso,
        });
      } else {
        nextElecGrace = null;
        nextWasteKwh = 0;
        this.resolveAlertByKey(`elec_unoccupied:${spec.zoneId}`, nowIso);
        this.resolveAlertByKey(`elec_standby:${spec.zoneId}`, nowIso);

        // Occupancy returned — restore ONLY appliances turned off by automation and never override manual OFF
        if (occupancy !== null && occupancy > 0 && automationActive && cur.auto_electricity_enabled === 1) {
          const policy = (cur.restore_policy as RestorePolicy) || 'previous_auto';
          if (policy !== 'none') {
            this.persistTelemetrySnapshot(spec.zoneId, occupancy, elecKwh, waterLpm, raw.sourceLabel, raw.recordedAt, null, cur.water_grace_started_at, 0, nowIso);
            if (cur.auto_shutoff_light === 1 && cur.light_manual_override === 0 && lightState === 'OFF' && !cur.light_pending_command_id) {
              dispatches.push(
                await this.dispatchCommand({
                  zoneId: spec.zoneId,
                  actuator: 'light',
                  command: 'ON',
                  initiatedBy: 'AUTOMATIC',
                  actorLabel: 'ECONEX Automation Engine',
                  reason: `Occupancy returned (${occupancy}) — restoring lighting under "${policy}" policy.`,
                  isAutoRestore: true,
                  nowMs,
                }),
              );
            }
            if (
              policy === 'previous_auto' &&
              cur.auto_shutoff_fan === 1 &&
              cur.fan_manual_override === 0 &&
              fanState === 'OFF' &&
              !cur.fan_pending_command_id
            ) {
              dispatches.push(
                await this.dispatchCommand({
                  zoneId: spec.zoneId,
                  actuator: 'fan',
                  command: 'ON',
                  initiatedBy: 'AUTOMATIC',
                  actorLabel: 'ECONEX Automation Engine',
                  reason: `Occupancy returned (${occupancy}) — restoring fan under "previous_auto" policy.`,
                  isAutoRestore: true,
                  nowMs,
                }),
              );
            }
          }
        }
      }

      // Phase 4: Water conservation & continuous unauthorized water flow check
      let nextWaterGrace = cur.water_grace_started_at;
      const unauthorizedFlow =
        waterLpm !== null &&
        waterLpm >= cur.water_leak_threshold_lpm &&
        cur.authorized_water_use === 0 &&
        (occupancy === null || occupancy === 0);

      if (unauthorizedFlow && valveState !== 'CLOSED') {
        if (!nextWaterGrace) {
          nextWaterGrace = nowIso;
          this.upsertActiveAlert({
            dedupeKey: `water_continuous:${spec.zoneId}`,
            numericZoneId: spec.numericZoneId,
            zoneId: spec.zoneId,
            zoneName: spec.zoneName,
            category: 'water_continuous_unauthorized',
            severity: 'medium',
            title: `${spec.zoneName} continuous unauthorized water flow`,
            message: `Flow of ${waterLpm.toFixed(2)} L/min detected with no occupancy or authorized water-use lock. Monitoring ${cur.water_grace_seconds}s grace period.`,
            nowIso,
          });
        } else {
          const elapsedMs = nowMs - Date.parse(nextWaterGrace);
          if (elapsedMs >= cur.water_grace_seconds * 1000) {
            this.upsertActiveAlert({
              dedupeKey: `water_leak:${spec.zoneId}`,
              numericZoneId: spec.numericZoneId,
              zoneId: spec.zoneId,
              zoneName: spec.zoneName,
              category: 'water_possible_leak',
              severity: 'critical',
              title: `Possible water leakage in ${spec.zoneName}`,
              message: `Continuous flow (${waterLpm.toFixed(2)} L/min ≥ ${cur.water_leak_threshold_lpm.toFixed(2)} L/min) persisted for ${cur.water_grace_seconds}s without authorized usage.`,
              nowIso,
            });
            if (automationActive && cur.auto_water_enabled === 1 && cur.valve_manual_override === 0 && !cur.valve_pending_command_id) {
              this.persistTelemetrySnapshot(spec.zoneId, occupancy, elecKwh, waterLpm, raw.sourceLabel, raw.recordedAt, nextElecGrace, nextWaterGrace, nextWasteKwh, nowIso);
              dispatches.push(
                await this.dispatchCommand({
                  zoneId: spec.zoneId,
                  actuator: 'valve',
                  command: 'CLOSE',
                  initiatedBy: 'AUTOMATIC',
                  actorLabel: 'ECONEX Automation Engine',
                  reason: `Possible leakage confirmed (${waterLpm.toFixed(2)} L/min for ≥${cur.water_grace_seconds}s without authorized usage).`,
                  nowMs,
                }),
              );
            }
          }
        }
      } else {
        nextWaterGrace = null;
        this.resolveAlertByKey(`water_continuous:${spec.zoneId}`, nowIso);
        if (waterLpm !== null && waterLpm < cur.water_leak_threshold_lpm) {
          this.resolveAlertByKey(`water_leak:${spec.zoneId}`, nowIso);
        }
      }

      this.persistTelemetrySnapshot(
        spec.zoneId,
        occupancy,
        elecKwh,
        waterLpm,
        raw.sourceLabel,
        raw.recordedAt,
        nextElecGrace,
        nextWaterGrace,
        nextWasteKwh,
        nowIso,
      );
    }

    return { dispatches };
  }

  private persistTelemetrySnapshot(
    zoneId: ZoneId,
    occupancy: number | null,
    elecKwh: number | null,
    waterLpm: number | null,
    sourceLabel: string | null | undefined,
    recordedAt: string | null | undefined,
    elecGraceStartedAt: string | null,
    waterGraceStartedAt: string | null,
    estWasteKwh: number,
    nowIso: string,
  ): void {
    this.db.rawConnection
      .prepare(`
        UPDATE iot_resource_zones
        SET latest_occupancy = ?,
            latest_electricity_kwh = ?,
            latest_water_flow_lpm = ?,
            latest_source_label = ?,
            latest_recorded_at = ?,
            latest_sensor_error = 0,
            latest_sensor_error_msg = NULL,
            elec_grace_started_at = ?,
            water_grace_started_at = ?,
            est_unoccupied_waste_kwh = ?,
            updated_at = ?
        WHERE zone_id = ?
      `)
      .run(
        occupancy,
        elecKwh,
        waterLpm,
        sourceLabel ?? 'SIMULATED',
        recordedAt ?? nowIso,
        elecGraceStartedAt,
        waterGraceStartedAt,
        estWasteKwh,
        nowIso,
        zoneId,
      );
  }

  private mapCommandRow(row: Record<string, unknown>): ActuatorCommandRecord {
    const zoneId = String(row.zone_id) as ZoneId;
    const spec = SPEC_BY_KEY.get(zoneId);
    return {
      commandId: String(row.command_id),
      numericZoneId: Number(row.numeric_zone_id) as 1 | 2 | 3 | 4 | 5,
      zoneId,
      zoneName: spec?.zoneName ?? zoneId,
      deviceId: String(row.device_id),
      actuator: String(row.actuator) as ActuatorKind,
      command: String(row.command) as ActuatorCommandValue,
      previousConfirmedState: String(row.previous_confirmed_state) as ConfirmedActuatorState,
      confirmedState: row.confirmed_state ? (String(row.confirmed_state) as ConfirmedActuatorState) : null,
      operatingMode: String(row.operating_mode) as ControlOperatingMode,
      initiatedBy: String(row.initiated_by) as CommandInitiator,
      actorLabel: String(row.actor_label),
      status: String(row.status) as ActuatorCommandStatus,
      reason: String(row.reason),
      errorMessage: row.error_message ? String(row.error_message) : null,
      sourceType: 'SIMULATED',
      createdAt: String(row.created_at),
      acknowledgedAt: row.acknowledged_at ? String(row.acknowledged_at) : null,
    };
  }

  getCommandById(commandId: string): ActuatorCommandRecord | null {
    const row = this.db.rawConnection
      .prepare('SELECT * FROM iot_actuator_commands WHERE command_id = ?')
      .get(commandId) as Record<string, unknown> | undefined;
    return row ? this.mapCommandRow(row) : null;
  }

  getRecentCommands(limit = 30): ActuatorCommandRecord[] {
    const rows = this.db.rawConnection
      .prepare('SELECT * FROM iot_actuator_commands ORDER BY created_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(200, limit))) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCommandRow(r));
  }

  getActiveAlerts(limit = 30): ResourceControlAlertRecord[] {
    const rows = this.db.rawConnection
      .prepare('SELECT * FROM iot_control_alerts WHERE status = ? ORDER BY last_seen_at DESC LIMIT ?')
      .all('active', Math.max(1, Math.min(100, limit))) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      dedupeKey: String(r.dedupe_key),
      numericZoneId: r.numeric_zone_id !== null ? (Number(r.numeric_zone_id) as 1 | 2 | 3 | 4 | 5) : null,
      zoneId: r.zone_id ? (String(r.zone_id) as ZoneId) : null,
      zoneName: String(r.zone_name),
      category: String(r.category) as ResourceControlAlertCategory,
      severity: String(r.severity) as 'low' | 'medium' | 'high' | 'critical',
      status: String(r.status) === 'resolved' ? 'resolved' : 'active',
      title: String(r.title),
      message: String(r.message),
      occurrenceCount: Number(r.occurrence_count ?? 1),
      firstSeenAt: String(r.first_seen_at),
      lastSeenAt: String(r.last_seen_at),
      resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
      sourceType: 'SIMULATED',
    }));
  }

  getAnalyticsSummary(period: 'daily' | 'weekly' | 'monthly' | 'all' = 'all', nowMs = Date.now()): ConservationAnalyticsSummary {
    let sinceIso: string | null = null;
    if (period === 'daily') sinceIso = new Date(nowMs - 24 * 3600_000).toISOString();
    else if (period === 'weekly') sinceIso = new Date(nowMs - 7 * 24 * 3600_000).toISOString();
    else if (period === 'monthly') sinceIso = new Date(nowMs - 30 * 24 * 3600_000).toISOString();

    const rows = (
      sinceIso
        ? this.db.rawConnection
            .prepare('SELECT * FROM iot_conservation_events WHERE created_at >= ? ORDER BY created_at DESC')
            .all(sinceIso)
        : this.db.rawConnection.prepare('SELECT * FROM iot_conservation_events ORDER BY created_at DESC').all()
    ) as Array<Record<string, unknown>>;

    const events: ConservationEventRecord[] = rows.map((r) => {
      const zoneId = String(r.zone_id) as ZoneId;
      return {
        id: String(r.id),
        numericZoneId: Number(r.numeric_zone_id) as 1 | 2 | 3 | 4 | 5,
        zoneId,
        zoneName: SPEC_BY_KEY.get(zoneId)?.zoneName ?? zoneId,
        resourceType: String(r.resource_type) === 'water' ? 'water' : 'electricity',
        eventType: String(r.event_type) as ConservationEventRecord['eventType'],
        initiatedBy: String(r.initiated_by) as CommandInitiator,
        beforeRate: Number(r.before_rate ?? 0),
        afterRate: Number(r.after_rate ?? 0),
        unit: String(r.unit) === 'L/min' ? 'L/min' : 'kWh',
        electricitySavedKwh: Number(r.electricity_saved_kwh ?? 0),
        waterSavedLitres: Number(r.water_saved_litres ?? 0),
        savingsBasis: String(r.savings_basis) === 'MEASURED' ? 'MEASURED' : 'ESTIMATED',
        note: String(r.note),
        sourceType: 'SIMULATED',
        createdAt: String(r.created_at),
      };
    });

    const avgOrNull = (vals: number[]): number | null =>
      vals.length === 0 ? null : round3(vals.reduce((s, v) => s + v, 0) / vals.length);

    const elecShutdowns = events.filter((e) => e.eventType === 'auto_shutdown' && e.savingsBasis === 'ESTIMATED');
    const waterClosures = events.filter((e) => e.eventType === 'leak_valve_close' && e.savingsBasis === 'ESTIMATED');

    const zonePerformance: ConservationZonePerformance[] = RESOURCE_ZONE_SPECS.map((spec) => {
      const ze = events.filter((e) => e.zoneId === spec.zoneId);
      const zElec = ze.filter((e) => e.eventType === 'auto_shutdown' && e.savingsBasis === 'ESTIMATED');
      const zWater = ze.filter((e) => e.eventType === 'leak_valve_close' && e.savingsBasis === 'ESTIMATED');
      return {
        zoneId: spec.zoneId,
        numericZoneId: spec.numericZoneId,
        zoneName: spec.zoneName,
        estimatedElectricitySavedKwh: round3(ze.filter((e) => e.savingsBasis === 'ESTIMATED').reduce((s, e) => s + e.electricitySavedKwh, 0)),
        measuredElectricitySavedKwh: round3(ze.filter((e) => e.savingsBasis === 'MEASURED').reduce((s, e) => s + e.electricitySavedKwh, 0)),
        estimatedWaterSavedLitres: round3(ze.filter((e) => e.savingsBasis === 'ESTIMATED').reduce((s, e) => s + e.waterSavedLitres, 0)),
        measuredWaterSavedLitres: round3(ze.filter((e) => e.savingsBasis === 'MEASURED').reduce((s, e) => s + e.waterSavedLitres, 0)),
        autoShutdowns: zElec.length,
        possibleLeakIncidents: zWater.length,
        avgElecBeforeKwh: avgOrNull(zElec.map((e) => e.beforeRate)),
        avgElecAfterKwh: avgOrNull(zElec.map((e) => e.afterRate)),
        avgWaterBeforeLpm: avgOrNull(zWater.map((e) => e.beforeRate)),
        avgWaterAfterLpm: avgOrNull(zWater.map((e) => e.afterRate)),
      };
    });

    return {
      period,
      estimatedElectricitySavedKwh: round3(events.filter((e) => e.savingsBasis === 'ESTIMATED').reduce((s, e) => s + e.electricitySavedKwh, 0)),
      measuredElectricitySavedKwh: round3(events.filter((e) => e.savingsBasis === 'MEASURED').reduce((s, e) => s + e.electricitySavedKwh, 0)),
      estimatedWaterSavedLitres: round3(events.filter((e) => e.savingsBasis === 'ESTIMATED').reduce((s, e) => s + e.waterSavedLitres, 0)),
      measuredWaterSavedLitres: round3(events.filter((e) => e.savingsBasis === 'MEASURED').reduce((s, e) => s + e.waterSavedLitres, 0)),
      autoShutdownCount: elecShutdowns.length,
      occupancyRestoreCount: events.filter((e) => e.eventType === 'occupancy_restore').length,
      possibleLeakageCount: waterClosures.length,
      avgElectricityBeforeKwh: avgOrNull(elecShutdowns.map((e) => e.beforeRate)),
      avgElectricityAfterKwh: avgOrNull(elecShutdowns.map((e) => e.afterRate)),
      avgWaterBeforeLpm: avgOrNull(waterClosures.map((e) => e.beforeRate)),
      avgWaterAfterLpm: avgOrNull(waterClosures.map((e) => e.afterRate)),
      zonePerformance,
      recentEvents: events.slice(0, 20),
      methodologyNote:
        'ESTIMATED savings reflect engineering projections logged only after ESP32 confirms OFF (1.0 h horizon) or valve CLOSED (10 min horizon). MEASURED savings are logged separately only when a subsequent telemetry sample drops below the pre-action baseline.',
    };
  }

  getSnapshot(auth: ResourceControlAuthStatus, period: 'daily' | 'weekly' | 'monthly' | 'all' = 'all', nowMs = Date.now()): ResourceControlSnapshot {
    this.sweepTimeouts(nowMs);
    this.checkDeviceHealth(nowMs);
    const mqtt = this.transport.getStatus();
    const rows = this.getAllZoneRows();
    return {
      masterAutomationEnabled: this.getMasterAutomationEnabled(),
      operatingMode: this.getOperatingMode(),
      lastModeChangedBy: (this.db.getState(STATE_KEY_MODE_BY) as CommandInitiator) || 'SYSTEM',
      lastModeChangedAt: this.db.getState(STATE_KEY_MODE_AT) ?? null,
      mqtt,
      auth,
      zones: rows.map((r) => this.mapZoneRow(r, nowMs)),
      recentCommands: this.getRecentCommands(30),
      activeAlerts: this.getActiveAlerts(30),
      analytics: this.getAnalyticsSummary(period, nowMs),
      hardwareStatusNote:
        'Actuator states stay UNKNOWN or unchanged until your Wokwi ESP32 returns a matching command_id acknowledgement over MQTT. No Wokwi sketch or GPIO wiring has been altered yet pending your existing .ino sketch and diagram.json.',
      supabaseMigrationNote:
        'Live Supabase tables and RLS policies are untouched. Review and run supabase/actuator_control_migration.sql manually if you approve adding actuator_states, actuator_commands, and conservation_events.',
      serverTime: new Date(nowMs).toISOString(),
    };
  }
}
