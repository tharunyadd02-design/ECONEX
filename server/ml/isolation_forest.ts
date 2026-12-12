import fs from 'node:fs';
import path from 'node:path';
import type { ModelMetadataRecord, ResourceType, SensorReading } from '../../shared/types.ts';
import { MODELS_DIRECTORY } from '../engine/database.ts';
import {
  buildContextualBaselines,
  buildEngineeredRows,
  ML_FEATURE_NAMES,
} from '../engine/feature_engineering.ts';
import type { ContextualBaselines, EngineeredRow } from '../engine/feature_engineering.ts';
import { round2, SeededRandom } from '../virtual_sensors/prng.ts';

export const MIN_TRAINING_SAMPLES_FOR_IF = 120;

interface ITreeLeaf {
  leaf: true;
  size: number;
}

interface ITreeBranch {
  leaf: false;
  featureIndex: number;
  splitValue: number;
  left: ITreeNode;
  right: ITreeNode;
}

type ITreeNode = ITreeLeaf | ITreeBranch;

export interface SerializedIsolationForest {
  resourceType: ResourceType;
  algorithm: 'isolation_forest' | 'preliminary_statistical_fallback';
  version: string;
  trainedAt: string;
  trainingSampleCount: number;
  numTrees: number;
  subsampleSize: number;
  contamination: number;
  thresholdScore: number;
  featureMeans: number[];
  featureStds: number[];
  featureWeights: number[];
  trees: ITreeNode[];
}

// Focus tree splits slightly more sharply on contextual residual signals while preserving temporal & occupancy context.
const FEATURE_WEIGHTS = [0.6, 1.8, 2.4, 1.9, 0.45, 0.45, 0.35, 0.35, 0.45, 0.8, 0.6, 2.2, 1.2, 1.1];

function averagePathLength(n: number): number {
  if (n <= 1) return 0;
  if (n === 2) return 1;
  const eulerGamma = 0.5772156649;
  return 2 * (Math.log(n - 1) + eulerGamma) - (2 * (n - 1)) / n;
}

function buildTree(data: number[][], depth: number, maxDepth: number, rng: SeededRandom): ITreeNode {
  const n = data.length;
  if (depth >= maxDepth || n <= 1) {
    return { leaf: true, size: n };
  }
  const dims = data[0].length;
  const candidates: number[] = [];
  for (let d = 0; d < dims; d++) {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = data[i][d];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (max - min > 1e-7) {
      candidates.push(d);
    }
  }
  if (candidates.length === 0) {
    return { leaf: true, size: n };
  }

  const featureIndex = candidates[rng.int(0, candidates.length - 1)];
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = data[i][featureIndex];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const splitValue = rng.range(min, max);
  const left: number[][] = [];
  const right: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (data[i][featureIndex] < splitValue) left.push(data[i]);
    else right.push(data[i]);
  }
  if (left.length === 0 || right.length === 0) {
    return { leaf: true, size: n };
  }

  return {
    leaf: false,
    featureIndex,
    splitValue,
    left: buildTree(left, depth + 1, maxDepth, rng),
    right: buildTree(right, depth + 1, maxDepth, rng),
  };
}

function pathLength(node: ITreeNode, vector: number[], currentDepth: number): number {
  if (node.leaf) {
    return currentDepth + averagePathLength(node.size);
  }
  if (vector[node.featureIndex] < node.splitValue) {
    return pathLength(node.left, vector, currentDepth + 1);
  }
  return pathLength(node.right, vector, currentDepth + 1);
}

