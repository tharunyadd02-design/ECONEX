import { useEffect, useState } from 'react';
import { CloudOff, CloudUpload, Download, FileText, RefreshCw, Upload } from 'lucide-react';
import type {
  CampusStateSnapshot,
  CsvImportPreviewResponse,
  SyncStatusResponse,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import type { ReportSummaryPayload } from '../lib/api.ts';
import { formatNum, formatShortUtc, formatUtcTimestamp, triggerFileDownload } from '../lib/format.ts';
import { exportInvestigationPdf, exportSummaryPdf } from '../lib/pdfReport.ts';

interface ReportsEvidenceViewProps {
  snapshot: CampusStateSnapshot;
  onSnapshotUpdate: (snap: CampusStateSnapshot, notice?: string) => void;
}

type ReportsTab = 'exports' | 'import' | 'sync';

export function ReportsEvidenceView({ snapshot, onSnapshotUpdate }: ReportsEvidenceViewProps) {
  const [tab, setTab] = useState<ReportsTab>('exports');
  const [period, setPeriod] = useState<'daily' | 'weekly' | 'monthly' | 'all'>('weekly');
  const [report, setReport] = useState<ReportSummaryPayload | null>(null);

  // CSV import state
  const [csvText, setCsvText] = useState('');
  const [csvFileName, setCsvFileName] = useState('');
  const [importSource, setImportSource] = useState<'imported' | 'measured'>('imported');
  const [retrainAfter, setRetrainAfter] = useState(true);
  const [preview, setPreview] = useState<CsvImportPreviewResponse | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  // Offline sync state
  const [syncStatus, setSyncStatus] = useState<SyncStatusResponse | null>(null);
  const [schemaSql, setSchemaSql] = useState('');
  const [showSchema, setShowSchema] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);

  useEffect(() => {
    api.getReportSummary(period).then(setReport).catch(() => {});
  }, [period, snapshot.totalReadings, snapshot.activeAnomaliesCount]);

  useEffect(() => {
    if (tab === 'sync') {
      api.getSyncStatus().then(setSyncStatus).catch(() => {});
    }
  }, [tab, snapshot.pendingSyncCount, snapshot.totalReadings]);

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    setCsvFileName(file.name);
    const text = await file.text();
    setCsvText(text);
    setImportBusy(true);
    try {
      const res = await api.previewCsvImport(text, importSource);
      setPreview(res);
    } finally {
      setImportBusy(false);
    }
  };

  const handleLoadSampleCsv = async () => {
    setImportBusy(true);
    try {
      const text = await api.fetchTextFile('/api/export/sample-template.csv');
      setCsvFileName('sample_campus_readings.csv');
      setCsvText(text);
      const res = await api.previewCsvImport(text, importSource);
      setPreview(res);
    } finally {
      setImportBusy(false);
    }
  };

  const handleRevalidate = async (nextSource: 'imported' | 'measured') => {
    setImportSource(nextSource);
    if (!csvText.trim()) return;
    const res = await api.previewCsvImport(csvText, nextSource);
    setPreview(res);
  };

  const handleCommitImport = async () => {
    if (!csvText.trim()) return;
    setImportBusy(true);
    try {
      const res = await api.commitCsvImport(csvText, importSource, retrainAfter);
      onSnapshotUpdate(
        res.snapshot,
        `Imported ${res.inserted} ${importSource.toUpperCase()} row(s); skipped ${res.duplicatesSkipped} duplicate(s), rejected ${res.invalidRejected} invalid row(s).`,
      );
      const refreshed = await api.previewCsvImport(csvText, importSource);
      setPreview(refreshed);
    } finally {
      setImportBusy(false);
    }
  };

  const handleCheckSync = async () => {
    setSyncBusy(true);
    try {
      const res = await api.checkSync();
      setSyncStatus(res.status);
    } finally {
      setSyncBusy(false);
    }
  };

  const handleQueueSync = async () => {
    setSyncBusy(true);
    try {
      const res = await api.queueSync();
      setSyncStatus(res.status);
      const snap = await api.getState();
      onSnapshotUpdate(snap, `Queued ${res.queued} local SQLite records in sync_queue with stable deduplication IDs.`);
    } finally {
      setSyncBusy(false);
    }
  };

  const handleRunSync = async () => {
    setSyncBusy(true);
    try {
      const res = await api.runSync();
      setSyncStatus(res.status);
      const snap = await api.getState();
      onSnapshotUpdate(snap, res.result.message);
    } finally {
      setSyncBusy(false);
    }
  };

  const handleToggleSchema = async () => {
    if (!showSchema && !schemaSql) {
      const text = await api.fetchTextFile('/api/export/supabase-schema.sql');
      setSchemaSql(text);
    }
    setShowSchema((v) => !v);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 bg-[#14213D] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
        <div>
          <h1 className="text-2xl font-semibold text-[#F4EDE0]">Reports and Evidence</h1>
          <p className="mt-1 text-sm text-[#F4EDE0]/82">
            Export verifiable offline CSV and PDF evidence bundles, import and validate historical or verified sub-meter CSV records, and inspect local SQLite storage and optional Supabase sync queue.
          </p>
        </div>

        <div className="inline-flex bg-[#F4EDE0]/10 p-0.5 rounded border border-[#F4EDE0]/20">
          {(
            [
              ['exports', 'Export Reports'],
              ['import', 'Import CSV'],
              ['sync', 'Offline Sync & SQLite'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
                tab === id ? 'bg-[#FF6B5B] text-[#14213D] font-semibold' : 'text-[#F4EDE0]/82 hover:text-[#F4EDE0]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'exports' && report && (
        <div className="space-y-5">
          {/* Period & Action Buttons */}
          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-[#14213D]/65 font-medium">Report period:</span>
                <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14">
                  {(
                    [
                      ['daily', 'Daily (24h)'],
                      ['weekly', 'Weekly (7d)'],
                      ['monthly', 'Monthly (30d)'],
                      ['all', 'All Stored Data'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setPeriod(val)}
                      className={`px-3 py-1 rounded font-medium whitespace-nowrap ${
                        period === val ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <span className="font-mono tabular-nums text-[11px] text-[#14213D]/65">
                Window: {formatShortUtc(report.windowStart)} → {formatShortUtc(report.windowEnd)} UTC
              </span>
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              <button
                type="button"
                onClick={() => exportSummaryPdf(report)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Download Summary PDF</span>
              </button>
              <button
                type="button"
                onClick={() => exportInvestigationPdf(report)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 font-medium text-[#F4EDE0] bg-[#14213D] rounded hover:bg-[#14213D]/88 whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Download Investigation PDF</span>
              </button>
              <button
                type="button"
                onClick={() => triggerFileDownload(`/api/export/readings.csv?period=${period}`, `econex_readings_${period}.csv`)}
                className="inline-flex items-center gap-1.5 px-3 py-2 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Readings CSV</span>
              </button>
              <button
                type="button"
                onClick={() => triggerFileDownload('/api/export/anomalies.csv', 'econex_anomalies.csv')}
                className="inline-flex items-center gap-1.5 px-3 py-2 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Anomalies CSV</span>
              </button>
              <button
                type="button"
                onClick={() => triggerFileDownload(`/api/export/zone-comparison.csv?period=${period}`, `econex_zone_comparison_${period}.csv`)}
                className="inline-flex items-center gap-1.5 px-3 py-2 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Zone Comparison CSV</span>
              </button>
              <button
                type="button"
                onClick={() => triggerFileDownload('/api/export/sustainability.csv', 'econex_sustainability_sdg.csv')}
                className="inline-flex items-center gap-1.5 px-3 py-2 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Sustainability &amp; SDG CSV</span>
              </button>
            </div>
          </div>

          {/* Provenance Manifest */}
          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
            <div className="px-5 py-3 border-b border-[#14213D]/14 flex flex-wrap justify-between gap-2 text-xs">
              <span className="font-semibold text-[#14213D]">Report Data Provenance Manifest</span>
              <span className="font-mono text-[#14213D]/65">Generated {formatUtcTimestamp(report.generatedAt)}</span>
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 divide-x divide-[#14213D]/14 text-xs">
              <div className="px-4 py-3">
                <p className="text-[#14213D]/65">SIMULATED rows</p>
                <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{report.provenance.simulated}</p>
              </div>
              <div className="px-4 py-3">
                <p className="text-[#14213D]/65">IMPORTED rows</p>
                <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{report.provenance.imported}</p>
              </div>
              <div className="px-4 py-3">
                <p className="text-[#14213D]/65">MEASURED rows</p>
                <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{report.provenance.measured}</p>
              </div>
              <div className="px-4 py-3">
                <p className="text-[#14213D]/65">Flagged excess (EST.)</p>
                <p className="mt-1 text-base font-mono font-semibold tabular-nums text-[#14213D]">{formatNum(report.totals.estimatedExcessKwh, 1)} kWh</p>
              </div>
              <div className="px-4 py-3">
                <p className="text-[#14213D]/65">Leak excess (EST.)</p>
                <p className="mt-1 text-base font-mono font-semibold tabular-nums text-[#14213D]">{formatNum(report.totals.estimatedExcessWaterLitres, 1)} L</p>
              </div>
            </div>
            <p className="px-5 py-2.5 text-[11px] text-[#14213D]/78 border-t border-[#14213D]/14 bg-[#14213D]/[0.04]">{report.provenanceNotice}</p>
          </div>

          {/* 5-Zone Comparative Table Preview */}
          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
            <div className="px-5 py-3 border-b border-[#14213D]/14">
              <h2 className="text-sm font-semibold text-[#14213D]">Five-Zone Comparative Preview</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse font-mono tabular-nums">
                <thead className="bg-[#14213D]/[0.04] border-b border-[#14213D]/22 text-[#14213D]/78 font-sans">
                  <tr>
                    <th className="py-2.5 px-3 text-left font-medium">Code</th>
                    <th className="py-2.5 px-3 text-left font-medium">Zone</th>
                    <th className="py-2.5 px-3 text-right font-medium">Rows</th>
                    <th className="py-2.5 px-3 text-right font-medium">Electricity (kWh)</th>
                    <th className="py-2.5 px-3 text-right font-medium">Water (L)</th>
                    <th className="py-2.5 px-3 text-right font-medium">kWh / Occ</th>
                    <th className="py-2.5 px-3 text-right font-medium">L / Occ</th>
                    <th className="py-2.5 px-3 text-right font-medium">Anomalies</th>
                    <th className="py-2.5 px-3 text-right font-medium">Green Score (EST.)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#14213D]/12">
                  {report.zoneSummary.map((z) => (
                    <tr key={z.zoneId}>
                      <td className="py-2.5 px-3 text-[#14213D]/65">{z.zoneCode}</td>
                      <td className="py-2.5 px-3 font-sans font-medium text-[#14213D]">{z.zoneName}</td>
                      <td className="py-2.5 px-3 text-right">{z.readingCount}</td>
                      <td className="py-2.5 px-3 text-right">{formatNum(z.totalElectricityKwh, 2)}</td>
                      <td className="py-2.5 px-3 text-right">{formatNum(z.totalWaterLitres, 1)}</td>
                      <td className="py-2.5 px-3 text-right">{z.kwhPerOccupant !== null ? formatNum(z.kwhPerOccupant, 3) : 'N/A'}</td>
                      <td className="py-2.5 px-3 text-right">{z.litresPerOccupant !== null ? formatNum(z.litresPerOccupant, 2) : 'N/A'}</td>
                      <td className="py-2.5 px-3 text-right">{z.anomalyCount}</td>
                      <td className="py-2.5 px-3 text-right text-[#14213D] font-semibold">{formatNum(z.greenScore, 1)} / 100</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {report.conservationAnalytics && (
            <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#14213D]">
                    Automatic Conservation &amp; Actuator Control Summary ({period})
                  </h2>
                  <p className="text-xs text-[#14213D]/68 mt-0.5">
                    Logged strictly from ESP32-acknowledged actions — estimated and measured savings are reported separately.
                  </p>
                </div>
                <span className="font-mono text-[11px] text-[#14213D]">
                  Shutdowns: {report.conservationAnalytics.autoShutdownCount} · Possible leaks isolated:{' '}
                  {report.conservationAnalytics.possibleLeakageCount}
                </span>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 p-4 border-b border-[#14213D]/14 text-xs">
                <div className="bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded p-3">
                  <p className="text-[#14213D]/68">Electricity Saved (ESTIMATED)</p>
                  <p className="font-mono text-base font-semibold tabular-nums text-[#14213D] mt-1">
                    {formatNum(report.conservationAnalytics.estimatedElectricitySavedKwh, 2)} kWh
                  </p>
                </div>
                <div className="bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded p-3">
                  <p className="text-[#14213D]/68">Electricity Saved (MEASURED)</p>
                  <p className="font-mono text-base font-semibold tabular-nums text-[#FF6B5B] mt-1">
                    {formatNum(report.conservationAnalytics.measuredElectricitySavedKwh, 2)} kWh
                  </p>
                </div>
                <div className="bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded p-3">
                  <p className="text-[#14213D]/68">Water Saved (ESTIMATED)</p>
                  <p className="font-mono text-base font-semibold tabular-nums text-[#14213D] mt-1">
                    {formatNum(report.conservationAnalytics.estimatedWaterSavedLitres, 1)} L
                  </p>
                </div>
                <div className="bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded p-3">
                  <p className="text-[#14213D]/68">Water Saved (MEASURED)</p>
                  <p className="font-mono text-base font-semibold tabular-nums text-[#FF6B5B] mt-1">
                    {formatNum(report.conservationAnalytics.measuredWaterSavedLitres, 1)} L
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse font-mono tabular-nums">
                  <thead>
                    <tr className="bg-[#14213D]/[0.03] border-b border-[#14213D]/14 font-sans text-[#14213D]/75">
                      <th className="py-2 px-3 font-medium">Zone</th>
                      <th className="py-2 px-3 font-medium text-right">Auto Shutdowns</th>
                      <th className="py-2 px-3 font-medium text-right">Elec Before → After (kWh)</th>
                      <th className="py-2 px-3 font-medium text-right">Elec Est / Meas (kWh)</th>
                      <th className="py-2 px-3 font-medium text-right">Leak Closures</th>
                      <th className="py-2 px-3 font-medium text-right">Water Before → After (L/m)</th>
                      <th className="py-2 px-3 font-medium text-right">Water Est / Meas (L)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#14213D]/12">
                    {report.conservationAnalytics.zonePerformance.map((zp) => (
                      <tr key={zp.zoneId}>
                        <td className="py-2 px-3 font-sans font-medium text-[#14213D]">
                          Z{zp.numericZoneId} · {zp.zoneName}
                        </td>
                        <td className="py-2 px-3 text-right text-[#14213D]">{zp.autoShutdowns}</td>
                        <td className="py-2 px-3 text-right text-[#14213D]/78">
                          {zp.avgElecBeforeKwh !== null && zp.avgElecAfterKwh !== null
                            ? `${formatNum(zp.avgElecBeforeKwh, 2)} → ${formatNum(zp.avgElecAfterKwh, 2)}`
                            : '—'}
                        </td>
                        <td className="py-2 px-3 text-right text-[#14213D]">
                          {formatNum(zp.estimatedElectricitySavedKwh, 2)} / {formatNum(zp.measuredElectricitySavedKwh, 2)}
                        </td>
                        <td className="py-2 px-3 text-right text-[#14213D]">{zp.possibleLeakIncidents}</td>
                        <td className="py-2 px-3 text-right text-[#14213D]/78">
                          {zp.avgWaterBeforeLpm !== null && zp.avgWaterAfterLpm !== null
                            ? `${formatNum(zp.avgWaterBeforeLpm, 2)} → ${formatNum(zp.avgWaterAfterLpm, 2)}`
                            : '—'}
                        </td>
                        <td className="py-2 px-3 text-right text-[#14213D]">
                          {formatNum(zp.estimatedWaterSavedLitres, 1)} / {formatNum(zp.measuredWaterSavedLitres, 1)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="px-4 py-2.5 text-[11px] text-[#14213D]/65 border-t border-[#14213D]/12">
                {report.conservationAnalytics.methodologyNote}
              </p>
            </div>
          )}
        </div>
      )}

      {tab === 'import' && (
        <div className="space-y-5">
          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[#14213D]">Import Historical or Measured CSV Data</h2>
                <p className="text-[#14213D]/65 mt-0.5">
                  Expected columns: <span className="font-mono">sensor_id, zone_id, timestamp, occupancy, electricity_kwh, water_litres, day_type, operating_status, operating_hours</span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleLoadSampleCsv}
                  className="px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
                >
                  Load Bundled Sample CSV
                </button>
                <button
                  type="button"
                  onClick={() => triggerFileDownload('/api/export/sample-template.csv', 'sample_campus_readings.csv')}
                  className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D]/78 hover:text-[#14213D] whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Template</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-[#14213D]/14">
              <label className="inline-flex items-center gap-2 px-3.5 py-2 border border-[#14213D]/30 rounded bg-[#14213D]/[0.04] text-[#14213D] font-medium cursor-pointer hover:bg-[#14213D]/[0.08]">
                <Upload className="w-3.5 h-3.5" />
                <span>{csvFileName ? `Selected: ${csvFileName}` : 'Choose CSV File'}</span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="sr-only"
                  onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
                />
              </label>

              <div className="flex items-center gap-2">
                <span className="text-[#14213D]/65">Tag imported rows as:</span>
                <select
                  value={importSource}
                  onChange={(e) => void handleRevalidate(e.target.value as 'imported' | 'measured')}
                  className="px-2.5 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D]"
                >
                  <option value="imported">IMPORTED (historical dataset)</option>
                  <option value="measured">MEASURED (verified physical meter)</option>
                </select>
              </div>

              <label className="inline-flex items-center gap-1.5 text-[#14213D]/85">
                <input
                  type="checkbox"
                  checked={retrainAfter}
                  onChange={(e) => setRetrainAfter(e.target.checked)}
                />
                <span>Retrain Isolation Forest after import</span>
              </label>
            </div>
          </div>

          {preview && (
            <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="font-mono tabular-nums space-x-3">
                  <span className="text-[#14213D]">Rows: {preview.totalRows}</span>
                  <span className="text-[#14213D] font-semibold">● Valid: {preview.validCount}</span>
                  <span className="text-[#14213D]">▲ Duplicates: {preview.duplicateCount}</span>
                  <span className="text-[#14213D]">✖ Invalid: {preview.invalidCount}</span>
                  <span className="text-[#14213D]/78">High-value flags: {preview.outlierWarningCount}</span>
                </div>
                <button
                  type="button"
                  disabled={importBusy || preview.validCount === 0}
                  onClick={handleCommitImport}
                  className="px-4 py-1.5 font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-45 whitespace-nowrap"
                >
                  {importBusy ? 'Importing...' : `Import ${preview.validCount} Valid Row(s)`}
                </button>
              </div>

              <div className="overflow-x-auto max-h-96">
                <table className="w-full text-xs border-collapse font-mono tabular-nums">
                  <thead className="bg-[#14213D]/[0.04] border-b border-[#14213D]/22 text-[#14213D]/78 font-sans sticky top-0">
                    <tr>
                      <th className="py-2 px-3 text-left font-medium">Line</th>
                      <th className="py-2 px-3 text-left font-medium">Status</th>
                      <th className="py-2 px-3 text-left font-medium">Zone</th>
                      <th className="py-2 px-3 text-left font-medium">Timestamp</th>
                      <th className="py-2 px-3 text-right font-medium">Occ.</th>
                      <th className="py-2 px-3 text-right font-medium">kWh</th>
                      <th className="py-2 px-3 text-right font-medium">Litres</th>
                      <th className="py-2 px-3 text-left font-medium">Validation Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#14213D]/12">
                    {preview.rows.map((r) => (
                      <tr key={r.lineNumber} className={r.status === 'invalid' ? 'bg-[#FF6B5B]/16' : r.status === 'duplicate' ? 'bg-[#FF6B5B]/12' : ''}>
                        <td className="py-2 px-3 text-[#14213D]/65">{r.lineNumber}</td>
                        <td
                          className={`py-2 px-3 font-sans font-medium ${
                            r.status === 'valid' ? 'text-[#14213D]' : r.status === 'duplicate' ? 'text-[#14213D]' : 'text-[#14213D]'
                          }`}
                        >
                          {r.status === 'valid' ? '● Valid' : r.status === 'duplicate' ? '▲ Duplicate' : '✖ Invalid'}
                        </td>
                        <td className="py-2 px-3">{r.zoneId || '—'}</td>
                        <td className="py-2 px-3">{r.timestamp || '—'}</td>
                        <td className="py-2 px-3 text-right">{r.occupancy ?? '—'}</td>
                        <td className="py-2 px-3 text-right">{r.electricityKwh ?? '—'}</td>
                        <td className="py-2 px-3 text-right">{r.waterLitres ?? '—'}</td>
                        <td className="py-2 px-3 font-sans text-[#14213D]/78">
                          {r.reason ?? (r.outlierWarning ? 'High value flagged (will be preserved)' : `Ready (${preview.dataSource.toUpperCase()})`)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'sync' && syncStatus && (
        <div className="space-y-5">
          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  {syncStatus.operatingMode === 'ONLINE SYNC AVAILABLE' ? (
                    <CloudUpload className="w-4 h-4 text-[#FF6B5B]" />
                  ) : (
                    <CloudOff className="w-4 h-4 text-[#14213D]/78" />
                  )}
                  <h2 className="text-sm font-mono font-semibold text-[#14213D]">{syncStatus.operatingMode}</h2>
                </div>
                <p className="text-xs text-[#14213D]/78 max-w-2xl leading-relaxed">{syncStatus.message}</p>
                <p className="text-[11px] font-mono text-[#14213D]/65">
                  Primary store: {syncStatus.databasePath} · Checked: {formatShortUtc(syncStatus.lastCheckedAt)} UTC
                  {syncStatus.lastSyncAt ? ` · Last sync: ${formatShortUtc(syncStatus.lastSyncAt)} UTC` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  disabled={syncBusy}
                  onClick={handleCheckSync}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncBusy ? 'animate-spin' : ''}`} />
                  <span>Check Connectivity</span>
                </button>
                <button
                  type="button"
                  disabled={syncBusy}
                  onClick={handleQueueSync}
                  className="px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
                >
                  Queue Approved Records
                </button>
                <button
                  type="button"
                  disabled={syncBusy}
                  onClick={handleRunSync}
                  className="px-3.5 py-1.5 font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap"
                >
                  Run Optional Sync
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-4 border-t border-[#14213D]/14 text-xs">
              <div>
                <h3 className="font-semibold text-[#14213D] mb-2">Local SQLite Table Counts</h3>
                <dl className="grid grid-cols-2 gap-x-6 divide-y divide-[#14213D]/12 font-mono tabular-nums">
                  {Object.entries(syncStatus.tableCounts).map(([table, count]) => (
                    <div key={table} className="py-1.5 flex justify-between gap-2">
                      <dt className="text-[#14213D]/78">{table}</dt>
                      <dd className="text-[#14213D] font-medium">{count}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              <div className="space-y-3">
                <div>
                  <h3 className="font-semibold text-[#14213D] mb-1.5">Saved Local Model Artifacts (models/)</h3>
                  {syncStatus.modelArtifacts.length === 0 ? (
                    <p className="text-[#14213D]/65">No serialized model files found.</p>
                  ) : (
                    <ul className="font-mono text-[11px] text-[#14213D] space-y-1">
                      {syncStatus.modelArtifacts.map((f) => (
                        <li key={f}>models/{f}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="pt-2 border-t border-[#14213D]/14">
                  <h3 className="font-semibold text-[#14213D] mb-1">Optional Supabase PostgreSQL Schema</h3>
                  <p className="text-[#14213D]/65 mb-2">
                    Credentials (<span className="font-mono">SUPABASE_URL</span>, <span className="font-mono">SUPABASE_SERVICE_ROLE_KEY</span>) are loaded strictly server-side from environment variables and never exposed to the browser.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void handleToggleSchema()}
                      className="px-2.5 py-1 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B]"
                    >
                      {showSchema ? 'Hide SQL Schema' : 'Preview SQL Schema'}
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerFileDownload('/api/export/supabase-schema.sql', 'supabase_schema.sql')}
                      className="px-2.5 py-1 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B]"
                    >
                      Download .sql
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {showSchema && (
              <pre className="p-4 bg-[#14213D] text-[#F4EDE0] rounded text-[11px] font-mono overflow-x-auto max-h-64">
                {schemaSql}
              </pre>
            )}
          </div>

          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
            <div className="px-5 py-3 border-b border-[#14213D]/14 flex justify-between text-xs">
              <span className="font-semibold text-[#14213D]">Offline Sync Queue</span>
              <span className="font-mono tabular-nums text-[#14213D]/78">
                Pending {syncStatus.pendingCount} · Synced {syncStatus.syncedCount} · Retry {syncStatus.failedCount}
              </span>
            </div>
            <div className="overflow-x-auto max-h-64">
              <table className="w-full text-xs border-collapse font-mono tabular-nums">
                <thead className="bg-[#14213D]/[0.04] border-b border-[#14213D]/22 text-[#14213D]/78 font-sans sticky top-0">
                  <tr>
                    <th className="py-2 px-3 text-left font-medium">Table</th>
                    <th className="py-2 px-3 text-left font-medium">Stable Record ID</th>
                    <th className="py-2 px-3 text-left font-medium">Status</th>
                    <th className="py-2 px-3 text-right font-medium">Attempts</th>
                    <th className="py-2 px-3 text-left font-medium">Queued (UTC)</th>
                    <th className="py-2 px-3 text-left font-medium">Last Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#14213D]/12">
                  {syncStatus.recentQueue.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center font-sans text-[#14213D]/65">Sync queue is empty.</td>
                    </tr>
                  ) : (
                    syncStatus.recentQueue.map((item) => (
                      <tr key={item.id}>
                        <td className="py-2 px-3 text-[#14213D]">{item.tableName}</td>
                        <td className="py-2 px-3 text-[#14213D]/78">{item.recordId}</td>
                        <td className="py-2 px-3 font-sans">{item.status}</td>
                        <td className="py-2 px-3 text-right">{item.attempts}</td>
                        <td className="py-2 px-3 text-[#14213D]/65">{formatShortUtc(item.queuedAt)}</td>
                        <td className="py-2 px-3 font-sans text-[#14213D]/65">{item.lastError ?? '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
