import type {
  EvaluationSampleResult,
  ModelEvaluationReport,
  ResourceEvaluationMetrics,
  ResourceType,
  ScenarioFaultType,
  SensorReading,
  ZoneId,
} from '../../shared/types.ts';
import { buildEngineeredRows } from '../engine/feature_engineering.ts';
import { round2 } from '../virtual_sensors/prng.ts';
import { SensorManager, ZONE_ORDER } from '../virtual_sensors/sensor_manager.ts';
import type { ResourceIsolationForest } from './isolation_forest.ts';

function evaluateSingleResource(
  resource: ResourceType,
  forest: ResourceIsolationForest,
  readings: SensorReading[],
  truthLabels: Map<string, { isAnomaly: boolean; scenario: string }>,
  seed: number,
): ResourceEvaluationMetrics {
  const baselines = forest.baselines;
  const meta = forest.model;
  if (!baselines || !meta) {
    return {
      resourceType: resource,
      modelVersion: 'untrained',
      algorithm: 'preliminary_statistical_fallback',
      trainingSampleCount: 0,
      evaluationSampleCount: 0,
      seed,
      truePositives: 0,
      falsePositives: 0,
      trueNegatives: 0,
      falseNegatives: 0,
      precision: 0,
      recall: 0,
      f1Score: 0,
      thresholdScore: 0.65,
      misclassifiedSamples: [],
    };
  }

  const engineered = buildEngineeredRows(readings, resource, baselines);
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  const misclassified: EvaluationSampleResult[] = [];

  for (const row of engineered) {
    const truth = truthLabels.get(row.reading.id) ?? { isAnomaly: false, scenario: 'Nominal baseline' };
    const pred = forest.scoreRow(row);

    if (truth.isAnomaly && pred.isAnomaly) tp++;
    else if (!truth.isAnomaly && pred.isAnomaly) {
      fp++;
      if (misclassified.length < 18) {
        misclassified.push({
          zoneId: row.reading.zoneId,
          timestamp: row.reading.timestamp,
          scenario: truth.scenario,
          observedValue: round2(row.value),
          expectedBaseline: round2(row.expected),
          anomalyScore: pred.score,
          actualLabel: 'anomaly',
          predictedLabel: 'anomaly',
          outcome: 'FP',
        });
        misclassified[misclassified.length - 1].actualLabel = 'normal';
      }
    } else if (!truth.isAnomaly && !pred.isAnomaly) tn++;
    else {
      fn++;
      if (misclassified.length < 18) {
        misclassified.push({
          zoneId: row.reading.zoneId,
          timestamp: row.reading.timestamp,
          scenario: truth.scenario,
          observedValue: round2(row.value),
          expectedBaseline: round2(row.expected),
          anomalyScore: pred.score,
          actualLabel: 'anomaly',
          predictedLabel: 'normal',
          outcome: 'FN',
        });
      }
    }
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1Score = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    resourceType: resource,
    modelVersion: meta.version,
    algorithm: meta.algorithm,
    trainingSampleCount: meta.trainingSampleCount,
    evaluationSampleCount: engineered.length,
    seed,
    truePositives: tp,
    falsePositives: fp,
    trueNegatives: tn,
    falseNegatives: fn,
    precision: Math.round(precision * 1000) / 1000,
    recall: Math.round(recall * 1000) / 1000,
    f1Score: Math.round(f1Score * 1000) / 1000,
    thresholdScore: meta.thresholdScore,
    misclassifiedSamples: misclassified,
  };
}

