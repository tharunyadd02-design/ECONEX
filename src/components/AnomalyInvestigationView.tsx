import { useEffect, useState } from 'react';
import { RefreshCw, Check } from 'lucide-react';
import type {
  AnomalyDisposition,
  AnomalyEvent,
  CampusStateSnapshot,
  ModelEvaluationReport,
  ModelMetadataRecord,
  ZoneId,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import {
  formatDisposition,
  formatNum,
  formatShortUtc,
  formatSourceTag,
  formatUtcTimestamp,
  severityDisplay,
} from '../lib/format.ts';

interface AnomalyInvestigationViewProps {
  snapshot: CampusStateSnapshot;
  initialZone?: ZoneId | 'all';
  onSnapshotUpdate: (snap: CampusStateSnapshot, notice?: string) => void;
}

const FINGERPRINTS = [
  'Empty-Room Electricity Waste',
  'Off-Hours Phantom Load',
  'Night-Time Water Waste',
  'Possible Pipe Leakage',
  'Shared-Pipeline Water Anomaly',
  'Repeated High Consumption',
  'Elevated Peak Demand',
  'Unusual Operating-Hours Draw',
];

export function AnomalyInvestigationView({
  snapshot,
  initialZone = 'all',
  onSnapshotUpdate,
}: AnomalyInvestigationViewProps) {
  const [zoneFilter, setZoneFilter] = useState<string>(initialZone);
  const [resourceFilter, setResourceFilter] = useState<string>('all');
  const [severityFilter, setSeverityFilter] = useState<string>('all');
  const [fpFilter, setFpFilter] = useState<string>('all');
  const [anomalies, setAnomalies] = useState<AnomalyEvent[]>([]);
  const [models, setModels] = useState<ModelMetadataRecord[]>(snapshot.models);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [dispositionDraft, setDispositionDraft] = useState<AnomalyDisposition>('open');
  const [loading, setLoading] = useState(true);
  const [retraining, setRetraining] = useState(false);
  const [savingNote, setSavingNote] = useState(false);

  const [evalReport, setEvalReport] = useState<ModelEvaluationReport | null>(null);
  const [evalSeed, setEvalSeed] = useState('9091');
  const [evaluating, setEvaluating] = useState(false);

  const loadAnomalies = async () => {
    setLoading(true);
    try {
      const res = await api.getAnomalies({
        zoneId: zoneFilter,
        resourceType: resourceFilter,
        severity: severityFilter,
        fingerprint: fpFilter,
      });
      setAnomalies(res.anomalies);
      setModels(res.models);
      setSelectedId((prev) => {
        if (prev && res.anomalies.some((a) => a.id === prev)) return prev;
        return res.anomalies[0]?.id ?? null;
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setZoneFilter(initialZone);
  }, [initialZone]);

  useEffect(() => {
    void loadAnomalies();
  }, [zoneFilter, resourceFilter, severityFilter, fpFilter, snapshot.totalReadings]);

  useEffect(() => {
    api
      .getModels()
      .then((res) => {
        setModels(res.models);
        if (res.lastEvaluation) setEvalReport(res.lastEvaluation);
      })
      .catch(() => {});
  }, []);

  const selected = anomalies.find((a) => a.id === selectedId) ?? anomalies[0] ?? null;

  useEffect(() => {
    if (selected) {
      setDispositionDraft(selected.disposition);
      setNoteDraft(selected.analystNote);
    }
  }, [selected?.id]);

  const handleRetrain = async () => {
    setRetraining(true);
    try {
      const res = await api.retrainModels();
      setModels(res.models);
      onSnapshotUpdate(res.snapshot, `Retrained separate electricity & water Isolation Forest models; ${res.anomalyCount} anomalies scored.`);
      await loadAnomalies();
    } finally {
      setRetraining(false);
    }
  };

  const handleSaveDisposition = async () => {
    if (!selected) return;
    setSavingNote(true);
    try {
      await api.updateAnomaly(selected.id, dispositionDraft, noteDraft);
      await loadAnomalies();
      const snap = await api.getState();
      onSnapshotUpdate(snap, `Saved disposition (${formatDisposition(dispositionDraft)}) for ${selected.id}.`);
    } finally {
      setSavingNote(false);
    }
  };

  const handleEvaluate = async () => {
    setEvaluating(true);
    try {
      const s = Number(evalSeed);
      const report = await api.evaluateModels(Number.isFinite(s) && s > 0 ? Math.floor(s) : 9091);
      setEvalReport(report);
    } finally {
      setEvaluating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 bg-[#14213D] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
        <div>
          <h1 className="text-2xl font-semibold text-[#F4EDE0]">Anomaly Investigation</h1>
          <p className="mt-1 text-sm text-[#F4EDE0]/82">
            Separate Isolation Forest models trained on contextual baselines for electricity and water. Direct empirical evidence is separated from unconfirmed hypotheses.
          </p>
        </div>
        <button
          type="button"
          disabled={retraining}
          onClick={handleRetrain}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${retraining ? 'animate-spin' : ''}`} />
          <span>{retraining ? 'Retraining Models...' : 'Retrain Isolation Forest'}</span>
        </button>
      </div>

      {/* Model Metadata Strip (Separate Electricity & Water Models) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md divide-y lg:divide-y-0 lg:divide-x divide-[#14213D]/14">
        {models.map((m) => (
          <div key={m.modelKey} className="px-5 py-4 text-xs">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#14213D] capitalize">{m.resourceType} Detection Model</h2>
              <span className="font-mono text-[#14213D]">
                {m.algorithm === 'isolation_forest' ? 'Isolation Forest' : 'Preliminary Statistical Fallback'}
              </span>
            </div>
            <p className="mt-1.5 font-mono tabular-nums text-[#14213D]/78">
              Version {m.version} · {m.trainingSampleCount} training samples · {m.anomalyCount} flagged · {m.numTrees} trees · threshold {m.thresholdScore.toFixed(2)}
            </p>
            <p className="mt-1 text-[#14213D]/65">Artifact: <span className="font-mono">{m.artifactPath}</span> · Trained {formatShortUtc(m.trainedAt)} UTC</p>
          </div>
        ))}
      </div>

      {/* Filter Bar */}
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md px-4 py-3 flex flex-wrap items-center gap-3 text-xs">
        <select
          aria-label="Filter by zone"
          value={zoneFilter}
          onChange={(e) => setZoneFilter(e.target.value)}
          className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-[#14213D]"
        >
          <option value="all">All Zones</option>
          {snapshot.zones.map((z) => (
            <option key={z.zoneId} value={z.zoneId}>
              {z.code} · {z.name}
            </option>
          ))}
        </select>

        <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14">
          {[
            ['all', 'Both Resources'],
            ['electricity', 'Electricity'],
            ['water', 'Water'],
          ].map(([val, lbl]) => (
            <button
              key={val}
              type="button"
              onClick={() => setResourceFilter(val)}
              className={`px-2.5 py-1 rounded font-medium whitespace-nowrap ${
                resourceFilter === val ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter by severity"
          value={severityFilter}
          onChange={(e) => setSeverityFilter(e.target.value)}
          className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-[#14213D]"
        >
          <option value="all">All Severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="moderate">Moderate</option>
        </select>

        <select
          aria-label="Filter by waste fingerprint"
          value={fpFilter}
          onChange={(e) => setFpFilter(e.target.value)}
          className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-[#14213D]"
        >
          <option value="all">All Waste Fingerprints</option>
          {FINGERPRINTS.map((fp) => (
            <option key={fp} value={fp}>
              {fp}
            </option>
          ))}
        </select>

        <span className="ml-auto font-mono tabular-nums text-[#14213D]/65">
          {loading ? 'Loading...' : `${anomalies.length} event${anomalies.length === 1 ? '' : 's'} shown`}
        </span>
      </div>

      {/* Master-Detail Investigation Console */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-7 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
          <div className="overflow-x-auto max-h-[560px]">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#14213D]/[0.04] border-b border-[#14213D]/22 text-[#14213D]/78 sticky top-0">
                <tr>
                  <th className="py-2.5 px-3 font-medium">Timestamp</th>
                  <th className="py-2.5 px-3 font-medium">Zone</th>
                  <th className="py-2.5 px-3 font-medium">Resource</th>
                  <th className="py-2.5 px-3 font-medium text-right">Observed</th>
                  <th className="py-2.5 px-3 font-medium text-right">Expected</th>
                  <th className="py-2.5 px-3 font-medium text-right">Score</th>
                  <th className="py-2.5 px-3 font-medium">Severity</th>
                  <th className="py-2.5 px-3 font-medium">Fingerprint</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#14213D]/12">
                {anomalies.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-[#14213D]/65">
                      No anomalies match the selected filters. Inject a test scenario on Live Virtual Campus to observe live detection.
                    </td>
                  </tr>
                ) : (
                  anomalies.map((a) => {
                    const sev = severityDisplay(a.severity);
                    const isSel = selected?.id === a.id;
                    return (
                      <tr
                        key={a.id}
                        onClick={() => setSelectedId(a.id)}
                        className={`cursor-pointer transition-colors ${
                          isSel ? 'bg-[#FF6B5B]/14' : 'hover:bg-[#14213D]/[0.05]'
                        }`}
                      >
                        <td className="py-2.5 px-3 font-mono tabular-nums text-[#14213D] whitespace-nowrap">
                          {formatShortUtc(a.timestamp)}
                        </td>
                        <td className="py-2.5 px-3 text-[#14213D] whitespace-nowrap">{a.zoneName}</td>
                        <td className={`py-2.5 px-3 whitespace-nowrap ${a.resourceType === 'electricity' ? 'text-[#14213D]' : 'text-[#14213D]'}`}>
                          {a.resourceType === 'electricity' ? 'Electricity' : 'Water'}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#14213D] whitespace-nowrap">
                          {formatNum(a.observedValue, a.unit === 'kWh' ? 2 : 1)} {a.unit}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#14213D]/65 whitespace-nowrap">
                          {formatNum(a.expectedValue, a.unit === 'kWh' ? 2 : 1)}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#14213D]">
                          {a.anomalyScore.toFixed(3)}
                        </td>
                        <td className={`py-2.5 px-3 font-medium whitespace-nowrap ${sev.colorClass}`}>
                          {sev.glyph} {sev.label}
                        </td>
                        <td className="py-2.5 px-3 text-[#14213D]/85 max-w-[180px] truncate" title={a.wasteFingerprint}>
                          {a.wasteFingerprint}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Explainable AI Evidence Dossier */}
        <section className="xl:col-span-5 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
          {!selected ? (
            <div className="p-6 text-sm text-[#14213D]/65">Select an anomaly row to inspect its empirical evidence and root-cause hypotheses.</div>
          ) : (
            <div className="divide-y divide-[#14213D]/14">
              <div className="p-5">
                <p className="text-xs font-mono text-[#14213D]/65">
                  {formatSourceTag(selected.dataSource)} · {selected.sensorId} · {selected.modelVersion}
                </p>
                <h2 className="mt-1 text-base font-semibold text-[#14213D]">{selected.wasteFingerprint}</h2>
                <p className="mt-1 text-xs text-[#14213D]/78">{selected.zoneName} · {formatUtcTimestamp(selected.timestamp)}</p>
                <p className="mt-2.5 text-sm text-[#14213D]">{selected.summary}</p>
              </div>

              <div className="px-5 py-3.5 grid grid-cols-3 gap-3 text-xs">
                <div>
                  <span className="text-[#14213D]/65 block">Observed</span>
                  <span className="font-mono font-semibold tabular-nums text-base text-[#14213D]">
                    {formatNum(selected.observedValue, selected.unit === 'kWh' ? 2 : 1)}
                  </span>
                  <span className="text-[#14213D]/65 font-mono ml-1">{selected.unit}</span>
                </div>
                <div>
                  <span className="text-[#14213D]/65 block">Expected baseline</span>
                  <span className="font-mono font-semibold tabular-nums text-base text-[#14213D]/78">
                    {formatNum(selected.expectedValue, selected.unit === 'kWh' ? 2 : 1)}
                  </span>
                  <span className="text-[#14213D]/65 font-mono ml-1">±{formatNum(selected.expectedStd, 1)}</span>
                </div>
                <div>
                  <span className="text-[#14213D]/65 block">Estimated excess</span>
                  <span className="font-mono font-semibold tabular-nums text-base text-[#14213D]">
                    +{formatNum(selected.estimatedExcessValue, selected.unit === 'kWh' ? 2 : 1)}
                  </span>
                  <span className="text-[#14213D]/65 font-mono ml-1">{selected.unit}</span>
                </div>
              </div>

              <div className="p-5 space-y-2">
                <h3 className="text-xs font-semibold text-[#14213D]">Direct Empirical Evidence</h3>
                <ul className="space-y-1.5 text-xs text-[#14213D]/85 list-disc pl-4 leading-relaxed">
                  {selected.evidence.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>

              <div className="p-5 space-y-2 bg-[#14213D]/[0.04]">
                <h3 className="text-xs font-semibold text-[#14213D]">
                  Possible Root-Cause Hypotheses <span className="font-normal text-[#14213D]/65">· Not confirmed by virtual sensor</span>
                </h3>
                <ul className="space-y-1.5 text-xs text-[#14213D]/85 list-disc pl-4 leading-relaxed">
                  {selected.hypotheses.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>

              <div className="p-5 space-y-2">
                <h3 className="text-xs font-semibold text-[#14213D]">Recommended Physical Inspection / Action</h3>
                <p className="text-xs text-[#14213D] leading-relaxed">{selected.recommendedAction}</p>
              </div>

              <div className="p-5 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="anomaly-disposition" className="font-semibold text-[#14213D]">Analyst Disposition</label>
                  <select
                    id="anomaly-disposition"
                    value={dispositionDraft}
                    onChange={(e) => setDispositionDraft(e.target.value as AnomalyDisposition)}
                    className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-[#14213D]"
                  >
                    <option value="open">Open</option>
                    <option value="reviewed">Reviewed</option>
                    <option value="inspection_flagged">Inspection flagged</option>
                    <option value="dismissed_expected">Dismissed (expected event)</option>
                  </select>
                </div>
                <textarea
                  rows={2}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="Record inspection note (persisted in local SQLite)..."
                  className="w-full px-3 py-2 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-xs text-[#14213D] resize-none"
                />
                <button
                  type="button"
                  disabled={savingNote}
                  onClick={handleSaveDisposition}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 font-medium text-[#F4EDE0] bg-[#14213D] rounded hover:bg-[#14213D]/88 disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{savingNote ? 'Saving...' : 'Save Disposition'}</span>
                </button>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Model Evaluation Harness (Genuine Seeded Labelled Benchmark — No Fabricated Metrics) */}
      <section className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
        <div className="px-5 py-4 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#14213D]">Model Evaluation on Labelled Test Scenarios</h2>
            <p className="text-xs text-[#14213D]/65">
              Evaluates the currently trained Isolation Forest artifacts on an independent seeded 72-hour synthetic labelled benchmark (360 rows including canteen lunch &amp; seminar hard negatives).
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor="eval-seed" className="text-[#14213D]/65">Benchmark seed</label>
            <input
              id="eval-seed"
              type="number"
              value={evalSeed}
              onChange={(e) => setEvalSeed(e.target.value)}
              className="w-20 px-2 py-1.5 font-mono tabular-nums border border-[#14213D]/30 rounded"
            />
            <button
              type="button"
              disabled={evaluating}
              onClick={handleEvaluate}
              className="px-3.5 py-1.5 font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap"
            >
              {evaluating ? 'Running...' : 'Run Labelled Benchmark'}
            </button>
          </div>
        </div>

        {!evalReport ? (
          <div className="p-5 text-xs text-[#14213D]/65">
            No benchmark run cached yet. Click <span className="font-medium text-[#14213D]">Run Labelled Benchmark</span> to compute real precision, recall, F1-score, and inspect any false positives or false negatives.
          </div>
        ) : (
          <div className="divide-y divide-[#14213D]/14">
            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#14213D]/14">
              {[evalReport.electricity, evalReport.water].map((ev) => (
                <div key={ev.resourceType} className="p-5 space-y-4">
                  <div className="flex items-baseline justify-between">
                    <h3 className="text-sm font-semibold text-[#14213D] capitalize">{ev.resourceType} Model Evaluation</h3>
                    <span className="font-mono text-xs text-[#14213D]/65">{ev.modelVersion} · n={ev.evaluationSampleCount}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-3 text-xs">
                    <div>
                      <span className="text-[#14213D]/65 block">Precision</span>
                      <span className="font-mono font-semibold tabular-nums text-xl text-[#14213D]">{ev.precision.toFixed(3)}</span>
                    </div>
                    <div>
                      <span className="text-[#14213D]/65 block">Recall</span>
                      <span className="font-mono font-semibold tabular-nums text-xl text-[#14213D]">{ev.recall.toFixed(3)}</span>
                    </div>
                    <div>
                      <span className="text-[#14213D]/65 block">F1-Score</span>
                      <span className="font-mono font-semibold tabular-nums text-xl text-[#14213D]">{ev.f1Score.toFixed(3)}</span>
                    </div>
                  </div>
                  <table className="w-full text-xs border border-[#14213D]/14 font-mono tabular-nums">
                    <thead className="bg-[#14213D]/[0.04] text-[#14213D]/65">
                      <tr>
                        <th className="py-1.5 px-2.5 text-left font-normal">Confusion Matrix</th>
                        <th className="py-1.5 px-2.5 text-right font-normal">Pred: Anomaly</th>
                        <th className="py-1.5 px-2.5 text-right font-normal">Pred: Normal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#14213D]/14">
                      <tr>
                        <td className="py-1.5 px-2.5 text-[#14213D]/78">Actual: Anomaly</td>
                        <td className="py-1.5 px-2.5 text-right text-[#14213D] font-semibold">TP {ev.truePositives}</td>
                        <td className="py-1.5 px-2.5 text-right text-[#14213D]">FN {ev.falseNegatives}</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 px-2.5 text-[#14213D]/78">Actual: Normal</td>
                        <td className="py-1.5 px-2.5 text-right text-[#14213D]">FP {ev.falsePositives}</td>
                        <td className="py-1.5 px-2.5 text-right text-[#14213D]">TN {ev.trueNegatives}</td>
                      </tr>
                    </tbody>
                  </table>

                  {ev.misclassifiedSamples.length > 0 ? (
                    <div>
                      <p className="text-xs font-medium text-[#14213D] mb-1.5">False Positive / False Negative Cases</p>
                      <div className="max-h-36 overflow-y-auto border border-[#14213D]/14">
                        <table className="w-full text-[11px] font-mono tabular-nums">
                          <tbody className="divide-y divide-[#14213D]/12">
                            {ev.misclassifiedSamples.map((ms, idx) => (
                              <tr key={idx}>
                                <td className={`py-1 px-2 font-semibold ${ms.outcome === 'FP' ? 'text-[#14213D]' : 'text-[#14213D]'}`}>
                                  {ms.outcome}
                                </td>
                                <td className="py-1 px-2 text-[#14213D]">{ms.zoneId}</td>
                                <td className="py-1 px-2 text-[#14213D]/65">{formatShortUtc(ms.timestamp)}</td>
                                <td className="py-1 px-2 text-right">{ms.observedValue} / {ms.expectedBaseline}</td>
                                <td className="py-1 px-2 text-[#14213D]/78 font-sans truncate max-w-[160px]">{ms.scenario}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-[#14213D]">Zero FP/FN errors on synthetic seed {ev.seed} (see limitations below regarding real meters).</p>
                  )}
                </div>
              ))}
            </div>

            <div className="p-5 bg-[#14213D]/[0.04]">
              <h3 className="text-xs font-semibold text-[#14213D] mb-1.5">Declared Model Limitations</h3>
              <ul className="list-disc pl-4 space-y-1 text-xs text-[#14213D]/78 leading-relaxed">
                {evalReport.limitations.map((lim, i) => (
                  <li key={i}>{lim}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
