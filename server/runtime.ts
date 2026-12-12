import type {
  CampusStateSnapshot,
  DayType,
  ModelEvaluationReport,
  ResourceType,
  ScenarioFaultType,
  SensorConfig,
  SensorReading,
  SmartAlertDashboardPayload,
  SmartAlertScenarioResult,
  ZoneId,
} from '../shared/types.ts';
import { buildDataMiningReport, runQualityAuditAndFlag } from './engine/data_processor.ts';
import { CampusDatabase } from './engine/database.ts';
import { buildContextualBaselines, buildEngineeredRows, lookupBaseline } from './engine/feature_engineering.ts';
import { detectPossibleLeakages, getWaterExcessKeySet } from './engine/leakage_detection.ts';
import { collectAllCampusEarlyWarnings, forecastZoneResource } from './engine/prediction_engine.ts';
import { SmartAlertError, SmartAlertNetwork, ZONE_ROOM_MAP } from './engine/smart_alert_network.ts';
import { SupabaseSyncManager } from './engine/supabase_sync.ts';
import { buildSustainabilityReport } from './engine/sustainability.ts';
import { buildAnomalyEvents } from './ml/anomaly_explainer.ts';
import { ResourceIsolationForest } from './ml/isolation_forest.ts';
import { runLabelledModelEvaluation } from './ml/model_evaluation.ts';
import { CAMPUS_ZONES } from './virtual_sensors/base_sensor.ts';
import { round2 } from './virtual_sensors/prng.ts';
import { SensorManager, ZONE_ORDER } from './virtual_sensors/sensor_manager.ts';

const DEFAULT_ANCHOR_ISO = '2026-04-15T06:00:00.000Z';

export class GreenCampusRuntime {
  readonly db: CampusDatabase;
  readonly sensors: SensorManager;
  readonly electricityForest: ResourceIsolationForest;
  readonly waterForest: ResourceIsolationForest;
  readonly sync: SupabaseSyncManager;
  readonly alerts: SmartAlertNetwork;

  globalSeed = 202604;
  speedMultiplier = 1;
  samplingIntervalMinutes = 60;
  autoRunning = false;
  dayTypeOverride: DayType | 'auto' = 'auto';
  simulationClock: Date;
  lastEvaluation: ModelEvaluationReport | null = null;

  constructor(dbPath?: string) {
    this.db = new CampusDatabase(dbPath);
    const savedSeed = Number(this.db.getState('global_seed') ?? '202604');
    this.globalSeed = Number.isFinite(savedSeed) ? savedSeed : 202604;
    this.dayTypeOverride = (this.db.getState('day_type_override') as DayType | 'auto') || 'auto';
    this.samplingIntervalMinutes = Number(this.db.getState('sampling_interval_minutes') ?? '60') || 60;

    const existingConfigs = this.db.getSensorConfigs();
    this.sensors = new SensorManager(existingConfigs.length === 5 ? existingConfigs : undefined, this.globalSeed);
    this.db.saveSensorConfigs(this.sensors.getConfigs());

    this.electricityForest = new ResourceIsolationForest('electricity');
    this.waterForest = new ResourceIsolationForest('water');
    this.sync = new SupabaseSyncManager();
    this.alerts = new SmartAlertNetwork(this.db);

    const latestTs = this.db.getLatestReadingTimestamp();
    if (this.db.getReadingCount() === 0 || !latestTs) {
      this.simulationClock = new Date(DEFAULT_ANCHOR_ISO);
      this.reseed(this.globalSeed, 168, true);
    } else {
      this.simulationClock = new Date(latestTs);
      this.retrainAll(false);
    }
  }

  reseed(seed: number, hours = 168, includeDemoFaults = true): void {
    const safeSeed = Math.max(1, Math.min(99999999, Math.floor(seed)));
    const safeHours = Math.max(24, Math.min(336, Math.floor(hours)));
    this.globalSeed = safeSeed;
    this.dayTypeOverride = 'auto';
    this.samplingIntervalMinutes = 60;
    this.simulationClock = new Date(DEFAULT_ANCHOR_ISO);

    this.db.clearAllOperationalData();
    this.db.setState('global_seed', String(safeSeed));
    this.db.setState('day_type_override', 'auto');
    this.db.setState('sampling_interval_minutes', '60');
    this.db.setState('csv_rejected_rows', '0');
    this.db.setState('smart_alert_cooldown_suppressed', '0');
    this.alerts.resetVirtualDevices(this.simulationClock.toISOString());

    const history = this.sensors.generateInitialHistory(this.simulationClock, safeHours, safeSeed, includeDemoFaults);
    this.db.saveSensorConfigs(this.sensors.getConfigs());
    this.db.insertReadings(history);

    this.retrainAll(true);
    // Queue initial summary batch (latest records) so offline sync_queue reflects realistic pending state
    this.db.enqueueSyncRecords(
      'campus_zones',
      CAMPUS_ZONES.map((z) => ({ id: z.zoneId, payload: z })),
    );
    const recentAnoms = this.db.getAnomalies({ limit: 15 });
    this.db.enqueueSyncRecords(
      'anomaly_events',
      recentAnoms.map((a) => ({ id: a.id, payload: a })),
    );
  }