function sampleWithoutReplacement<T>(items: T[], count: number, rng: SeededRandom): T[] {
  const pool = [...items];
  const limit = Math.min(count, pool.length);
  for (let i = 0; i < limit; i++) {
    const j = rng.int(i, pool.length - 1);
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  return pool.slice(0, limit);
}

export class ResourceIsolationForest {
  readonly resourceType: ResourceType;
  model: SerializedIsolationForest | null = null;
  baselines: ContextualBaselines | null = null;
  private versionCounter = 1;

  constructor(resourceType: ResourceType) {
    this.resourceType = resourceType;
  }

  getArtifactPath(): string {
    const file = path.resolve(MODELS_DIRECTORY, `isolation_forest_${this.resourceType}.json`);
    if (!file.startsWith(MODELS_DIRECTORY + path.sep)) {
      throw new Error('Resolved model path outside models directory');
    }
    return file;
  }

  train(
    readings: SensorReading[],
    options?: { seed?: number; numTrees?: number; subsampleSize?: number; contamination?: number },
  ): { metadata: ModelMetadataRecord; engineered: EngineeredRow[] } {
    const seed = options?.seed ?? (this.resourceType === 'electricity' ? 4201 : 4202);
    const numTrees = options?.numTrees ?? 96;
    const contamination = options?.contamination ?? 0.04;
    const validReadings = readings.filter((r) => !r.isDuplicate);
    const baselines = buildContextualBaselines(validReadings, this.resourceType);
    this.baselines = baselines;

    const engineered = buildEngineeredRows(validReadings, this.resourceType, baselines);
    const now = new Date().toISOString();
    const version = `if-${this.resourceType.slice(0, 4)}-v1.${this.versionCounter++}`;
    const artifactRel = `models/isolation_forest_${this.resourceType}.json`;

    if (engineered.length < MIN_TRAINING_SAMPLES_FOR_IF) {
      this.model = {
        resourceType: this.resourceType,
        algorithm: 'preliminary_statistical_fallback',
        version: `stat-${this.resourceType.slice(0, 4)}-v1.0`,
        trainedAt: now,
        trainingSampleCount: engineered.length,
        numTrees: 0,
        subsampleSize: 0,
        contamination,
        thresholdScore: 0.65,
        featureMeans: [],
        featureStds: [],
        featureWeights: FEATURE_WEIGHTS,
        trees: [],
      };
      this.persist();
      return {
        engineered,
        metadata: {
          modelKey: `model_${this.resourceType}`,
          resourceType: this.resourceType,
          algorithm: 'preliminary_statistical_fallback',
          version: this.model.version,
          trainingSampleCount: engineered.length,
          anomalyCount: 0,
          numTrees: 0,
          subsampleSize: 0,
          thresholdScore: 0.65,
          contamination,
          features: ML_FEATURE_NAMES,
          artifactPath: artifactRel,
          trainedAt: now,
          notes: `Insufficient history (${engineered.length}/${MIN_TRAINING_SAMPLES_FOR_IF} readings). Using preliminary robust MAD/z-score fallback until enough records accumulate.`,
        },
      };
    }

    // Use predominantly nominal rows (robustZ < 3.4) to standardize scaling cleanly while keeping full set in tree training
    const scaleRows = engineered.filter((r) => Math.abs(r.robustZ) < 3.6);
    const refRows = scaleRows.length >= 60 ? scaleRows : engineered;
    const dims = engineered[0].features.length;
    const featureMeans = new Array<number>(dims).fill(0);
    const featureStds = new Array<number>(dims).fill(1);

    for (let d = 0; d < dims; d++) {
      const m = refRows.reduce((acc, r) => acc + r.features[d], 0) / refRows.length;
      const v = refRows.reduce((acc, r) => acc + (r.features[d] - m) ** 2, 0) / Math.max(1, refRows.length - 1);
      featureMeans[d] = m;
      featureStds[d] = Math.max(0.15, Math.sqrt(v));
    }

    const transform = (vec: number[]) =>
      vec.map((v, d) => {
        const z = (v - featureMeans[d]) / featureStds[d];
        return Math.max(-8, Math.min(8, z)) * (FEATURE_WEIGHTS[d] ?? 1);
      });

    // Fit trees on the reference majority distribution so injected multi-hour anomalies remain cleanly isolated
    const matrix = refRows.map((r) => transform(r.features));
    const subsampleSize = Math.min(options?.subsampleSize ?? 128, matrix.length);
    const maxDepth = Math.ceil(Math.log2(Math.max(2, subsampleSize)));
    const rng = new SeededRandom(seed);
    const trees: ITreeNode[] = [];

    for (let t = 0; t < numTrees; t++) {
      const subset = sampleWithoutReplacement(matrix, subsampleSize, rng);
      trees.push(buildTree(subset, 0, maxDepth, rng));
    }

    const cFactor = averagePathLength(subsampleSize);
    const refScores = matrix
      .map((vec) => {
        const meanLen = trees.reduce((acc, tree) => acc + pathLength(tree, vec, 0), 0) / trees.length;
        return Math.pow(2, -meanLen / Math.max(1e-6, cFactor));
      })
      .sort((a, b) => a - b);

    const qIdx = Math.min(refScores.length - 1, Math.floor(refScores.length * (1 - contamination)));
    const thresholdScore = round2(Math.max(0.56, Math.min(0.72, refScores[qIdx] + 0.025)));

    this.model = {
      resourceType: this.resourceType,
      algorithm: 'isolation_forest',
      version,
      trainedAt: now,
      trainingSampleCount: engineered.length,
      numTrees,
      subsampleSize,
      contamination,
      thresholdScore,
      featureMeans,
      featureStds,
      featureWeights: FEATURE_WEIGHTS,
      trees,
    };
    this.persist();

    return {
      engineered,
      metadata: {
        modelKey: `model_${this.resourceType}`,
        resourceType: this.resourceType,
        algorithm: 'isolation_forest',
        version,
        trainingSampleCount: engineered.length,
        anomalyCount: 0,
        numTrees,
        subsampleSize,
        thresholdScore,
        contamination,
        features: ML_FEATURE_NAMES,
        artifactPath: artifactRel,
        trainedAt: now,
        notes: `Trained locally on ${engineered.length} deduplicated ${this.resourceType} records (${refRows.length} baseline-trimmed samples for scaler/trees) using ${numTrees} isolation trees and contextual baseline features.`,
      },
    };
  }

  scoreRow(row: EngineeredRow): { score: number; isAnomaly: boolean; method: 'isolation_forest' | 'preliminary_statistical_fallback' } {
    if (!this.model || this.model.algorithm === 'preliminary_statistical_fallback' || this.model.trees.length === 0) {
      // Map absolute robust z-score smoothly into [0, 1]
      const absZ = Math.abs(row.robustZ);
      const pseudoScore = Math.round((1 / (1 + Math.exp(-(absZ - 3.2)))) * 1000) / 1000;
      const isPositiveExcess = row.residual > 0;
      const isAnomaly = isPositiveExcess && row.robustZ >= 3.8 && (row.value - row.expected) >= this.minPracticalExcess(row);
      return { score: pseudoScore, isAnomaly, method: 'preliminary_statistical_fallback' };
    }

    const { featureMeans, featureStds, featureWeights, trees, subsampleSize, thresholdScore } = this.model;
    const vec = row.features.map((v, d) => {
      const z = (v - featureMeans[d]) / featureStds[d];
      return Math.max(-8, Math.min(8, z)) * (featureWeights[d] ?? 1);
    });
    const meanLen = trees.reduce((acc, tree) => acc + pathLength(tree, vec, 0), 0) / trees.length;
    const cFactor = averagePathLength(subsampleSize);
    const rawScore = Math.pow(2, -meanLen / Math.max(1e-6, cFactor));
    const score = Math.round(rawScore * 1000) / 1000;

    // Combine Isolation Forest isolation score with contextual residual materiality guard so routine minor variance during peak hours stays normal
    const practicalExcess = this.minPracticalExcess(row);
    const isMaterialHigh = row.residual >= practicalExcess && row.robustZ >= 3.1;
    const isExtremeContextual = row.residual >= practicalExcess * 1.4 && row.robustZ >= 4.4;
    const isAnomaly = (score >= thresholdScore && isMaterialHigh) || (score >= thresholdScore - 0.045 && isExtremeContextual);

    return { score, isAnomaly, method: 'isolation_forest' };
  }

  private minPracticalExcess(row: EngineeredRow): number {
    const z = row.reading.zoneId;
    if (this.resourceType === 'electricity') {
      if (z === 'washroom') return 1.1;
      if (z === 'classroom') return 2.2;
      if (z === 'lab') return 3.6;
      return 5.0;
    }
    if (z === 'canteen') return 36;
    if (z === 'washroom') return 20;
    if (z === 'seminar') return 16;
    return 10;
  }

  private persist(): void {
    if (!this.model) return;
    fs.mkdirSync(MODELS_DIRECTORY, { recursive: true });
    fs.writeFileSync(this.getArtifactPath(), JSON.stringify(this.model), 'utf8');
  }

  listArtifactFiles(): string[] {
    if (!fs.existsSync(MODELS_DIRECTORY)) return [];
    return fs
      .readdirSync(MODELS_DIRECTORY)
      .filter((f) => f.endsWith('.json') || f.endsWith('.joblib'))
      .sort();
  }
}