export function runLabelledModelEvaluation(
  electricityForest: ResourceIsolationForest,
  waterForest: ResourceIsolationForest,
  seed = 9091,
): ModelEvaluationReport {
  // Independent seeded 72-hour synthetic labelled benchmark (Monday 00:00 -> Wednesday 23:00 UTC)
  // including normal meal peaks & scheduled seminar events plus ground-truth injected faults.
  const manager = new SensorManager(undefined, seed);
  const start = new Date('2026-04-20T00:00:00.000Z');
  const readings: SensorReading[] = [];
  const elecTruth = new Map<string, { isAnomaly: boolean; scenario: string }>();
  const waterTruth = new Map<string, { isAnomaly: boolean; scenario: string }>();

  for (let h = 0; h < 72; h++) {
    const ts = new Date(start.getTime() + h * 3600_000);
    const hourOfDay = ts.getUTCHours();

    for (const zoneId of ZONE_ORDER as ZoneId[]) {
      let fault: ScenarioFaultType = 'none';
      let isElecFault = false;
      let isWaterFault = false;
      let scenario = 'Nominal baseline';

      if (zoneId === 'classroom' && h >= 1 && h <= 4) {
        fault = 'empty_room_hvac';
        isElecFault = true;
        scenario = 'Injected empty-room HVAC waste (01:00–04:00)';
      } else if (zoneId === 'lab' && h >= 22 && h <= 26) {
        fault = 'overnight_workstations';
        isElecFault = true;
        scenario = 'Injected overnight lab workstations left on';
      } else if (zoneId === 'seminar' && h >= 44 && h <= 47) {
        fault = 'empty_room_hvac';
        isElecFault = true;
        scenario = 'Injected empty seminar chiller left on';
      } else if (zoneId === 'canteen' && h >= 48 && h <= 51) {
        fault = 'kitchen_equipment_left_on';
        isElecFault = true;
        scenario = 'Injected overnight kitchen equipment left energized';
      } else if (zoneId === 'washroom' && h >= 50 && h <= 55) {
        fault = 'night_leak';
        isWaterFault = true;
        scenario = 'Injected washroom night-time leak';
      } else if ((zoneId === 'washroom' || zoneId === 'canteen') && h >= 66 && h <= 70 && (hourOfDay >= 18 || hourOfDay <= 22)) {
        fault = 'shared_pipeline_leak';
        isWaterFault = true;
        scenario = 'Injected shared-pipeline leak (MAIN-W2)';
      } else if (zoneId === 'seminar' && h >= 30 && h <= 33) {
        fault = 'valve_drip_leak';
        isWaterFault = true;
        scenario = 'Injected seminar stuck valve drip';
      } else if (zoneId === 'canteen' && (hourOfDay === 12 || hourOfDay === 13)) {
        scenario = 'Nominal canteen lunch peak (hard negative)';
      } else if (zoneId === 'seminar' && (hourOfDay === 10 || hourOfDay === 11 || hourOfDay === 14)) {
        scenario = 'Nominal scheduled seminar event (hard negative)';
      }

      const sample = manager.emitForZone(zoneId, ts, 'weekday', fault);
      readings.push(sample);
      elecTruth.set(sample.id, { isAnomaly: isElecFault, scenario });
      waterTruth.set(sample.id, { isAnomaly: isWaterFault, scenario });
    }
  }

  return {
    evaluatedAt: new Date().toISOString(),
    seed,
    electricity: evaluateSingleResource('electricity', electricityForest, readings, elecTruth, seed),
    water: evaluateSingleResource('water', waterForest, readings, waterTruth, seed),
    limitations: [
      'Metrics above are measured on a seeded synthetic labelled 72-hour benchmark (360 readings across 5 zones), NOT physical campus sub-meter ground truth.',
      'Real-world precision and recall will shift when exposed to seasonal weather swings, exam timetables, unlogged maintenance, or sensor drift.',
      'Small hairline leaks below the zone noise floor (e.g., < 10 L/h during peak canteen service) cannot be reliably isolated from hourly aggregate readings alone.',
      'Unlabelled Isolation Forest flags statistical isolation paired with positive contextual excess; sudden drop-to-zero meter outages should be monitored separately via hardware health checks.',
      'Models require at least 120 deduplicated readings before enabling tree-ensemble scoring; below that threshold the preliminary robust z-score fallback applies.',
    ],
  };
}