  retrainAll(replaceAnomalies = true): void {
    runQualityAuditAndFlag(this.db);
    const readings = this.db.getReadings({ includeDuplicates: false, order: 'ASC' });

    const elecResult = this.electricityForest.train(readings, { seed: this.globalSeed + 1000 });
    const waterResult = this.waterForest.train(readings, { seed: this.globalSeed + 2000 });

    const byKey = new Map<string, SensorReading>();
    for (const r of readings) {
      byKey.set(`${r.zoneId}|${r.timestamp}`, r);
    }
    const waterExcessKeys = getWaterExcessKeySet(readings);

    const elecAnomalies = buildAnomalyEvents(
      elecResult.engineered,
      'electricity',
      (row) => this.electricityForest.scoreRow(row),
      elecResult.metadata.version,
      byKey,
    );
    const waterAnomalies = buildAnomalyEvents(
      waterResult.engineered,
      'water',
      (row) => this.waterForest.scoreRow(row),
      waterResult.metadata.version,
      byKey,
      waterExcessKeys,
    );

    elecResult.metadata.anomalyCount = elecAnomalies.length;
    waterResult.metadata.anomalyCount = waterAnomalies.length;

    this.db.saveModelMetadata(elecResult.metadata);
    this.db.saveModelMetadata(waterResult.metadata);
    this.db.upsertAnomalies([...elecAnomalies, ...waterAnomalies], replaceAnomalies);

    const leakages = detectPossibleLeakages(readings);
    this.db.upsertLeakageInvestigations(leakages);

    const sust = buildSustainabilityReport(readings, this.db.getAnomalies({ limit: 1000 }), this.db.getLeakageInvestigations());
    this.db.saveSustainabilitySnapshot(sust.zoneScores, sust.calculatedAt);

    // Seed forecast records table for all 5 zones
    for (const cfg of this.sensors.getConfigs()) {
      for (const res of ['electricity', 'water'] as ResourceType[]) {
        const fc = forecastZoneResource(readings, cfg, res, 6, this.dayTypeOverride);
        this.db.savePredictions(fc.points);
      }
    }

    this.evaluateSmartAlerts();
  }

  stepSimulation(steps = 1): SensorReading[] {
    const count = Math.max(1, Math.min(24, Math.floor(steps)));
    const emitted: SensorReading[] = [];
    for (let i = 0; i < count; i++) {
      this.simulationClock = new Date(this.simulationClock.getTime() + this.samplingIntervalMinutes * 60_000);
      const tickReadings = this.sensors.emitActiveTick(this.simulationClock, this.dayTypeOverride);
      emitted.push(...tickReadings);
    }
    if (emitted.length === 0) return [];

    this.db.insertReadings(emitted);
    this.db.enqueueSyncRecords(
      'sensor_readings',
      emitted.map((r) => ({ id: r.id, payload: r })),
    );
    this.scoreRecentWindowAndLeakages();
    return emitted;
  }

  emitSingleSensor(zoneId: ZoneId): SensorReading {
    const prev = this.db.getReadings({ zoneId, limit: 1, order: 'DESC' })[0];
    const baseMs = prev ? Math.max(new Date(prev.timestamp).getTime(), this.simulationClock.getTime()) : this.simulationClock.getTime();
    const nextTs = new Date(baseMs + this.sensors.getConfig(zoneId).samplingIntervalMinutes * 60_000);
    if (nextTs.getTime() > this.simulationClock.getTime()) {
      this.simulationClock = nextTs;
    }
    const reading = this.sensors.emitForZone(zoneId, nextTs, this.dayTypeOverride);
    this.db.insertReadings([reading]);
    this.db.enqueueSyncRecords('sensor_readings', [{ id: reading.id, payload: reading }]);
    this.scoreRecentWindowAndLeakages();
    return reading;
  }

  scoreRecentWindowAndLeakages(): void {
    const readings = this.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    if (!this.electricityForest.baselines || !this.waterForest.baselines) {
      this.retrainAll(false);
      return;
    }

    const recent = readings.slice(-180);
    const byKey = new Map<string, SensorReading>(recent.map((r) => [`${r.zoneId}|${r.timestamp}`, r]));
    const waterExcessKeys = getWaterExcessKeySet(recent);

    const elecRows = buildEngineeredRows(recent, 'electricity', this.electricityForest.baselines);
    const waterRows = buildEngineeredRows(recent, 'water', this.waterForest.baselines);

    const elecEvents = buildAnomalyEvents(
      elecRows,
      'electricity',
      (row) => this.electricityForest.scoreRow(row),
      this.electricityForest.model?.version ?? 'stat-elec-v1.0',
      byKey,
    );
    const waterEvents = buildAnomalyEvents(
      waterRows,
      'water',
      (row) => this.waterForest.scoreRow(row),
      this.waterForest.model?.version ?? 'stat-wate-v1.0',
      byKey,
      waterExcessKeys,
    );

    const combined = [...elecEvents, ...waterEvents];
    if (combined.length > 0) {
      this.db.upsertAnomalies(combined, false);
      this.db.enqueueSyncRecords(
        'anomaly_events',
        combined.slice(-15).map((a) => ({ id: a.id, payload: a })),
      );
    }

    const leakages = detectPossibleLeakages(readings);
    this.db.upsertLeakageInvestigations(leakages);

    // Refresh stored anomaly counts in model metadata
    const models = this.db.getModelMetadata();
    const allAnoms = this.db.getAnomalies({ limit: 2000 });
    for (const m of models) {
      m.anomalyCount = allAnoms.filter((a) => a.resourceType === m.resourceType).length;
      this.db.saveModelMetadata(m);
    }

    this.evaluateSmartAlerts();
  }

