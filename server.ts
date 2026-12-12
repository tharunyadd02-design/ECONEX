import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AnomalyDisposition,
  DataSource,
  DayType,
  LeakageStatus,
  ResourceType,
  ScenarioFaultType,
  SensorConfig,
  WhatIfInput,
  ZoneId,
} from './shared/types.ts';
import { AdminAuthError, ResourceControlAdminAuth } from './server/engine/admin_auth.ts';
import { previewCsvImport, runQualityAuditAndFlag, toCsvString } from './server/engine/data_processor.ts';
import { detectPossibleLeakages } from './server/engine/leakage_detection.ts';
import { ServerMqttBridge } from './server/engine/mqtt_bridge.ts';
import { ResourceControlEngine, ResourceControlError } from './server/engine/resource_control.ts';
import { SmartAlertError } from './server/engine/smart_alert_network.ts';
import { resolvePublicSupabaseConfig } from './server/engine/supabase_public_config.ts';
import { buildRedistributionPlan, buildSustainabilityReport, simulateWhatIfScenario } from './server/engine/sustainability.ts';
import { GreenCampusRuntime } from './server/runtime.ts';
import { ZONE_MAP } from './server/virtual_sensors/base_sensor.ts';
import { round2 } from './server/virtual_sensors/prng.ts';
import { ZONE_ORDER } from './server/virtual_sensors/sensor_manager.ts';

const VALID_ZONES = new Set<string>(ZONE_ORDER);
const VALID_RESOURCES = new Set<string>(['electricity', 'water']);
const VALID_DAY_TYPES = new Set<string>(['weekday', 'weekend', 'holiday', 'auto']);
const VALID_SOURCES = new Set<string>(['simulation', 'imported', 'measured', 'all']);
const VALID_DISPOSITIONS = new Set<string>(['open', 'reviewed', 'inspection_flagged', 'dismissed_expected']);
const VALID_LEAK_STATUS = new Set<string>(['open', 'inspection_scheduled', 'resolved']);
const VALID_FAULTS = new Set<string>([
  'none',
  'empty_room_hvac',
  'equipment_surge',
  'overnight_workstations',
  'compute_spike',
  'slow_drip_leak',
  'night_leak',
  'continuous_leak',
  'pipe_burst_leak',
  'shared_pipeline_leak',
  'valve_drip_leak',
  'exhaust_left_on',
  'kitchen_equipment_left_on',
  'unscheduled_event_load',
]);

