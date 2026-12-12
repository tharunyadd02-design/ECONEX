import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { previewCsvImport } from '../server/engine/data_processor.ts';
import { simulateWhatIfScenario, buildSustainabilityReport } from '../server/engine/sustainability.ts';
import { GreenCampusRuntime } from '../server/runtime.ts';

test('GreenCampusRuntime boots offline, trains separate Isolation Forests, and scores anomalies', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    const snap = runtime.getSnapshot();
    assert.equal(snap.operatingMode, 'OFFLINE LOCAL MODE');
    assert.equal(snap.zones.length, 5);
    assert.equal(snap.sensors.length, 5);
    assert.equal(snap.totalReadings, 168 * 5);
    assert.equal(snap.provenanceCounts.simulation, 840);
    assert.equal(snap.provenanceCounts.imported, 0);

    const elecModel = snap.models.find((m) => m.resourceType === 'electricity');
    const waterModel = snap.models.find((m) => m.resourceType === 'water');
    assert.ok(elecModel && elecModel.algorithm === 'isolation_forest');
    assert.ok(waterModel && waterModel.algorithm === 'isolation_forest');
    assert.ok(snap.activeAnomaliesCount > 0, 'Expected seeded simulated faults to be detected');
    assert.ok(snap.activeLeakagesCount > 0, 'Expected washroom seeded leakage streak to be flagged');
    assert.equal(snap.activeLeakages[0].label, 'SIMULATED LEAKAGE SCENARIO');
  } finally {
    runtime.db.close();
  }
});

test('Shared-pipeline MAIN-W2 scenario creates correlated Washroom + Canteen leakage investigation', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    runtime.triggerScenarioPreset('shared_pipeline_leak', 4);
    const leaks = runtime.db.getLeakageInvestigations();
    const shared = leaks.find((l) => l.scope === 'shared_pipeline');
    assert.ok(shared, 'Expected shared_pipeline investigation on MAIN-W2');
    assert.deepEqual(shared.affectedZones, ['washroom', 'canteen']);
    assert.ok(shared.estimatedWastedLitres > 150);
  } finally {
    runtime.db.close();
  }
});

test('Labelled synthetic evaluation returns non-fabricated confusion matrices with strong F1', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    const ev = runtime.evaluateModels(9091);
    assert.equal(ev.electricity.evaluationSampleCount, 360);
    assert.equal(ev.water.evaluationSampleCount, 360);
    assert.ok(ev.electricity.truePositives > 0);
    assert.ok(ev.water.truePositives > 0);
    assert.ok(ev.electricity.f1Score >= 0.7, `Expected electricity F1 >= 0.7, got ${ev.electricity.f1Score}`);
    assert.ok(ev.water.f1Score >= 0.7, `Expected water F1 >= 0.7, got ${ev.water.f1Score}`);
    assert.ok(ev.limitations.length >= 3);
  } finally {
    runtime.db.close();
  }
});

test('Preliminary statistical fallback triggers when fewer than 120 training readings exist', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    runtime.db.clearAllOperationalData();
    const few = runtime.sensors.generateInitialHistory(new Date('2026-04-15T06:00:00Z'), 12, 202604, false);
    runtime.db.insertReadings(few); // 60 readings < 120 minimum
    runtime.retrainAll(true);
    const models = runtime.db.getModelMetadata();
    assert.equal(models[0].algorithm, 'preliminary_statistical_fallback');
    assert.equal(models[1].algorithm, 'preliminary_statistical_fallback');
  } finally {
    runtime.db.close();
  }
});

test('Sample CSV preview validates valid rows, flags duplicates, and rejects invalid rows', () => {
  const csvPath = path.resolve(process.cwd(), 'data/sample_data/sample_campus_readings.csv');
  const csvText = fs.readFileSync(csvPath, 'utf8');
  const { preview, validReadings } = previewCsvImport(csvText, new Set(), 'imported');
  assert.equal(preview.validCount, 10);
  assert.equal(preview.duplicateCount, 1);
  assert.equal(preview.invalidCount, 1);
  assert.ok(validReadings.every((r) => r.dataSource === 'imported'));
});

test('What-If simulator and Green Zone Score preserve essential-service adequacy floors', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    const readings = runtime.db.getReadings({ includeDuplicates: false });
    const configs = runtime.sensors.getConfigs();
    const result = simulateWhatIfScenario(readings, configs, {
      name: 'Test Setback',
      zoneId: 'all',
      operatingStartHour: 8,
      operatingEndHour: 17,
      occupancyScalePct: 100,
      idleHvacLightingReductionPct: 60,
      overnightLabSleepPct: 50,
      waterFlowRestrictorPct: 25,
      electricityRatePerKwh: 0.14,
      waterRatePerKl: 1.85,
      emissionFactorKgPerKwh: 0.42,
      horizonDays: 30,
    });
    assert.ok(result.savedElectricityKwh > 0);
    assert.ok(result.savedWaterLitres > 0);
    assert.equal(result.hourlyComparison.length, 24);

    // Artificially starving washroom water during occupied hours must mark non-compliant & cap score <= 62
    const starved = readings.map((r) => (r.zoneId === 'washroom' && r.occupancy > 0 ? { ...r, waterLitres: 1.0 } : r));
    const sust = buildSustainabilityReport(starved, [], []);
    const wash = sust.zoneScores.find((z) => z.zoneId === 'washroom')!;
    assert.equal(wash.essentialServiceCompliant, false);
    assert.ok(wash.totalScore <= 62);
  } finally {
    runtime.db.close();
  }
});