  triggerScenarioPreset(preset: string, advanceHours = 3): { message: string; readingsAdded: number } {
    const clockIso = this.simulationClock.toISOString();
    this.sensors.clearAllFaults();
    this.sensors.setAllStatus('running');

    const mapSet = (zoneId: ZoneId, fault: ScenarioFaultType) => {
      this.sensors.setFault(zoneId, fault, clockIso);
    };

    let message = 'Cleared all injected faults and returned five sensors to nominal baseline.';
    switch (preset) {
      case 'normal':
        break;
      case 'classroom_hvac_waste':
        mapSet('classroom', 'empty_room_hvac');
        message = 'Injected simulated empty-room HVAC/lighting electricity waste in Classroom (Z-01).';
        break;
      case 'lab_overnight_load':
        mapSet('lab', 'overnight_workstations');
        message = 'Injected simulated overnight workstation bank load in Computer Laboratory (Z-02).';
        break;
      case 'washroom_night_leak':
        mapSet('washroom', 'night_leak');
        message = 'Injected SIMULATED LEAKAGE SCENARIO (continuous flow) in Washroom (Z-03).';
        break;
      case 'canteen_continuous_leak':
        mapSet('canteen', 'continuous_leak');
        message = 'Injected SIMULATED LEAKAGE SCENARIO (continuous flow) in Canteen (Z-05).';
        break;
      case 'shared_pipeline_leak':
        mapSet('washroom', 'shared_pipeline_leak');
        mapSet('canteen', 'shared_pipeline_leak');
        message = 'Injected SIMULATED LEAKAGE SCENARIO on shared trunk MAIN-W2 affecting both Washroom (Z-03) and Canteen (Z-05).';
        break;
      case 'seminar_valve_drip':
        mapSet('seminar', 'valve_drip_leak');
        message = 'Injected SIMULATED LEAKAGE SCENARIO (stuck valve drip) in Seminar Hall (Z-04).';
        break;
      case 'canteen_peak_surge':
        mapSet('canteen', 'equipment_surge');
        message = 'Injected simulated high-load equipment surge in Canteen (Z-05).';
        break;
      default:
        break;
    }

    this.db.saveSensorConfigs(this.sensors.getConfigs());
    const added = advanceHours > 0 ? this.stepSimulation(advanceHours).length : 0;
    return { message, readingsAdded: added };
  }

  getTimelineWithBaselines(zoneId: ZoneId | 'all', limitHours = 48): Array<{
    timestamp: string;
    label: string;
    electricityKwh: number;
    expectedElectricityKwh: number;
    waterLitres: number;
    expectedWaterLitres: number;
    occupancy: number;
    hasElectricityAnomaly: boolean;
    hasWaterAnomaly: boolean;
    dataSource: string;
  }> {
    const all = this.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    const elecBase = this.electricityForest.baselines ?? buildContextualBaselines(all, 'electricity');
    const waterBase = this.waterForest.baselines ?? buildContextualBaselines(all, 'water');
    const anomalies = this.db.getAnomalies({ limit: 800 });
    const anomSet = new Set(anomalies.map((a) => `${a.zoneId}|${a.resourceType}|${a.timestamp}`));

    const filtered = zoneId === 'all' ? all : all.filter((r) => r.zoneId === zoneId);
    const grouped = new Map<
      string,
      { e: number; expE: number; w: number; expW: number; occ: number; eAnom: boolean; wAnom: boolean; sources: Set<string> }
    >();

    for (const r of filtered) {
      const entry = grouped.get(r.timestamp) ?? {
        e: 0,
        expE: 0,
        w: 0,
        expW: 0,
        occ: 0,
        eAnom: false,
        wAnom: false,
        sources: new Set<string>(),
      };
      entry.e += r.electricityKwh;
      entry.expE += lookupBaseline(elecBase, r, 'electricity').median;
      entry.w += r.waterLitres;
      entry.expW += lookupBaseline(waterBase, r, 'water').median;
      entry.occ += r.occupancy;
      if (anomSet.has(`${r.zoneId}|electricity|${r.timestamp}`)) entry.eAnom = true;
      if (anomSet.has(`${r.zoneId}|water|${r.timestamp}`)) entry.wAnom = true;
      entry.sources.add(r.dataSource);
      grouped.set(r.timestamp, entry);
    }

    return Array.from(grouped.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-Math.max(6, Math.min(168, limitHours)))
      .map(([ts, g]) => ({
        timestamp: ts,
        label: `${ts.slice(5, 10)} ${ts.slice(11, 16)}`,
        electricityKwh: round2(g.e),
        expectedElectricityKwh: round2(g.expE),
        waterLitres: round2(g.w),
        expectedWaterLitres: round2(g.expW),
        occupancy: Math.round(g.occ),
        hasElectricityAnomaly: g.eAnom,
        hasWaterAnomaly: g.wAnom,
        dataSource: g.sources.size === 1 ? Array.from(g.sources)[0] : 'mixed',
      }));
  }

  getLatestByZone(): Record<ZoneId, SensorReading | null> {
    const latestByZone = {} as Record<ZoneId, SensorReading | null>;
    for (const z of ZONE_ORDER) {
      latestByZone[z] = this.db.getReadings({ zoneId: z, limit: 1, order: 'DESC' })[0] ?? null;
    }
    return latestByZone;
  }

  getSnapshot(): CampusStateSnapshot {
    const latestByZone = this.getLatestByZone();
    const recentAnomalies = this.db.getAnomalies({ limit: 40 });
    const openAnoms = this.db.getAnomalies({ disposition: 'open', limit: 1000 });
    const leakages = this.db.getLeakageInvestigations();
    const activeLeakages = leakages.filter((l) => l.status !== 'resolved');
    const syncStatus = this.sync.getStatus(this.db, this.electricityForest);

    return {
      simulationClock: this.simulationClock.toISOString(),
      globalSeed: this.globalSeed,
      speedMultiplier: this.speedMultiplier,
      samplingIntervalMinutes: this.samplingIntervalMinutes,
      autoRunning: this.autoRunning,
      dayTypeOverride: this.dayTypeOverride,
      operatingMode: syncStatus.operatingMode,
      pendingSyncCount: syncStatus.pendingCount,
      totalReadings: this.db.getReadingCount(),
      zones: CAMPUS_ZONES,
      sensors: this.sensors.getConfigs(),
      latestByZone,
      models: this.db.getModelMetadata(),
      activeAnomaliesCount: openAnoms.length,
      activeLeakagesCount: activeLeakages.length,
      activeSmartAlertsCount: this.alerts.getActiveAlertCount(),
      recentAnomalies,
      activeLeakages,
      provenanceCounts: this.db.getProvenanceCounts(),
    };
  }