function isZoneId(value: unknown): value is ZoneId {
  return typeof value === 'string' && VALID_ZONES.has(value);
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function filterReadingsByPeriod(
  runtime: GreenCampusRuntime,
  period: string,
  zoneId?: ZoneId | 'all',
) {
  const latestIso = runtime.simulationClock.toISOString();
  const latestMs = new Date(latestIso).getTime();
  let sinceIso: string | undefined;
  if (period === 'daily') sinceIso = new Date(latestMs - 24 * 3600_000).toISOString();
  else if (period === 'weekly') sinceIso = new Date(latestMs - 168 * 3600_000).toISOString();
  else if (period === 'monthly') sinceIso = new Date(latestMs - 720 * 3600_000).toISOString();
  return runtime.db.getReadings({
    zoneId: zoneId ?? 'all',
    includeDuplicates: false,
    sinceIso,
    order: 'ASC',
  });
}

async function startServer() {
  const app = express();
  const runtime = new GreenCampusRuntime();
  const adminAuth = new ResourceControlAdminAuth(runtime.db);
  const mqttBridge = new ServerMqttBridge(process.env, true);
  const resourceControl = new ResourceControlEngine(runtime.db, mqttBridge);
  const workspaceRoot = path.resolve(process.cwd());

  app.use(express.json({ limit: '4mb' }));

  // Basic local security headers (iframe-compatible)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      app: 'ECONEX',
      fullName: 'ECONEX – Intelligent Campus Resource & Sustainability System',
      tagline: 'Sense. Analyse. Predict. Sustain.',
      database: 'sqlite',
      offlineCapable: true,
      readings: runtime.db.getReadingCount(),
    });
  });

  app.get('/api/state', (_req, res) => {
    res.json(runtime.getSnapshot());
  });

  app.get('/api/readings', (req, res) => {
    const zoneRaw = String(req.query.zoneId ?? 'all');
    const zoneId: ZoneId | 'all' = isZoneId(zoneRaw) ? zoneRaw : 'all';
    const withBaseline = req.query.withBaseline === 'true';
    const limit = Math.floor(clampNum(req.query.limit, 1, 2000, 120));

    if (withBaseline) {
      res.json({ zoneId, timeline: runtime.getTimelineWithBaselines(zoneId, Math.min(168, limit)) });
      return;
    }

    const sourceRaw = String(req.query.dataSource ?? 'all');
    const dataSource = VALID_SOURCES.has(sourceRaw) ? (sourceRaw as DataSource | 'all') : 'all';
    const includeDuplicates = req.query.includeDuplicates === 'true';
    const rows = runtime.db.getReadings({
      zoneId,
      dataSource,
      includeDuplicates,
      limit,
      order: 'DESC',
    });
    res.json({ zoneId, count: rows.length, readings: rows });
  });

  app.post('/api/simulation/step', (req, res) => {
    const steps = Math.floor(clampNum(req.body?.steps, 1, 24, 1));
    const added = runtime.stepSimulation(steps);
    res.json({ addedCount: added.length, snapshot: runtime.getSnapshot() });
  });

  app.post('/api/simulation/config', (req, res) => {
    const body = req.body ?? {};
    if (typeof body.autoRunning === 'boolean') runtime.autoRunning = body.autoRunning;
    if (body.speedMultiplier !== undefined) {
      runtime.speedMultiplier = clampNum(body.speedMultiplier, 1, 10, 1);
    }
    if (body.samplingIntervalMinutes !== undefined) {
      const interval = Math.floor(clampNum(body.samplingIntervalMinutes, 5, 60, 60));
      runtime.samplingIntervalMinutes = interval;
      runtime.db.setState('sampling_interval_minutes', String(interval));
      for (const z of ZONE_ORDER) {
        runtime.sensors.updateConfig(z, { samplingIntervalMinutes: interval });
      }
      runtime.db.saveSensorConfigs(runtime.sensors.getConfigs());
    }
    if (typeof body.dayTypeOverride === 'string' && VALID_DAY_TYPES.has(body.dayTypeOverride)) {
      runtime.dayTypeOverride = body.dayTypeOverride as DayType | 'auto';
      runtime.db.setState('day_type_override', runtime.dayTypeOverride);
    }
    res.json(runtime.getSnapshot());
  });

  app.post('/api/simulation/scenario', (req, res) => {
    const preset = String(req.body?.preset ?? 'normal');
    const advanceHours = Math.floor(clampNum(req.body?.advanceHours, 0, 12, 3));
    const result = runtime.triggerScenarioPreset(preset, advanceHours);
    res.json({ ...result, snapshot: runtime.getSnapshot() });
  });

  app.post('/api/simulation/reseed', (req, res) => {
    const seed = Math.floor(clampNum(req.body?.seed, 1, 99999999, runtime.globalSeed));
    const hours = Math.floor(clampNum(req.body?.hours, 24, 336, 168));
    const includeDemoFaults = req.body?.includeDemoFaults !== false;
    runtime.reseed(seed, hours, includeDemoFaults);
    res.json({ seed, hours, includeDemoFaults, snapshot: runtime.getSnapshot() });
  });

  app.post('/api/sensors/bulk', (req, res) => {
    const action = String(req.body?.action ?? '');
    if (action === 'start_all') runtime.sensors.setAllStatus('running');
    else if (action === 'pause_all') runtime.sensors.setAllStatus('paused');
    else if (action === 'reset_all') runtime.sensors.resetAll(runtime.globalSeed);
    else if (action === 'clear_faults') runtime.sensors.clearAllFaults();
    else {
      res.status(400).json({ error: 'Invalid bulk sensor action.' });
      return;
    }
    runtime.db.saveSensorConfigs(runtime.sensors.getConfigs());
    res.json({ sensors: runtime.sensors.getConfigs(), snapshot: runtime.getSnapshot() });
  });

  app.patch('/api/sensors/:zoneId', (req, res) => {
    const { zoneId } = req.params;
    if (!isZoneId(zoneId)) {
      res.status(404).json({ error: 'Unknown campus zone.' });
      return;
    }
    const body = req.body ?? {};
    const cur = runtime.sensors.getConfig(zoneId);
    const patch: Partial<SensorConfig> = {};

    if (body.status === 'running' || body.status === 'paused') patch.status = body.status;
    if (body.operatingStartHour !== undefined) {
      patch.operatingStartHour = Math.floor(clampNum(body.operatingStartHour, 0, 22, cur.operatingStartHour));
    }
    if (body.operatingEndHour !== undefined) {
      const startRef = patch.operatingStartHour ?? cur.operatingStartHour;
      patch.operatingEndHour = Math.floor(clampNum(body.operatingEndHour, startRef + 1, 24, cur.operatingEndHour));
    }
    if (body.samplingIntervalMinutes !== undefined) {
      patch.samplingIntervalMinutes = Math.floor(clampNum(body.samplingIntervalMinutes, 5, 60, cur.samplingIntervalMinutes));
    }
    if (typeof body.dayTypeOverride === 'string' && VALID_DAY_TYPES.has(body.dayTypeOverride)) {
      patch.dayTypeOverride = body.dayTypeOverride as SensorConfig['dayTypeOverride'];
    }
    if (body.peakOccupancy !== undefined) {
      patch.peakOccupancy = Math.floor(clampNum(body.peakOccupancy, 5, 400, cur.peakOccupancy));
    }
    if (body.baseElectricityKwh !== undefined) {
      patch.baseElectricityKwh = round2(clampNum(body.baseElectricityKwh, 0.1, 30, cur.baseElectricityKwh));
    }
    if (body.baseWaterLitres !== undefined) {
      patch.baseWaterLitres = round2(clampNum(body.baseWaterLitres, 0, 100, cur.baseWaterLitres));
    }
    if (body.seed !== undefined) {
      patch.seed = Math.floor(clampNum(body.seed, 1, 99999999, cur.seed));
    }
    if (typeof body.activeFault === 'string' && VALID_FAULTS.has(body.activeFault)) {
      patch.activeFault = body.activeFault as ScenarioFaultType;
      patch.faultStartedAt = body.activeFault === 'none' ? null : runtime.simulationClock.toISOString();
    }

    const updated = runtime.updateSensorConfig(zoneId, patch);
    res.json({ sensor: updated, snapshot: runtime.getSnapshot() });
  });

  app.post('/api/sensors/:zoneId/reset', (req, res) => {
    const { zoneId } = req.params;
    if (!isZoneId(zoneId)) {
      res.status(404).json({ error: 'Unknown campus zone.' });
      return;
    }
    const updated = runtime.sensors.resetSensor(zoneId, runtime.globalSeed);
    runtime.db.saveSensorConfigs(runtime.sensors.getConfigs());
    res.json({ sensor: updated, snapshot: runtime.getSnapshot() });
  });

  app.post('/api/sensors/:zoneId/emit', (req, res) => {
    const { zoneId } = req.params;
    if (!isZoneId(zoneId)) {
      res.status(404).json({ error: 'Unknown campus zone.' });
      return;
    }
    const reading = runtime.emitSingleSensor(zoneId);
    res.json({ reading, snapshot: runtime.getSnapshot() });
  });

  app.get('/api/anomalies', (req, res) => {
    const zoneRaw = String(req.query.zoneId ?? 'all');
    const resRaw = String(req.query.resourceType ?? 'all');
    const severity = String(req.query.severity ?? 'all');
    const fingerprint = String(req.query.fingerprint ?? 'all');
    const disposition = String(req.query.disposition ?? 'all');
    const limit = Math.floor(clampNum(req.query.limit, 1, 1000, 250));

    const anomalies = runtime.db.getAnomalies({
      zoneId: isZoneId(zoneRaw) ? zoneRaw : 'all',
      resourceType: VALID_RESOURCES.has(resRaw) ? (resRaw as ResourceType) : 'all',
      severity,
      fingerprint,
      disposition,
      limit,
    });
    res.json({
      count: anomalies.length,
      models: runtime.db.getModelMetadata(),
      anomalies,
    });
  });

  app.patch('/api/anomalies/:id', (req, res) => {
    const id = String(req.params.id ?? '');
    const disposition = String(req.body?.disposition ?? '');
    const analystNote = typeof req.body?.analystNote === 'string' ? req.body.analystNote : '';
    if (!VALID_DISPOSITIONS.has(disposition)) {
      res.status(400).json({ error: 'Invalid anomaly disposition.' });
      return;
    }
    const ok = runtime.db.updateAnomalyDisposition(id, disposition as AnomalyDisposition, analystNote);
    if (!ok) {
      res.status(404).json({ error: 'Anomaly record not found.' });
      return;
    }
    res.json({ ok: true, id, disposition, analystNote });
  });

  app.post('/api/ml/retrain', (_req, res) => {
    runtime.retrainAll(true);
    res.json({
      models: runtime.db.getModelMetadata(),
      anomalyCount: runtime.db.getAnomalies({ limit: 2000 }).length,
      snapshot: runtime.getSnapshot(),
    });
  });

  app.get('/api/ml/models', (_req, res) => {
    res.json({
      models: runtime.db.getModelMetadata(),
      artifacts: runtime.electricityForest.listArtifactFiles(),
      lastEvaluation: runtime.lastEvaluation,
    });
  });

  app.post('/api/ml/evaluate', (req, res) => {
    const seed = Math.floor(clampNum(req.body?.seed, 1, 99999999, 9091));
    const report = runtime.evaluateModels(seed);
    res.json(report);
  });

  app.get('/api/predictions', (req, res) => {
    const zoneRaw = String(req.query.zoneId ?? 'canteen');
    const zoneId: ZoneId = isZoneId(zoneRaw) ? zoneRaw : 'canteen';
    const resRaw = String(req.query.resourceType ?? 'electricity');
    const resourceType: ResourceType = VALID_RESOURCES.has(resRaw) ? (resRaw as ResourceType) : 'electricity';
    const hNum = Number(req.query.horizon);
    const horizon: 1 | 6 | 24 = hNum === 1 || hNum === 24 ? hNum : 6;
    const forecast = runtime.getForecast(zoneId, resourceType, horizon);
    const campusWarnings = runtime.getEarlyWarnings();
    res.json({ forecast, campusWarnings });
  });

  app.get('/api/leakages', (_req, res) => {
    const readings = runtime.db.getReadings({ includeDuplicates: false, order: 'DESC', limit: 25 });
    const latestWaterByZone: Record<ZoneId, number> = {
      classroom: 0,
      lab: 0,
      washroom: 0,
      seminar: 0,
      canteen: 0,
    };
    const seen = new Set<ZoneId>();
    for (const r of readings) {
      if (!seen.has(r.zoneId)) {
        latestWaterByZone[r.zoneId] = r.waterLitres;
        seen.add(r.zoneId);
      }
    }
    const investigations = runtime.db.getLeakageInvestigations();
    res.json({
      investigations,
      latestWaterByZone,
      sharedTrunkTotalLph: round2(latestWaterByZone.washroom + latestWaterByZone.canteen),
    });
  });

  app.post('/api/leakages/scan', (_req, res) => {
    const readings = runtime.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    const detected = detectPossibleLeakages(readings);
    runtime.db.upsertLeakageInvestigations(detected);
    res.json({ scannedReadings: readings.length, investigations: runtime.db.getLeakageInvestigations() });
  });

  app.patch('/api/leakages/:id', (req, res) => {
    const id = String(req.params.id ?? '');
    const status = String(req.body?.status ?? '');
    const analystNote = typeof req.body?.analystNote === 'string' ? req.body.analystNote : '';
    if (!VALID_LEAK_STATUS.has(status)) {
      res.status(400).json({ error: 'Invalid investigation status.' });
      return;
    }
    const ok = runtime.db.updateLeakageStatus(id, status as LeakageStatus, analystNote);
    if (!ok) {
      res.status(404).json({ error: 'Investigation not found.' });
      return;
    }
    res.json({ ok: true, id, status, analystNote });
  });

  app.get('/api/mining', (req, res) => {
    const gRaw = String(req.query.granularity ?? 'hourly');
    const granularity: 'hourly' | 'daily' | 'weekly' = gRaw === 'daily' || gRaw === 'weekly' ? gRaw : 'hourly';
    const zoneRaw = String(req.query.zoneId ?? 'all');
    const zoneId: ZoneId | 'all' = isZoneId(zoneRaw) ? zoneRaw : 'all';
    const dayRaw = String(req.query.dayType ?? 'all');
    const dayType: DayType | 'all' = dayRaw === 'weekday' || dayRaw === 'weekend' || dayRaw === 'holiday' ? dayRaw : 'all';
    const srcRaw = String(req.query.dataSource ?? 'all');
    const dataSource: DataSource | 'all' = VALID_SOURCES.has(srcRaw) ? (srcRaw as DataSource | 'all') : 'all';
    const resRaw = String(req.query.resourceType ?? 'electricity');
    const resourceType: ResourceType = VALID_RESOURCES.has(resRaw) ? (resRaw as ResourceType) : 'electricity';

    res.json(runtime.getMining(granularity, zoneId, dayType, dataSource, resourceType));
  });

  app.post('/api/mining/run', (_req, res) => {
    const quality = runQualityAuditAndFlag(runtime.db);
    res.json({ quality });
  });

  app.post('/api/decision/what-if', (req, res) => {
    const b = req.body ?? {};
    const zoneRaw = String(b.zoneId ?? 'all');
    const startH = Math.floor(clampNum(b.operatingStartHour, 5, 20, 8));
    const endH = Math.floor(clampNum(b.operatingEndHour, startH + 1, 23, 18));
    const hRaw = Number(b.horizonDays);
    const input: WhatIfInput = {
      name: typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 80) : 'Proposed Policy',
      zoneId: isZoneId(zoneRaw) ? zoneRaw : 'all',
      operatingStartHour: startH,
      operatingEndHour: endH,
      occupancyScalePct: clampNum(b.occupancyScalePct, 40, 160, 100),
      idleHvacLightingReductionPct: clampNum(b.idleHvacLightingReductionPct, 0, 75, 45),
      overnightLabSleepPct: clampNum(b.overnightLabSleepPct, 0, 60, 40),
      waterFlowRestrictorPct: clampNum(b.waterFlowRestrictorPct, 0, 40, 18),
      electricityRatePerKwh: clampNum(b.electricityRatePerKwh, 0.01, 2.0, 0.14),
      waterRatePerKl: clampNum(b.waterRatePerKl, 0.1, 25.0, 1.85),
      emissionFactorKgPerKwh: clampNum(b.emissionFactorKgPerKwh, 0.02, 1.5, 0.42),
      horizonDays: hRaw === 1 || hRaw === 7 ? hRaw : 30,
    };
    const readings = runtime.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    const result = simulateWhatIfScenario(readings, runtime.sensors.getConfigs(), input);
    res.json(result);
  });

  app.get('/api/decision/scenarios', (_req, res) => {
    res.json({ scenarios: runtime.db.getDecisionScenarios() });
  });

  app.post('/api/decision/scenarios', (req, res) => {
    const b = req.body ?? {};
    const zoneRaw = String(b.zoneId ?? 'all');
    const startH = Math.floor(clampNum(b.operatingStartHour, 5, 20, 8));
    const endH = Math.floor(clampNum(b.operatingEndHour, startH + 1, 23, 18));
    const hRaw = Number(b.horizonDays);
    const input: WhatIfInput = {
      name: typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 80) : `Scenario ${new Date().toISOString().slice(11, 16)}`,
      zoneId: isZoneId(zoneRaw) ? zoneRaw : 'all',
      operatingStartHour: startH,
      operatingEndHour: endH,
      occupancyScalePct: clampNum(b.occupancyScalePct, 40, 160, 100),
      idleHvacLightingReductionPct: clampNum(b.idleHvacLightingReductionPct, 0, 75, 45),
      overnightLabSleepPct: clampNum(b.overnightLabSleepPct, 0, 60, 40),
      waterFlowRestrictorPct: clampNum(b.waterFlowRestrictorPct, 0, 40, 18),
      electricityRatePerKwh: clampNum(b.electricityRatePerKwh, 0.01, 2.0, 0.14),
      waterRatePerKl: clampNum(b.waterRatePerKl, 0.1, 25.0, 1.85),
      emissionFactorKgPerKwh: clampNum(b.emissionFactorKgPerKwh, 0.02, 1.5, 0.42),
      horizonDays: hRaw === 1 || hRaw === 7 ? hRaw : 30,
    };
    const readings = runtime.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    const result = simulateWhatIfScenario(readings, runtime.sensors.getConfigs(), input);
    const saved = {
      id: `scn_${Date.now()}`,
      name: input.name,
      zoneId: input.zoneId,
      horizonDays: input.horizonDays,
      savedElectricityKwh: result.savedElectricityKwh,
      savedWaterLitres: result.savedWaterLitres,
      estimatedCostSavings: result.estimatedCostSavings,
      estimatedCo2AvoidedKg: result.estimatedCo2AvoidedKg,
      inputJson: JSON.stringify(input),
      createdAt: new Date().toISOString(),
    };
    runtime.db.saveDecisionScenario(saved);
    res.status(201).json({ saved, scenarios: runtime.db.getDecisionScenarios() });
  });

  app.get('/api/decision/redistribution', (req, res) => {
    const rate = clampNum(req.query.electricityRate, 0.01, 2.0, 0.14);
    const readings = runtime.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    res.json(buildRedistributionPlan(readings, runtime.sensors.getConfigs(), rate));
  });

  app.get('/api/sustainability', (_req, res) => {
    const readings = runtime.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    const anomalies = runtime.db.getAnomalies({ limit: 2000 });
    const leakages = runtime.db.getLeakageInvestigations();
    const report = buildSustainabilityReport(readings, anomalies, leakages);
    res.json(report);
  });

  app.post('/api/import/preview', (req, res) => {
    const csvText = typeof req.body?.csvText === 'string' ? req.body.csvText : '';
    const dataSource: 'imported' | 'measured' = req.body?.dataSource === 'measured' ? 'measured' : 'imported';
    if (!csvText.trim()) {
      res.status(400).json({ error: 'CSV content is empty.' });
      return;
    }
    const existingKeys = runtime.db.getReadingKeysSet();
    const { preview } = previewCsvImport(csvText, existingKeys, dataSource);
    res.json(preview);
  });

  app.post('/api/import/commit', (req, res) => {
    const csvText = typeof req.body?.csvText === 'string' ? req.body.csvText : '';
    const dataSource: 'imported' | 'measured' = req.body?.dataSource === 'measured' ? 'measured' : 'imported';
    const retrainAfter = req.body?.retrainAfter !== false;
    if (!csvText.trim()) {
      res.status(400).json({ error: 'CSV content is empty.' });
      return;
    }
    const existingKeys = runtime.db.getReadingKeysSet();
    const { preview, validReadings } = previewCsvImport(csvText, existingKeys, dataSource);
    const inserted = runtime.db.insertReadings(validReadings);
    const prevRejected = Number(runtime.db.getState('csv_rejected_rows') ?? '0');
    runtime.db.setState('csv_rejected_rows', String(prevRejected + preview.invalidCount));

    if (inserted > 0) {
      runtime.db.enqueueSyncRecords(
        'sensor_readings',
        validReadings.slice(0, 200).map((r) => ({ id: r.id, payload: r })),
      );
      if (retrainAfter) {
        runtime.retrainAll(true);
      } else {
        runQualityAuditAndFlag(runtime.db);
        runtime.scoreRecentWindowAndLeakages();
      }
    }

    res.json({
      inserted,
      duplicatesSkipped: preview.duplicateCount,
      invalidRejected: preview.invalidCount,
      dataSource,
      retrained: inserted > 0 && retrainAfter,
      snapshot: runtime.getSnapshot(),
    });
  });

  app.get('/api/reports/summary', (req, res) => {
    const pRaw = String(req.query.period ?? 'weekly');
    const period: 'daily' | 'weekly' | 'monthly' | 'all' =
      pRaw === 'daily' || pRaw === 'monthly' || pRaw === 'all' ? pRaw : 'weekly';
    const readings = filterReadingsByPeriod(runtime, period, 'all');
    const minTs = readings.length > 0 ? readings[0].timestamp : runtime.simulationClock.toISOString();
    const allAnoms = runtime.db.getAnomalies({ limit: 2000 }).filter((a) => period === 'all' || a.timestamp >= minTs);
    const leakages = runtime.db.getLeakageInvestigations();
    const sustainability = buildSustainabilityReport(readings.length > 0 ? readings : runtime.db.getReadings({ limit: 200 }), allAnoms, leakages);

    const zoneSummary = ZONE_ORDER.map((zId) => {
      const rows = readings.filter((r) => r.zoneId === zId);
      const totalE = round2(rows.reduce((s, r) => s + r.electricityKwh, 0));
      const totalW = round2(rows.reduce((s, r) => s + r.waterLitres, 0));
      const occRows = rows.filter((r) => r.occupancy > 0);
      const occSum = occRows.reduce((s, r) => s + r.occupancy, 0);
      const score = sustainability.zoneScores.find((z) => z.zoneId === zId);
      return {
        zoneId: zId,
        zoneCode: ZONE_MAP[zId].code,
        zoneName: ZONE_MAP[zId].name,
        readingCount: rows.length,
        totalElectricityKwh: totalE,
        totalWaterLitres: totalW,
        kwhPerOccupant: occSum >= 5 ? Math.round((occRows.reduce((s, r) => s + r.electricityKwh, 0) / occSum) * 1000) / 1000 : null,
        litresPerOccupant: occSum >= 5 ? round2(occRows.reduce((s, r) => s + r.waterLitres, 0) / occSum) : null,
        anomalyCount: allAnoms.filter((a) => a.zoneId === zId).length,
        greenScore: score?.totalScore ?? 0,
      };
    });

    const provenance = {
      simulated: readings.filter((r) => r.dataSource === 'simulation').length,
      imported: readings.filter((r) => r.dataSource === 'imported').length,
      measured: readings.filter((r) => r.dataSource === 'measured').length,
    };

    res.json({
      generatedAt: new Date().toISOString(),
      period,
      windowStart: minTs,
      windowEnd: readings.length > 0 ? readings[readings.length - 1].timestamp : runtime.simulationClock.toISOString(),
      provenance,
      totals: {
        readings: readings.length,
        electricityKwh: round2(readings.reduce((s, r) => s + r.electricityKwh, 0)),
        waterLitres: round2(readings.reduce((s, r) => s + r.waterLitres, 0)),
        anomalies: allAnoms.length,
        leakageCases: leakages.length,
        estimatedExcessKwh: round2(allAnoms.filter((a) => a.resourceType === 'electricity').reduce((s, a) => s + a.estimatedExcessValue, 0)),
        estimatedExcessWaterLitres: round2(leakages.filter((l) => l.scope === 'zone').reduce((s, l) => s + l.estimatedWastedLitres, 0)),
      },
      zoneSummary,
      topAnomalies: allAnoms.slice(0, 25),
      leakages: leakages.slice(0, 15),
      models: runtime.db.getModelMetadata(),
      evaluation: runtime.lastEvaluation ?? runtime.evaluateModels(9091),
      sustainability,
      earlyWarnings: runtime.getEarlyWarnings(),
      conservationAnalytics: resourceControl.getAnalyticsSummary(period),
      provenanceNotice:
        'Every reading carries an explicit data_source tag (simulation, imported, or measured). Predicted values originate from local Ridge harmonic regression, and cost/resource savings distinguish non-certified estimates from measured post-action deltas.',
    });
  });

  app.get('/api/export/readings.csv', (req, res) => {
    const period = String(req.query.period ?? 'all');
    const zoneRaw = String(req.query.zoneId ?? 'all');
    const rows = filterReadingsByPeriod(runtime, period, isZoneId(zoneRaw) ? zoneRaw : 'all');
    const csv = toCsvString(
      [
        'id',
        'sensor_id',
        'zone_id',
        'timestamp',
        'occupancy',
        'electricity_kwh',
        'water_litres',
        'operating_status',
        'day_type',
        'operating_hours',
        'sensor_status',
        'data_source',
        'scenario_label',
        'is_outlier_flag',
      ],
      rows.map((r) => [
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
        r.dataSource.toUpperCase(),
        r.scenarioLabel,
        r.isOutlierFlag ? 'true' : 'false',
      ]),
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="econex_readings_${period}.csv"`);
    res.send(csv);
  });

  app.get('/api/export/anomalies.csv', (_req, res) => {
    const rows = runtime.db.getAnomalies({ limit: 2000 });
    const csv = toCsvString(
      [
        'id',
        'timestamp',
        'zone_id',
        'zone_name',
        'sensor_id',
        'resource_type',
        'observed_value',
        'expected_value',
        'unit',
        'deviation_percent',
        'anomaly_score',
        'severity',
        'detection_method',
        'model_version',
        'waste_fingerprint',
        'occupancy',
        'operating_status',
        'data_source',
        'disposition',
        'evidence',
        'hypotheses',
        'recommended_action',
      ],
      rows.map((a) => [
        a.id,
        a.timestamp,
        a.zoneId,
        a.zoneName,
        a.sensorId,
        a.resourceType,
        a.observedValue,
        a.expectedValue,
        a.unit,
        a.deviationPercent,
        a.anomalyScore,
        a.severity,
        a.detectionMethod,
        a.modelVersion,
        a.wasteFingerprint,
        a.occupancy,
        a.operatingStatus,
        a.dataSource.toUpperCase(),
        a.disposition,
        a.evidence.join(' | '),
        a.hypotheses.join(' | '),
        a.recommendedAction,
      ]),
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="econex_anomalies.csv"');
    res.send(csv);
  });

  app.get('/api/export/zone-comparison.csv', (req, res) => {
    const period = String(req.query.period ?? 'weekly');
    const readings = filterReadingsByPeriod(runtime, period, 'all');
    const anoms = runtime.db.getAnomalies({ limit: 2000 });
    const leaks = runtime.db.getLeakageInvestigations();
    const sust = buildSustainabilityReport(readings, anoms, leaks);
    const csv = toCsvString(
      ['zone_code', 'zone_id', 'zone_name', 'readings', 'simulated_rows', 'imported_rows', 'measured_rows', 'total_electricity_kwh', 'total_water_litres', 'green_score_estimated', 'essential_service_compliant'],
      ZONE_ORDER.map((zId) => {
        const sub = readings.filter((r) => r.zoneId === zId);
        const sc = sust.zoneScores.find((z) => z.zoneId === zId);
        return [
          ZONE_MAP[zId].code,
          zId,
          ZONE_MAP[zId].name,
          sub.length,
          sub.filter((r) => r.dataSource === 'simulation').length,
          sub.filter((r) => r.dataSource === 'imported').length,
          sub.filter((r) => r.dataSource === 'measured').length,
          round2(sub.reduce((s, r) => s + r.electricityKwh, 0)),
          round2(sub.reduce((s, r) => s + r.waterLitres, 0)),
          sc?.totalScore ?? 0,
          sc?.essentialServiceCompliant ? 'yes' : 'no',
        ];
      }),
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="econex_zone_comparison_${period}.csv"`);
    res.send(csv);
  });

  app.get('/api/export/sustainability.csv', (_req, res) => {
    const readings = runtime.db.getReadings({ includeDuplicates: false, order: 'ASC' });
    const sust = buildSustainabilityReport(readings, runtime.db.getAnomalies({ limit: 2000 }), runtime.db.getLeakageInvestigations());
    const csv = toCsvString(
      ['sdg_goal', 'title', 'metric_label', 'metric_value', 'source_classification', 'detected_problem', 'recommended_action', 'estimated_improvement', 'certification_note'],
      sust.sdgs.map((s) => [
        `SDG ${s.goalNumber}`,
        s.title,
        s.metricLabel,
        s.metricValue,
        s.metricSource,
        s.detectedProblem,
        s.recommendedAction,
        s.estimatedImprovement,
        'Educational estimate only — not official UN certification',
      ]),
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="econex_sustainability_sdg.csv"');
    res.send(csv);
  });

  app.get('/api/export/sample-template.csv', (_req, res) => {
    const samplePath = path.resolve(workspaceRoot, 'data/sample_data/sample_campus_readings.csv');
    if (samplePath.startsWith(workspaceRoot + path.sep) && fs.existsSync(samplePath)) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="sample_campus_readings.csv"');
      res.send(fs.readFileSync(samplePath, 'utf8'));
      return;
    }
    res.status(404).json({ error: 'Sample CSV template not found.' });
  });

  app.get('/api/export/supabase-schema.sql', (_req, res) => {
    const schemaPath = path.resolve(workspaceRoot, 'data/supabase_schema.sql');
    if (schemaPath.startsWith(workspaceRoot + path.sep) && fs.existsSync(schemaPath)) {
      res.setHeader('Content-Type', 'text/sql; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="supabase_schema.sql"');
      res.send(fs.readFileSync(schemaPath, 'utf8'));
      return;
    }
    res.status(404).json({ error: 'SQL schema file not found.' });
  });

  app.get('/api/supabase/public-config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(resolvePublicSupabaseConfig(process.env));
  });

  app.get('/api/sync/status', (_req, res) => {
    res.json(runtime.sync.getStatus(runtime.db, runtime.electricityForest));
  });

  app.post('/api/sync/check', async (_req, res) => {
    const check = await runtime.sync.checkAvailability();
    res.json({ check, status: runtime.sync.getStatus(runtime.db, runtime.electricityForest) });
  });

  app.post('/api/sync/queue', (_req, res) => {
    const queued = runtime.sync.queueApprovedRecords(runtime.db);
    res.json({ queued, status: runtime.sync.getStatus(runtime.db, runtime.electricityForest) });
  });

  app.post('/api/sync/run', async (_req, res) => {
    const result = await runtime.sync.syncQueuedBatch(runtime.db);
    res.json({ result, status: runtime.sync.getStatus(runtime.db, runtime.electricityForest) });
  });

  // ==========================================================================
  // ECONEX Smart Alert & Action Network Endpoints
  // ==========================================================================
  const getViewerId = (req: express.Request): string => {
    const raw = req.header('x-econex-viewer-id') ?? req.query.viewerId ?? 'usr-admin-01';
    return String(raw).trim().slice(0, 64) || 'usr-admin-01';
  };

  const getBodyObj = (req: express.Request): Record<string, unknown> =>
    req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

  const handleAlertError = (res: express.Response, err: unknown) => {
    if (err instanceof SmartAlertError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Unable to process smart alert operation.' });
  };

  app.get('/api/alerts/dashboard', (req, res) => {
    try {
      res.json(runtime.getSmartAlertDashboard(getViewerId(req)));
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.get('/api/alerts/:id', (req, res) => {
    try {
      const alert = runtime.alerts.getAlertById(String(req.params.id), getViewerId(req));
      if (!alert) {
        res.status(404).json({ error: 'Smart alert not found.' });
        return;
      }
      res.json({ alert });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/alerts/evaluate', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const outcome = runtime.evaluateSmartAlerts();
      res.json({
        outcome,
        dashboard: runtime.getSmartAlertDashboard(viewerId),
        snapshot: runtime.getSnapshot(),
      });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/alerts/escalate', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const forceImmediate = Boolean(body.forceImmediate);
      if (forceImmediate) {
        const viewer = runtime.alerts.resolveRawRecipient(viewerId);
        if (viewer.role !== 'administrator') {
          throw new SmartAlertError('Only an Administrator can force immediate escalation of active alerts.', 403);
        }
      }
      const escalatedAlertIds = runtime.alerts.checkEscalations(runtime.simulationClock.toISOString(), forceImmediate);
      res.json({
        escalatedAlertIds,
        dashboard: runtime.getSmartAlertDashboard(viewerId),
        snapshot: runtime.getSnapshot(),
      });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/alerts/:id/acknowledge', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const alert = runtime.alerts.acknowledgeAlert(
        String(req.params.id),
        viewerId,
        String(body.note ?? ''),
        runtime.simulationClock.toISOString(),
      );
      res.json({ alert, dashboard: runtime.getSmartAlertDashboard(viewerId), snapshot: runtime.getSnapshot() });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/alerts/:id/action', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const markDevicesOff = Boolean(body.markDevicesOff);
      const alert = runtime.alerts.reportAction(
        String(req.params.id),
        viewerId,
        String(body.note ?? ''),
        runtime.simulationClock.toISOString(),
        markDevicesOff,
      );
      res.json({ alert, dashboard: runtime.getSmartAlertDashboard(viewerId), snapshot: runtime.getSnapshot() });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/alerts/:id/verify', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const mode = body.mode === 'manual' ? 'manual' : 'sensor';
      const autoResolve = Boolean(body.autoResolve);
      const existing = runtime.alerts.getAlertById(String(req.params.id), viewerId);
      if (!existing) {
        res.status(404).json({ error: 'Smart alert not found.' });
        return;
      }
      const latest = runtime.getLatestByZone()[existing.zoneId];
      const result = runtime.alerts.verifyAlert(
        existing.alertId,
        viewerId,
        mode,
        String(body.note ?? ''),
        latest,
        runtime.simulationClock.toISOString(),
        autoResolve,
      );
      res.json({
        ...result,
        dashboard: runtime.getSmartAlertDashboard(viewerId),
        snapshot: runtime.getSnapshot(),
      });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/alerts/:id/resolve', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const alert = runtime.alerts.resolveAlert(
        String(req.params.id),
        viewerId,
        String(body.note ?? ''),
        runtime.simulationClock.toISOString(),
      );
      res.json({ alert, dashboard: runtime.getSmartAlertDashboard(viewerId), snapshot: runtime.getSnapshot() });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/alerts/:id/browser-delivery', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const result = runtime.alerts.recordBrowserDelivery(String(req.params.id), viewerId, Boolean(body.shown));
      res.json(result);
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/notifications/:id/read', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      runtime.alerts.markDeliveryRead(String(req.params.id), viewerId);
      res.json({ dashboard: runtime.getSmartAlertDashboard(viewerId) });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/notifications/read-all', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const updated = runtime.alerts.markAllDeliveriesRead(viewerId);
      res.json({ updated, dashboard: runtime.getSmartAlertDashboard(viewerId) });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/notifications/flush-queue', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const result = runtime.alerts.flushOfflineQueue(
        runtime.simulationClock.toISOString(),
        Boolean(body.disableOfflineMode),
      );
      res.json({ ...result, dashboard: runtime.getSmartAlertDashboard(viewerId) });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.patch('/api/alerts/settings', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const settings = runtime.alerts.updateSettings(getBodyObj(req), viewerId, false);
      res.json({ settings, dashboard: runtime.getSmartAlertDashboard(viewerId) });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.patch('/api/alerts/routing-rules/:id', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const rule = runtime.alerts.updateRoutingRule(
        String(req.params.id),
        {
          enabled: body.enabled !== undefined ? Boolean(body.enabled) : undefined,
          targetRoles: Array.isArray(body.targetRoles) ? body.targetRoles.map(String) as never : undefined,
          escalationRoles: Array.isArray(body.escalationRoles) ? body.escalationRoles.map(String) as never : undefined,
        },
        viewerId,
      );
      res.json({ rule, dashboard: runtime.getSmartAlertDashboard(viewerId) });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/alerts/recipients', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const recipient = runtime.alerts.addRecipient(
        {
          fullName: String(body.fullName ?? ''),
          role: String(body.role ?? '') as never,
          building: String(body.building ?? ''),
          floor: String(body.floor ?? ''),
          assignedZones: Array.isArray(body.assignedZones) ? (body.assignedZones.map(String) as ZoneId[]) : [],
          responsibility: String(body.responsibility ?? ''),
          available: body.available !== false,
          nearbyZone: body.nearbyZone ? (String(body.nearbyZone) as ZoneId) : null,
          privateEmail: String(body.privateEmail ?? ''),
          privatePhone: String(body.privatePhone ?? ''),
        },
        viewerId,
      );
      res.status(201).json({ recipient, dashboard: runtime.getSmartAlertDashboard(viewerId) });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/alerts/recipients/restore-all', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const viewer = runtime.alerts.resolveRawRecipient(viewerId);
      if (viewer.role !== 'administrator') {
        throw new SmartAlertError('Only an Administrator can bulk-restore recipient availability.', 403);
      }
      runtime.alerts.restoreAllRecipientsAvailable();
      res.json({ dashboard: runtime.getSmartAlertDashboard(viewerId) });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.patch('/api/alerts/recipients/:id', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const recipient = runtime.alerts.updateRecipient(
        String(req.params.id),
        {
          available: body.available !== undefined ? Boolean(body.available) : undefined,
          assignedZones: Array.isArray(body.assignedZones) ? (body.assignedZones.map(String) as ZoneId[]) : undefined,
          nearbyZone: body.nearbyZone !== undefined ? (body.nearbyZone ? (String(body.nearbyZone) as ZoneId) : null) : undefined,
          responsibility: body.responsibility !== undefined ? String(body.responsibility) : undefined,
        },
        viewerId,
      );
      res.json({ recipient, dashboard: runtime.getSmartAlertDashboard(viewerId) });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/action-centre/mode', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const settings = runtime.alerts.updateSettings(
        { actionCentreMode: String(body.mode ?? 'monitoring') as never },
        viewerId,
        true,
      );
      res.json({ settings, dashboard: runtime.getSmartAlertDashboard(viewerId) });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/action-centre/devices/:deviceId/simulate', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const targetState = body.targetState === 'ON' ? 'ON' : 'OFF';
      const result = runtime.simulateVirtualDevice({
        deviceId: String(req.params.deviceId),
        targetState,
        viewerId,
        linkedAlertId: body.linkedAlertId ? String(body.linkedAlertId) : null,
        targetHardware: body.targetHardware ? String(body.targetHardware) : 'virtual',
        note: body.note ? String(body.note) : undefined,
      });
      res.json({
        ...result,
        dashboard: runtime.getSmartAlertDashboard(viewerId),
        snapshot: runtime.getSnapshot(),
      });
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.post('/api/alerts/scenarios/run', (req, res) => {
    try {
      const viewerId = getViewerId(req);
      const body = getBodyObj(req);
      const scenarioId = String(body.scenarioId ?? '').trim();
      const result = runtime.runSmartAlertScenario(scenarioId, viewerId);
      res.json(result);
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  app.get('/api/export/smart-alerts.csv', (req, res) => {
    try {
      const rows = runtime.alerts.getAllAlertsForExport(getViewerId(req));
      const csv = toCsvString(
        [
          'alert_id',
          'timestamp',
          'zone_id',
          'room_id',
          'sensor_id',
          'resource_type',
          'severity',
          'status',
          'anomaly_score',
          'detection_reason',
          'recommended_action',
          'recipient_role',
          'recipient_id',
          'acknowledgement_status',
          'action_status',
          'verification_status',
          'data_source',
          'savings_amount',
          'savings_unit',
          'savings_classification',
          'duplicates_suppressed',
        ],
        rows.map((a) => [
          a.alertId,
          a.timestamp,
          a.zoneId,
          a.roomId,
          a.sensorId,
          a.resourceType,
          a.severity,
          a.status,
          a.anomalyScore,
          a.detectionReason,
          a.recommendedAction,
          a.recipientRole,
          a.recipientId ?? '',
          a.acknowledgementStatus,
          a.actionStatus,
          a.verificationStatus,
          a.dataSource.toUpperCase(),
          a.estimatedSavings.amount,
          a.estimatedSavings.unit,
          a.estimatedSavings.classificationLabel,
          a.duplicateSuppressedCount,
        ]),
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="econex_smart_alerts.csv"');
      res.send(csv);
    } catch (err) {
      handleAlertError(res, err);
    }
  });

  // ── Intelligent Resource Control & Bidirectional MQTT Actuator Routes ──────
  const handleResourceControlError = (res: express.Response, err: unknown) => {
    if (err instanceof AdminAuthError || err instanceof ResourceControlError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'Unexpected resource control error.' });
  };

  const getRcPeriod = (raw: unknown): 'daily' | 'weekly' | 'monthly' | 'all' => {
    const val = String(raw ?? 'all');
    if (val === 'daily' || val === 'weekly' || val === 'monthly' || val === 'all') return val;
    return 'all';
  };

  const getClientIpKey = (req: express.Request): string => {
    const forwarded = req.header('x-forwarded-for');
    if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
      return forwarded.split(',')[0].trim().slice(0, 64);
    }
    return String(req.socket.remoteAddress ?? 'local').slice(0, 64);
  };

  app.get('/api/resource-control/state', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const auth = adminAuth.getStatus(req.header('authorization'));
    res.json(resourceControl.getSnapshot(auth, getRcPeriod(req.query.period)));
  });

  app.get('/api/resource-control/analytics', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(resourceControl.getAnalyticsSummary(getRcPeriod(req.query.period)));
  });

  app.get('/api/resource-control/auth/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(adminAuth.getStatus(req.header('authorization')));
  });

  app.post('/api/resource-control/auth/setup', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const actorLabel = typeof body.actorLabel === 'string' ? body.actorLabel : 'Campus Administrator';
      const session = adminAuth.setupFirstAdmin(body.passcode, actorLabel);
      res.status(201).json(session);
    } catch (err) {
      handleResourceControlError(res, err);
    }
  });

  app.post('/api/resource-control/auth/login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const actorLabel = typeof body.actorLabel === 'string' ? body.actorLabel : 'Campus Administrator';
      const session = adminAuth.login(body.passcode, getClientIpKey(req), actorLabel);
      res.json(session);
    } catch (err) {
      handleResourceControlError(res, err);
    }
  });

  app.post('/api/resource-control/auth/logout', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    adminAuth.revokeToken(req.header('authorization'));
    res.json({ status: adminAuth.getStatus(undefined) });
  });

  app.post('/api/resource-control/master', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const session = adminAuth.requireAuth(req.header('authorization'));
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const operatingMode =
        body.operatingMode === 'MANUAL' || body.operatingMode === 'AUTOMATIC' || body.operatingMode === 'SAFE'
          ? body.operatingMode
          : undefined;
      const initiatedBy = body.emergency === true ? 'EMERGENCY' : 'MANUAL';
      const result = await resourceControl.setMasterControl({
        masterAutomationEnabled: typeof body.masterAutomationEnabled === 'boolean' ? body.masterAutomationEnabled : undefined,
        operatingMode,
        initiatedBy,
        actorLabel: session.actorLabel,
      });
      const failedCount = result.dispatches.filter((d) => !d.ok).length;
      const auth = adminAuth.getStatus(req.header('authorization'));
      res.json({
        dispatches: result.dispatches,
        warning:
          failedCount > 0
            ? `${failedCount} safe-state command(s) could not be sent over MQTT. Confirmed actuator states were not changed.`
            : null,
        snapshot: resourceControl.getSnapshot(auth),
      });
    } catch (err) {
      handleResourceControlError(res, err);
    }
  });

  app.patch('/api/resource-control/zones/:zoneId/config', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      adminAuth.requireAuth(req.header('authorization'));
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const zone = await resourceControl.updateZoneConfig(req.params.zoneId, {
        autoElectricityEnabled: typeof body.autoElectricityEnabled === 'boolean' ? body.autoElectricityEnabled : undefined,
        autoWaterEnabled: typeof body.autoWaterEnabled === 'boolean' ? body.autoWaterEnabled : undefined,
        authorizedElecOverride: typeof body.authorizedElecOverride === 'boolean' ? body.authorizedElecOverride : undefined,
        authorizedWaterUse: typeof body.authorizedWaterUse === 'boolean' ? body.authorizedWaterUse : undefined,
        elecMinThresholdKwh: body.elecMinThresholdKwh !== undefined ? Number(body.elecMinThresholdKwh) : undefined,
        elecGraceSeconds: body.elecGraceSeconds !== undefined ? Number(body.elecGraceSeconds) : undefined,
        restorePolicy:
          body.restorePolicy === 'none' || body.restorePolicy === 'lights_only' || body.restorePolicy === 'previous_auto'
            ? body.restorePolicy
            : undefined,
        waterLeakThresholdLpm: body.waterLeakThresholdLpm !== undefined ? Number(body.waterLeakThresholdLpm) : undefined,
        waterGraceSeconds: body.waterGraceSeconds !== undefined ? Number(body.waterGraceSeconds) : undefined,
        safeLightState: body.safeLightState === 'ON' || body.safeLightState === 'OFF' ? body.safeLightState : undefined,
        safeFanState: body.safeFanState === 'ON' || body.safeFanState === 'OFF' ? body.safeFanState : undefined,
        safeValveState: body.safeValveState === 'OPEN' || body.safeValveState === 'CLOSED' ? body.safeValveState : undefined,
      });
      const auth = adminAuth.getStatus(req.header('authorization'));
      res.json({ zone, snapshot: resourceControl.getSnapshot(auth) });
    } catch (err) {
      handleResourceControlError(res, err);
    }
  });

  app.post('/api/resource-control/zones/:zoneId/command', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const session = adminAuth.requireAuth(req.header('authorization'));
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const actuator = body.actuator;
      const command = body.command;
      if (actuator !== 'light' && actuator !== 'fan' && actuator !== 'valve') {
        throw new ResourceControlError('Actuator must be light, fan, or valve.', 400);
      }
      if (command !== 'ON' && command !== 'OFF' && command !== 'OPEN' && command !== 'CLOSE') {
        throw new ResourceControlError('Command must be ON, OFF, OPEN, or CLOSE.', 400);
      }
      const initiatedBy = body.initiatedBy === 'EMERGENCY' ? 'EMERGENCY' : 'MANUAL';
      const reason =
        typeof body.reason === 'string' && body.reason.trim().length > 0
          ? body.reason.trim().slice(0, 240)
          : `${initiatedBy} ${actuator} ${command} requested from Live Virtual Campus.`;

      const outcome = await resourceControl.dispatchCommand({
        zoneId: req.params.zoneId as ZoneId,
        actuator,
        command,
        initiatedBy,
        actorLabel: session.actorLabel,
        reason,
      });
      const auth = adminAuth.getStatus(req.header('authorization'));
      const snapshot = resourceControl.getSnapshot(auth);

      if (!outcome.ok) {
        res.status(503).json({
          ok: false,
          error: outcome.error,
          command: outcome.command,
          snapshot,
        });
        return;
      }

      res.status(202).json({
        ok: true,
        command: outcome.command,
        message: 'Command published via MQTT. Waiting for ESP32 acknowledgement before updating confirmed state.',
        snapshot,
      });
    } catch (err) {
      handleResourceControlError(res, err);
    }
  });

  app.post('/api/resource-control/zones/:zoneId/release-override', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      adminAuth.requireAuth(req.header('authorization'));
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const target =
        body.actuator === 'light' || body.actuator === 'fan' || body.actuator === 'valve' || body.actuator === 'all'
          ? body.actuator
          : 'all';
      const zone = resourceControl.releaseOverride(req.params.zoneId, target);
      const auth = adminAuth.getStatus(req.header('authorization'));
      res.json({ zone, snapshot: resourceControl.getSnapshot(auth) });
    } catch (err) {
      handleResourceControlError(res, err);
    }
  });

  app.post('/api/resource-control/evaluate', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      adminAuth.requireAuth(req.header('authorization'));
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      let inputs: Array<{
        zoneId: ZoneId;
        occupancy: number | null;
        electricityKwh: number | null;
        waterFlowLpm: number | null;
        sourceLabel?: string | null;
        recordedAt?: string | null;
      }> = [];

      if (Array.isArray(body.zones) && body.zones.length > 0 && body.zones.length <= 5) {
        inputs = body.zones
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .filter((item) => isZoneId(item.zoneId))
          .map((item) => ({
            zoneId: item.zoneId as ZoneId,
            occupancy: item.occupancy === null || item.occupancy === undefined ? null : Number(item.occupancy),
            electricityKwh: item.electricityKwh === null || item.electricityKwh === undefined ? null : Number(item.electricityKwh),
            waterFlowLpm: item.waterFlowLpm === null || item.waterFlowLpm === undefined ? null : Number(item.waterFlowLpm),
            sourceLabel: typeof item.sourceLabel === 'string' ? item.sourceLabel.slice(0, 48) : 'SIMULATED',
            recordedAt: typeof item.recordedAt === 'string' ? item.recordedAt.slice(0, 48) : null,
          }));
      } else {
        const campusSnap = runtime.getSnapshot();
        inputs = campusSnap.zones.map((z) => {
          const latest = campusSnap.latestByZone[z.zoneId];
          return {
            zoneId: z.zoneId,
            occupancy: latest ? latest.occupancy : null,
            electricityKwh: latest ? latest.electricityKwh : null,
            // Convert local hourly virtual-sensor litres to approximate L/min when evaluating SQLite snapshot
            waterFlowLpm: latest ? Math.round((latest.waterLitres / 60) * 1000) / 1000 : null,
            sourceLabel: 'LOCAL_SQLITE_SIMULATED',
            recordedAt: latest?.timestamp ?? null,
          };
        });
      }

      const result = await resourceControl.evaluateTelemetry(inputs);
      const failedCount = result.dispatches.filter((d) => !d.ok).length;
      const auth = adminAuth.getStatus(req.header('authorization'));
      res.json({
        evaluatedZones: inputs.length,
        dispatches: result.dispatches,
        warning:
          failedCount > 0
            ? `${failedCount} automated command(s) could not be sent over MQTT. Confirmed actuator states were not changed.`
            : null,
        snapshot: resourceControl.getSnapshot(auth),
      });
    } catch (err) {
      handleResourceControlError(res, err);
    }
  });

  app.post('/api/resource-control/alerts/:alertId/resolve', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      adminAuth.requireAuth(req.header('authorization'));
      resourceControl.resolveAlertById(String(req.params.alertId).slice(0, 80));
      const auth = adminAuth.getStatus(req.header('authorization'));
      res.json({ snapshot: resourceControl.getSnapshot(auth) });
    } catch (err) {
      handleResourceControlError(res, err);
    }
  });

  const isProduction = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(workspaceRoot, 'dist');

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT ?? '3000');
  app.listen(port, '0.0.0.0', () => {
    console.log(`ECONEX – Intelligent Campus Resource & Sustainability System running on http://localhost:${port} (SQLite: data/campus.db)`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ECONEX server:', err);
  process.exit(1);
});