  evaluateSmartAlerts(options?: { overridePersistenceMinutes?: number; skipDeviceSync?: boolean }) {
    const readings = this.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    const anomalies = this.db.getAnomalies({ limit: 400 });
    const leakages = this.db.getLeakageInvestigations();
    return this.alerts.evaluateConditions({
      readings,
      anomalies,
      leakages,
      configs: this.sensors.getConfigs(),
      samplingIntervalMinutes: this.samplingIntervalMinutes,
      clockIso: this.simulationClock.toISOString(),
      overridePersistenceMinutes: options?.overridePersistenceMinutes,
      skipDeviceSync: options?.skipDeviceSync,
    });
  }

  getSmartAlertDashboard(viewerId?: string | null): SmartAlertDashboardPayload {
    const syncStatus = this.sync.getStatus(this.db, this.electricityForest);
    return this.alerts.getDashboardPayload({
      viewerId,
      latestByZone: this.getLatestByZone(),
      simulationClock: this.simulationClock.toISOString(),
      operatingMode: syncStatus.operatingMode,
    });
  }

  simulateVirtualDevice(params: {
    deviceId: string;
    targetState: 'ON' | 'OFF';
    viewerId: string;
    linkedAlertId?: string | null;
    targetHardware?: string;
    note?: string;
  }) {
    let clearedZone: ZoneId | null = null;
    const result = this.alerts.simulateDeviceToggle({
      ...params,
      clockIso: this.simulationClock.toISOString(),
      onClearZoneFault: (zoneId) => {
        clearedZone = zoneId;
        this.sensors.setFault(zoneId, 'none', this.simulationClock.toISOString());
        this.db.saveSensorConfigs(this.sensors.getConfigs());
      },
    });
    if (clearedZone && params.targetState === 'OFF') {
      // Emit a nominal simulated post-action reading reflecting reduced draw without erasing automation state
      const baseMs = this.simulationClock.getTime();
      this.simulationClock = new Date(baseMs + this.samplingIntervalMinutes * 60_000);
      const reading = this.sensors.emitForZone(clearedZone, this.simulationClock, this.dayTypeOverride);
      this.db.insertReadings([reading]);
    }
    return result;
  }

  private injectSimulatedReading(reading: Omit<SensorReading, 'id' | 'dataSource' | 'isDuplicate' | 'isOutlierFlag' | 'qualityNote'>): SensorReading {
    const compact = reading.timestamp.replace(/[^0-9]/g, '').slice(0, 14);
    const full: SensorReading = {
      ...reading,
      id: `sim_${reading.sensorId.toLowerCase()}_${compact}`,
      dataSource: 'simulation',
      isDuplicate: false,
      isOutlierFlag: false,
      qualityNote: null,
    };
    this.db.insertReadings([full]);
    return full;
  }

  private clearActiveZoneDevices(zoneId: ZoneId, clockIso: string): void {
    for (const d of this.alerts.getDevices()) {
      if (d.zoneId === zoneId && !d.isProtected && d.status === 'ON') {
        this.alerts.setVirtualDeviceStateRaw(d.deviceId, 'OFF', clockIso, 'Scenario setup', 'sensor_schedule');
      }
    }
  }

  private closeActiveByPrefix(prefix: string): void {
    this.db.rawConnection
      .prepare(`DELETE FROM smart_alerts WHERE condition_key LIKE ? AND status != 'resolved'`)
      .run(`${prefix}%`);
    this.alerts.clearCooldownForCondition(prefix);
  }

  runSmartAlertScenario(scenarioId: string, viewerId?: string | null): SmartAlertScenarioResult {
    const activeViewer = this.alerts.resolveRawRecipient(viewerId);
    const settings = this.alerts.getSettings();
    const minPersist = Math.max(settings.detectionDurationMinutes, 60);

    const advanceOne = () => {
      this.simulationClock = new Date(this.simulationClock.getTime() + 60 * 60_000);
      return this.simulationClock.toISOString();
    };

    const finish = (
      title: string,
      passed: boolean,
      summary: string,
      details: string[],
      alertId: string | null,
    ): SmartAlertScenarioResult => ({
      scenarioId,
      title,
      passed,
      summary,
      details,
      alertId,
      dataSourceLabel: 'SIMULATED',
      dashboard: this.getSmartAlertDashboard(activeViewer.id),
      snapshot: this.getSnapshot(),
    });

    switch (scenarioId) {
      case 'empty_classroom_fan': {
        this.alerts.restoreAllRecipientsAvailable();
        this.closeActiveByPrefix('classroom:RM-204:empty_classroom_device');
        const ts = advanceOne();
        this.clearActiveZoneDevices('classroom', ts);
        this.alerts.setVirtualDeviceStateRaw('dev-cls-fans', 'ON', ts, 'Scenario: empty_classroom_fan', 'scenario_injection');
        this.injectSimulatedReading({
          sensorId: 'SEN-CLS-01',
          zoneId: 'classroom',
          timestamp: ts,
          occupancy: 0,
          electricityKwh: 2.15,
          waterLitres: 0.35,
          operatingStatus: 'standby',
          dayType: 'weekday',
          operatingHours: '08:00-17:00',
          sensorStatus: 'running',
          scenarioLabel: 'SIMULATED: Empty Classroom 204 fan left ON',
        });
        const res = this.evaluateSmartAlerts({ overridePersistenceMinutes: minPersist, skipDeviceSync: true });
        const alertId = res.createdAlertIds[0] ?? null;
        const alert = alertId ? this.alerts.getAlertById(alertId, activeViewer.id) : null;
        return finish(
          '1. Empty Classroom with Fan ON',
          Boolean(alert),
          alert ? `Generated alert in Classroom 204 routed to ${alert.assignedRecipients.length} available recipient(s).` : 'No alert created.',
          alert
            ? [
                `Message: "${alert.message}"`,
                `Condition: occupancy = 0, Ceiling Fans = ON, persistence = ${minPersist} min (SIMULATED).`,
                `Assigned roles: ${alert.assignedRecipients.map((r) => r.label).join(', ')}`,
              ]
            : ['Verify the Classroom routing rule is enabled in Notification Settings.'],
          alertId,
        );
      }

      case 'empty_classroom_lights': {
        this.alerts.restoreAllRecipientsAvailable();
        this.closeActiveByPrefix('classroom:RM-204:empty_classroom_device');
        const ts = advanceOne();
        this.clearActiveZoneDevices('classroom', ts);
        this.alerts.setVirtualDeviceStateRaw('dev-cls-lights', 'ON', ts, 'Scenario: empty_classroom_lights', 'scenario_injection');
        this.injectSimulatedReading({
          sensorId: 'SEN-CLS-01',
          zoneId: 'classroom',
          timestamp: ts,
          occupancy: 0,
          electricityKwh: 1.92,
          waterLitres: 0.3,
          operatingStatus: 'standby',
          dayType: 'weekday',
          operatingHours: '08:00-17:00',
          sensorStatus: 'running',
          scenarioLabel: 'SIMULATED: Empty Classroom 204 lights left ON',
        });
        const res = this.evaluateSmartAlerts({ overridePersistenceMinutes: minPersist, skipDeviceSync: true });
        const alertId = res.createdAlertIds[0] ?? null;
        const alert = alertId ? this.alerts.getAlertById(alertId, activeViewer.id) : null;
        return finish(
          '2. Empty Classroom with Lights ON',
          Boolean(alert),
          alert ? `Generated overhead lighting alert in Classroom 204 (RM-204).` : 'No alert created.',
          alert
            ? [
                `Message: "${alert.message}"`,
                `Device: ${alert.deviceSummary} (SIMULATED).`,
                `Savings preview: ${alert.estimatedSavings.amount} ${alert.estimatedSavings.unit} (${alert.estimatedSavings.classificationLabel}).`,
              ]
            : ['Verify the Classroom routing rule is enabled.'],
          alertId,
        );
      }

      case 'lab_after_hours': {
        this.alerts.restoreAllRecipientsAvailable();
        this.closeActiveByPrefix('lab:LAB-201');
        const ts = advanceOne();
        this.sensors.setFault('lab', 'overnight_workstations', ts);
        this.db.saveSensorConfigs(this.sensors.getConfigs());
        this.alerts.setVirtualDeviceStateRaw('dev-lab-workstations', 'ON', ts, 'Scenario: lab_after_hours', 'scenario_injection');
        this.injectSimulatedReading({
          sensorId: 'SEN-LAB-02',
          zoneId: 'lab',
          timestamp: ts,
          occupancy: 0,
          electricityKwh: 9.85,
          waterLitres: 0.4,
          operatingStatus: 'closed',
          dayType: 'weekday',
          operatingHours: '09:00-19:00',
          sensorStatus: 'running',
          scenarioLabel: 'SIMULATED: Lab workstations operating after hours',
        });
        this.scoreRecentWindowAndLeakages();
        const latest = this.db.rawConnection
          .prepare(`SELECT alert_id FROM smart_alerts WHERE condition_key = 'lab:LAB-201:lab_after_hours' ORDER BY updated_at DESC LIMIT 1`)
          .get() as { alert_id: string } | undefined;
        const alert = latest ? this.alerts.getAlertById(latest.alert_id, activeViewer.id) : null;
        return finish(
          '3. Lab Equipment Operating After Hours',
          Boolean(alert),
          alert ? `Generated after-hours energy alert for Computer Lab B (score ${alert.anomalyScore.toFixed(3)}).` : 'No alert created.',
          alert
            ? [
                `Observed ${alert.observedValue} kWh vs expected server-rack baseline ${alert.expectedValue} kWh (SIMULATED).`,
                `Protected Local Server Rack & UPS remains locked ON.`,
                `Routed to: ${alert.assignedRecipients.map((r) => r.label).join(', ')}`,
              ]
            : ['Verify the Lab routing rule is enabled.'],
          alert?.alertId ?? null,
        );
      }

      case 'washroom_water_leak': {
        this.alerts.restoreAllRecipientsAvailable();
        this.closeActiveByPrefix('washroom:WSH-G02');
        const ts1 = advanceOne();
        const ts2 = advanceOne();
        this.sensors.setFault('washroom', 'night_leak', ts1);
        this.db.saveSensorConfigs(this.sensors.getConfigs());
        this.alerts.setVirtualDeviceStateRaw('dev-wsh-valve', 'ON', ts2, 'Scenario: washroom_water_leak', 'scenario_injection');
        for (const t of [ts1, ts2]) {
          this.injectSimulatedReading({
            sensorId: 'SEN-WSH-03',
            zoneId: 'washroom',
            timestamp: t,
            occupancy: 0,
            electricityKwh: 0.42,
            waterLitres: 78.4,
            operatingStatus: 'closed',
            dayType: 'weekday',
            operatingHours: '07:00-21:00',
            sensorStatus: 'running',
            scenarioLabel: 'SIMULATED LEAKAGE SCENARIO (night-time washroom flow)',
          });
        }
        this.scoreRecentWindowAndLeakages();
        const latest = this.db.rawConnection
          .prepare(`SELECT alert_id FROM smart_alerts WHERE zone_id = 'washroom' AND status != 'resolved' ORDER BY updated_at DESC LIMIT 1`)
          .get() as { alert_id: string } | undefined;
        const alert = latest ? this.alerts.getAlertById(latest.alert_id, activeViewer.id) : null;
        return finish(
          '4. Possible Washroom Water Leakage',
          Boolean(alert),
          alert ? `Detected SIMULATED LEAKAGE SCENARIO in WSH-G02 and routed to maintenance staff.` : 'No washroom alert created.',
          alert
            ? [
                `Message: "${alert.message}"`,
                `Labelled explicitly as possible/simulated leakage — never a confirmed physical pipe break.`,
                `Routed to: ${alert.assignedRecipients.map((r) => r.label).join(', ')}`,
              ]
            : ['Verify the Washroom routing rule is enabled.'],
          alert?.alertId ?? null,
        );
      }

      case 'seminar_elec_waste': {
        this.alerts.restoreAllRecipientsAvailable();
        this.closeActiveByPrefix('seminar:SEM-205');
        const ts = advanceOne();
        this.sensors.setFault('seminar', 'unscheduled_event_load', ts);
        this.db.saveSensorConfigs(this.sensors.getConfigs());
        this.alerts.setVirtualDeviceStateRaw('dev-sem-av', 'ON', ts, 'Scenario: seminar_elec_waste', 'scenario_injection');
        this.alerts.setVirtualDeviceStateRaw('dev-sem-hvac', 'ON', ts, 'Scenario: seminar_elec_waste', 'scenario_injection');
        this.injectSimulatedReading({
          sensorId: 'SEN-SEM-04',
          zoneId: 'seminar',
          timestamp: ts,
          occupancy: 0,
          electricityKwh: 12.6,
          waterLitres: 1.2,
          operatingStatus: 'closed',
          dayType: 'weekday',
          operatingHours: '09:00-20:00',
          sensorStatus: 'running',
          scenarioLabel: 'SIMULATED: Unscheduled Seminar Hall AV & HVAC load',
        });
        this.scoreRecentWindowAndLeakages();
        const latest = this.db.rawConnection
          .prepare(`SELECT alert_id FROM smart_alerts WHERE condition_key = 'seminar:SEM-205:seminar_unscheduled_load' ORDER BY updated_at DESC LIMIT 1`)
          .get() as { alert_id: string } | undefined;
        const alert = latest ? this.alerts.getAlertById(latest.alert_id, activeViewer.id) : null;
        return finish(
          '5. Seminar Hall Electricity Wastage',
          Boolean(alert),
          alert ? `Generated unscheduled load alert for Main Seminar Hall (SEM-205).` : 'No seminar hall alert created.',
          alert
            ? [
                `Event scheduled: No · Occupancy: 0 · Observed: ${alert.observedValue} kWh (SIMULATED).`,
                `Isolation Forest anomaly score: ${alert.anomalyScore.toFixed(3)}.`,
                `Routed to: ${alert.assignedRecipients.map((r) => r.label).join(', ')}`,
              ]
            : ['Verify the Seminar Hall routing rule is enabled.'],
          alert?.alertId ?? null,
        );
      }

      case 'no_available_recipient': {
        this.closeActiveByPrefix('seminar:SEM-205');
        // Temporarily mark seminar faculty unavailable
        this.db.rawConnection
          .prepare(`UPDATE alert_recipients SET available = 0 WHERE role = 'faculty' AND assigned_zones_json LIKE '%seminar%'`)
          .run();
        const ts = advanceOne();
        this.alerts.setVirtualDeviceStateRaw('dev-sem-av', 'ON', ts, 'Scenario: no_available_recipient', 'scenario_injection');
        this.injectSimulatedReading({
          sensorId: 'SEN-SEM-04',
          zoneId: 'seminar',
          timestamp: ts,
          occupancy: 0,
          electricityKwh: 6.4,
          waterLitres: 0.8,
          operatingStatus: 'closed',
          dayType: 'weekday',
          operatingHours: '09:00-20:00',
          sensorStatus: 'running',
          scenarioLabel: 'SIMULATED: Seminar Hall alert with no available faculty',
        });
        const res = this.evaluateSmartAlerts({ overridePersistenceMinutes: minPersist, skipDeviceSync: true });
        const alertId = res.createdAlertIds[0] ?? null;
        const alert = alertId ? this.alerts.getAlertById(alertId, activeViewer.id) : null;
        // Restore faculty availability only if triggered programmatically? Keep warning visible on alert and let Admin restore in 1 click (or note it clearly).
        return finish(
          '6. No Available Recipient',
          Boolean(alert && alert.recipientRole === 'unassigned' && alert.status === 'escalated'),
          alert
            ? `Alert retained locally with status Escalated and explicit unassigned warning (0 eligible faculty available).`
            : 'Failed to simulate unassigned escalation.',
          alert
            ? [
                `Recipient role stored: ${alert.recipientRole} · Status: ${alert.status.toUpperCase()}.`,
                alert.noRecipientWarning ?? '',
                'Use "Restore All Recipients Available" in Notification Settings when finished inspecting.',
              ]
            : ['Verify Seminar Hall routing rule targets Faculty.'],
          alertId,
        );
      }

      case 'duplicate_prevention': {
        this.alerts.restoreAllRecipientsAvailable();
        this.closeActiveByPrefix('classroom:RM-204:empty_classroom_device');
        const ts = advanceOne();
        this.clearActiveZoneDevices('classroom', ts);
        this.alerts.setVirtualDeviceStateRaw('dev-cls-fans', 'ON', ts, 'Scenario: duplicate_prevention', 'scenario_injection');
        this.injectSimulatedReading({
          sensorId: 'SEN-CLS-01',
          zoneId: 'classroom',
          timestamp: ts,
          occupancy: 0,
          electricityKwh: 2.2,
          waterLitres: 0.3,
          operatingStatus: 'standby',
          dayType: 'weekday',
          operatingHours: '08:00-17:00',
          sensorStatus: 'running',
          scenarioLabel: 'SIMULATED: Duplicate suppression check',
        });
        const first = this.evaluateSmartAlerts({ overridePersistenceMinutes: minPersist, skipDeviceSync: true });
        const second = this.evaluateSmartAlerts({ overridePersistenceMinutes: minPersist + 60, skipDeviceSync: true });
        const third = this.evaluateSmartAlerts({ overridePersistenceMinutes: minPersist + 120, skipDeviceSync: true });
        const alertId = first.createdAlertIds[0] ?? null;
        const alert = alertId ? this.alerts.getAlertById(alertId, activeViewer.id) : null;
        const passed = first.createdAlertIds.length === 1 && second.createdAlertIds.length === 0 && third.createdAlertIds.length === 0 && (alert?.duplicateSuppressedCount ?? 0) >= 2;
        return finish(
          '7. Duplicate Alert Prevention',
          passed,
          `Evaluated the same ongoing Classroom 204 condition 3 times: created 1 alert, suppressed ${alert?.duplicateSuppressedCount ?? 0} duplicates.`,
          [
            `Pass 1 created: ${first.createdAlertIds.length} alert (${alertId ?? 'none'}).`,
            `Pass 2 created: ${second.createdAlertIds.length}, suppressed: ${second.duplicateSuppressedIds.length}.`,
            `Pass 3 created: ${third.createdAlertIds.length}, suppressed: ${third.duplicateSuppressedIds.length}.`,
          ],
          alertId,
        );
      }

      case 'offline_delivery_queue': {
        this.alerts.restoreAllRecipientsAvailable();
        this.closeActiveByPrefix('canteen:CNT-G01');
        // Enable offline delivery simulation directly in app_state for the scenario test
        const curSettings = this.alerts.getSettings();
        curSettings.simulateOfflineDelivery = true;
        this.db.setState('smart_alert_settings', JSON.stringify(curSettings));
        const ts = advanceOne();
        this.alerts.setVirtualDeviceStateRaw('dev-cnt-kitchen', 'ON', ts, 'Scenario: offline_delivery_queue', 'scenario_injection');
        this.injectSimulatedReading({
          sensorId: 'SEN-CNT-05',
          zoneId: 'canteen',
          timestamp: ts,
          occupancy: 0,
          electricityKwh: 8.6,
          waterLitres: 5.5,
          operatingStatus: 'closed',
          dayType: 'weekday',
          operatingHours: '07:00-20:00',
          sensorStatus: 'running',
          scenarioLabel: 'SIMULATED: Offline queue test (Canteen kitchen left ON)',
        });
        const res = this.evaluateSmartAlerts({ overridePersistenceMinutes: minPersist, skipDeviceSync: true });
        const alertId = res.createdAlertIds[0] ?? null;
        const queuedCount = (
          this.db.rawConnection
            .prepare(`SELECT COUNT(*) as c FROM alert_deliveries WHERE alert_id = ? AND status = 'queued_offline'`)
            .get(alertId ?? '') as { c: number }
        ).c;
        return finish(
          '8. Offline Notification Queue',
          Boolean(alertId && queuedCount > 0),
          `Queued ${queuedCount} notification(s) locally as queued_offline (NOT marked delivered) while offline delivery simulation is ON.`,
          [
            `Location: ${ZONE_ROOM_MAP.canteen.roomLabel} (${ZONE_ROOM_MAP.canteen.roomId}).`,
            `Delivery records saved in SQLite alert_deliveries with status = 'queued_offline' and delivered_at = NULL.`,
            'Click "Go Online & Flush Queue" in the header strip or Notification Settings to deliver them locally.',
          ],
          alertId,
        );
      }

      case 'acknowledge_and_resolve': {
        this.alerts.restoreAllRecipientsAvailable();
        const curSettings = this.alerts.getSettings();
        curSettings.simulateOfflineDelivery = false;
        this.db.setState('smart_alert_settings', JSON.stringify(curSettings));
        this.closeActiveByPrefix('classroom:RM-204:empty_classroom_device');
        const ts = advanceOne();
        this.clearActiveZoneDevices('classroom', ts);
        this.alerts.setVirtualDeviceStateRaw('dev-cls-fans', 'ON', ts, 'Scenario: acknowledge_and_resolve', 'scenario_injection');
        this.injectSimulatedReading({
          sensorId: 'SEN-CLS-01',
          zoneId: 'classroom',
          timestamp: ts,
          occupancy: 0,
          electricityKwh: 2.1,
          waterLitres: 0.3,
          operatingStatus: 'standby',
          dayType: 'weekday',
          operatingHours: '08:00-17:00',
          sensorStatus: 'running',
          scenarioLabel: 'SIMULATED: Full acknowledgement-to-resolution test',
        });
        const res = this.evaluateSmartAlerts({ overridePersistenceMinutes: minPersist, skipDeviceSync: true });
        const alertId = res.createdAlertIds[0];
        if (!alertId) {
          return finish('9. Alert Acknowledgement & Resolution', false, 'Unable to generate test alert.', [], null);
        }
        const ackTs = new Date(this.simulationClock.getTime() + 10 * 60_000).toISOString();
        const actTs = new Date(this.simulationClock.getTime() + 18 * 60_000).toISOString();
        const verTs = new Date(this.simulationClock.getTime() + 25 * 60_000).toISOString();
        this.alerts.acknowledgeAlert(alertId, 'usr-stu-01', 'Checked nearby Classroom 204 corridor — heading inside now.', ackTs);
        this.alerts.reportAction(alertId, 'usr-stu-01', 'Switched off simulated ceiling fan bank in Classroom 204.', actTs, true);
        const postReading = this.injectSimulatedReading({
          sensorId: 'SEN-CLS-01',
          zoneId: 'classroom',
          timestamp: verTs,
          occupancy: 0,
          electricityKwh: 0.58,
          waterLitres: 0.3,
          operatingStatus: 'standby',
          dayType: 'weekday',
          operatingHours: '08:00-17:00',
          sensorStatus: 'running',
          scenarioLabel: 'SIMULATED: Post-action baseline restored',
        });
        this.simulationClock = new Date(verTs);
        const ver = this.alerts.verifyAlert(alertId, 'usr-fac-cls-01', 'sensor', 'Post-action sensor drop verified.', postReading, verTs, true);
        return finish(
          '9. Alert Acknowledgement & Resolution',
          ver.verified && ver.alert.status === 'resolved' && ver.alert.estimatedSavings.classification === 'simulated',
          `Walked ${alertId} from New → Acknowledged → Action Reported → Sensor Verified → Resolved.`,
          [
            `Acknowledged & reported by nearby Student (identity anonymized in shared log as "${ver.alert.acknowledgedBy}").`,
            `Post-action SIMULATED reading fell from ${ver.alert.observedValue} kWh to 0.58 kWh.`,
            `Savings recorded as ${ver.alert.estimatedSavings.classificationLabel}: ${ver.alert.estimatedSavings.amount} kWh ($${ver.alert.estimatedSavings.costAmount.toFixed(2)}) — never labelled measured.`,
          ],
          alertId,
        );
      }

      case 'simulated_off_action': {
        this.alerts.restoreAllRecipientsAvailable();
        this.closeActiveByPrefix('classroom:RM-204:empty_classroom_device');
        const ts = advanceOne();
        this.clearActiveZoneDevices('classroom', ts);
        this.alerts.setVirtualDeviceStateRaw('dev-cls-fans', 'ON', ts, 'Scenario: simulated_off_action', 'scenario_injection');
        this.injectSimulatedReading({
          sensorId: 'SEN-CLS-01',
          zoneId: 'classroom',
          timestamp: ts,
          occupancy: 0,
          electricityKwh: 2.18,
          waterLitres: 0.3,
          operatingStatus: 'standby',
          dayType: 'weekday',
          operatingHours: '08:00-17:00',
          sensorStatus: 'running',
          scenarioLabel: 'SIMULATED: Automation Simulation OFF test',
        });
        const res = this.evaluateSmartAlerts({ overridePersistenceMinutes: minPersist, skipDeviceSync: true });
        const alertId = res.createdAlertIds[0] ?? null;
        // Switch action centre mode to automation_simulation for inspection
        const curSettings = this.alerts.getSettings();
        curSettings.actionCentreMode = 'automation_simulation';
        this.db.setState('smart_alert_settings', JSON.stringify(curSettings));
        const sim = this.simulateVirtualDevice({
          deviceId: 'dev-cls-fans',
          targetState: 'OFF',
          viewerId: activeViewer.id,
          linkedAlertId: alertId,
          targetHardware: 'virtual',
          note: 'Scenario 10: Simulated OFF action executed on Classroom 204 virtual ceiling fans (physical hardware disabled).',
        });
        const alert = alertId ? this.alerts.getAlertById(alertId, activeViewer.id) : null;
        return finish(
          '10. Simulated OFF Action',
          sim.device.status === 'OFF' && sim.event.physicalActuationOccurred === false && alert?.status === 'resolved',
          `Virtual device "${sim.device.deviceName}" switched ON → OFF (SIMULATED). Physical actuation: disabled (false).`,
          [
            `Audit log ID: ${sim.event.id} · physicalActuationOccurred = false.`,
            `Recorded SIMULATED SAVINGS: ${sim.event.simulatedSavingsAmount} kWh ($${sim.event.simulatedCostSavings.toFixed(2)}).`,
            'Action Centre switched to AUTOMATION SIMULATION MODE so you can review the device state and audit log.',
          ],
          alertId,
        );
      }

      default:
        throw new SmartAlertError(`Unknown smart alert test scenario: ${scenarioId}`, 400);
    }
  }

  evaluateModels(seed = 9091): ModelEvaluationReport {
    const report = runLabelledModelEvaluation(this.electricityForest, this.waterForest, seed);
    this.lastEvaluation = report;
    return report;
  }

  updateSensorConfig(zoneId: ZoneId, patch: Partial<SensorConfig>): SensorConfig {
    const updated = this.sensors.updateConfig(zoneId, patch);
    this.db.saveSensorConfigs(this.sensors.getConfigs());
    return updated;
  }

  getForecast(zoneId: ZoneId, resourceType: ResourceType, horizon: 1 | 6 | 24) {
    const readings = this.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    const cfg = this.sensors.getConfig(zoneId);
    const result = forecastZoneResource(readings, cfg, resourceType, horizon, this.dayTypeOverride);
    this.db.savePredictions(result.points);
    return result;
  }

  getEarlyWarnings() {
    const readings = this.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    return collectAllCampusEarlyWarnings(readings, this.sensors.getConfigs(), this.dayTypeOverride);
  }

  getMining(granularity: 'hourly' | 'daily' | 'weekly', zoneId: ZoneId | 'all', dayType: DayType | 'all', dataSource: 'simulation' | 'imported' | 'measured' | 'all', resourceType: ResourceType) {
    const anomalies = this.db.getAnomalies({ limit: 2000 });
    return buildDataMiningReport(this.db, anomalies, { granularity, zoneId, dayType, dataSource, resourceType });
  }
}
