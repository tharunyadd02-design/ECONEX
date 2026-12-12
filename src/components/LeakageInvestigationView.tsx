import { useEffect, useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import type { CampusStateSnapshot, LeakageInvestigation, LeakageStatus, ZoneId } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import {
  confidenceDisplay,
  formatDisposition,
  formatNum,
  formatShortUtc,
  formatSourceTag,
  formatUtcTimestamp,
} from '../lib/format.ts';

interface LeakageInvestigationViewProps {
  snapshot: CampusStateSnapshot;
  onSnapshotUpdate: (snap: CampusStateSnapshot, notice?: string) => void;
}

export function LeakageInvestigationView({ snapshot, onSnapshotUpdate }: LeakageInvestigationViewProps) {
  const [investigations, setInvestigations] = useState<LeakageInvestigation[]>(snapshot.activeLeakages);
  const [latestWater, setLatestWater] = useState<Record<ZoneId, number>>({
    classroom: 0,
    lab: 0,
    washroom: 0,
    seminar: 0,
    canteen: 0,
  });
  const [sharedTotal, setSharedTotal] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusDraft, setStatusDraft] = useState<LeakageStatus>('open');
  const [noteDraft, setNoteDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const res = await api.getLeakages();
    setInvestigations(res.investigations);
    setLatestWater(res.latestWaterByZone);
    setSharedTotal(res.sharedTrunkTotalLph);
    setSelectedId((prev) => {
      if (prev && res.investigations.some((i) => i.id === prev)) return prev;
      return res.investigations[0]?.id ?? null;
    });
  };

  useEffect(() => {
    void load();
  }, [snapshot.totalReadings, snapshot.simulationClock]);

  const selected = investigations.find((i) => i.id === selectedId) ?? investigations[0] ?? null;

  useEffect(() => {
    if (selected) {
      setStatusDraft(selected.status);
      setNoteDraft(selected.analystNote);
    }
  }, [selected?.id]);

  const handleInject = async (preset: string, hours = 4) => {
    setBusy(true);
    try {
      const res = await api.triggerScenario(preset, hours);
      onSnapshotUpdate(res.snapshot, res.message);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const handleScan = async () => {
    setBusy(true);
    try {
      const res = await api.scanLeakages();
      setInvestigations(res.investigations);
      const snap = await api.getState();
      onSnapshotUpdate(snap, `Scanned ${res.scannedReadings} stored readings across all water branches and trunk MAIN-W2.`);
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await api.updateLeakage(selected.id, statusDraft, noteDraft);
      await load();
      const snap = await api.getState();
      onSnapshotUpdate(snap, `Updated water investigation ${selected.id} to ${formatDisposition(statusDraft)}.`);
    } finally {
      setBusy(false);
    }
  };

  const openCases = investigations.filter((i) => i.status !== 'resolved');
  const zoneEstWaste = openCases
    .filter((i) => i.scope === 'zone')
    .reduce((s, i) => s + i.estimatedWastedLitres, 0);
  const sharedAlertOpen = openCases.some((i) => i.scope === 'shared_pipeline');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 bg-[#14213D] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
        <div>
          <h1 className="text-2xl font-semibold text-[#F4EDE0]">Water Leakage Investigation</h1>
          <p className="mt-1 text-sm text-[#F4EDE0]/82">
            Monitors persistent water-flow streaks, off-hours consumption, zero-occupancy draw, baseline surges, and cross-zone correlation on shared trunk <span className="font-mono text-[#F4EDE0]">MAIN-W2</span>. Virtual sensors flag <span className="font-mono text-xs text-[#FF6B5B]">POSSIBLE LEAKAGE</span> or <span className="font-mono text-xs text-[#FF6B5B]">SIMULATED LEAKAGE SCENARIO</span> only — physical inspection is required to confirm any pipe leak.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={handleScan}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
          <span>Run Leakage Scan</span>
        </button>
      </div>

      {/* Simulated Leakage Scenario Test Bench */}
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md px-4 py-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-[#14213D]/65 font-medium mr-2">Test scenarios (+4h):</span>
        <button
          type="button"
          disabled={busy}
          onClick={() => handleInject('washroom_night_leak', 4)}
          className="px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-50 whitespace-nowrap"
        >
          Washroom Night Leak
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => handleInject('canteen_continuous_leak', 4)}
          className="px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-50 whitespace-nowrap"
        >
          Canteen Continuous Leak
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => handleInject('shared_pipeline_leak', 4)}
          className="px-3 py-1.5 border border-[#FF6B5B] rounded bg-[#FF6B5B]/16 text-[#14213D] font-medium hover:bg-[#FF6B5B]/28 disabled:opacity-50 whitespace-nowrap"
        >
          Shared-Pipeline Leak (MAIN-W2)
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => handleInject('seminar_valve_drip', 4)}
          className="px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-50 whitespace-nowrap"
        >
          Seminar Valve Drip
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => handleInject('normal', 2)}
          className="ml-auto px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#14213D]/[0.04] text-[#14213D]/78 hover:text-[#14213D] disabled:opacity-50 whitespace-nowrap"
        >
          Clear Active Faults (+2h)
        </button>
      </div>

      {/* Campus Hydraulic Distribution Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-6 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md divide-y lg:divide-y-0 divide-x divide-[#14213D]/14 text-xs">
        <div className="px-4 py-3.5">
          <p className="font-mono text-[11px] text-[#14213D]/65">BRANCH-W1A</p>
          <p className="text-[#14213D] font-medium mt-0.5">Classroom</p>
          <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{formatNum(latestWater.classroom, 1)} <span className="text-[11px] font-normal text-[#14213D]/65">L/h</span></p>
        </div>
        <div className="px-4 py-3.5">
          <p className="font-mono text-[11px] text-[#14213D]/65">BRANCH-W1B</p>
          <p className="text-[#14213D] font-medium mt-0.5">Computer Lab</p>
          <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{formatNum(latestWater.lab, 1)} <span className="text-[11px] font-normal text-[#14213D]/65">L/h</span></p>
        </div>
        <div className="px-4 py-3.5">
          <p className="font-mono text-[11px] text-[#14213D]/65">BRANCH-W3</p>
          <p className="text-[#14213D] font-medium mt-0.5">Seminar Hall</p>
          <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{formatNum(latestWater.seminar, 1)} <span className="text-[11px] font-normal text-[#14213D]/65">L/h</span></p>
        </div>
        <div className={`px-4 py-3.5 ${sharedAlertOpen ? 'bg-[#FF6B5B]/16' : 'bg-[#14213D]/[0.06]'}`}>
          <p className={`font-mono text-[11px] ${sharedAlertOpen ? 'text-[#14213D] font-semibold' : 'text-[#14213D]'}`}>
            {sharedAlertOpen ? '✖ MAIN-W2 ALERT' : 'MAIN-W2 TRUNK'}
          </p>
          <p className="text-[#14213D] font-medium mt-0.5">Washroom + Canteen</p>
          <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{formatNum(sharedTotal, 1)} <span className="text-[11px] font-normal text-[#14213D]/65">L/h</span></p>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[#14213D]/65 text-[11px]">Open Cases</p>
          <p className="mt-2 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{openCases.length}</p>
          <p className="text-[11px] font-mono text-[#14213D]/65">{investigations.length} total logged</p>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[#14213D]/65 text-[11px]">Est. Excess Volume</p>
          <p className="mt-2 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{formatNum(zoneEstWaste, 1)} <span className="text-[11px] font-normal text-[#14213D]/65">L</span></p>
          <p className="text-[11px] font-mono text-[#14213D]/65">ESTIMATED</p>
        </div>
      </div>

      {/* Queue + Dossier */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-6 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#14213D]/14">
            <h2 className="text-sm font-semibold text-[#14213D]">Investigation History &amp; Active Cases</h2>
          </div>
          {investigations.length === 0 ? (
            <div className="p-6 text-xs text-[#14213D]">
              ● No persistent unusual water-flow patterns detected across stored records. Use a simulated test scenario above to inspect engine behavior.
            </div>
          ) : (
            <div className="divide-y divide-[#14213D]/12 max-h-[540px] overflow-y-auto">
              {investigations.map((item) => {
                const conf = confidenceDisplay(item.confidenceLevel);
                const isSel = selected?.id === item.id;
                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedId(item.id)}
                    className={`px-5 py-4 cursor-pointer text-xs space-y-1.5 transition-colors ${
                      isSel ? 'bg-[#FF6B5B]/14' : 'hover:bg-[#14213D]/[0.05]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-[#14213D]">
                        {item.label}
                      </span>
                      <span className="font-mono tabular-nums text-[#14213D]/65">
                        {formatDisposition(item.status)}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-[#14213D]">
                      {item.affectedZoneNames.join(' + ')} · <span className="font-normal text-[#14213D]/78">{item.waterBranch}</span>
                    </p>
                    <p className="font-mono tabular-nums text-[#14213D]/78">
                      {formatShortUtc(item.startTimestamp)} → {formatShortUtc(item.endTimestamp)} UTC ({item.durationHours}h) · Est. excess {formatNum(item.estimatedWastedLitres, 1)} L
                    </p>
                    <p className={`font-medium ${conf.colorClass}`}>
                      {conf.glyph} {conf.label} ({Math.round(item.confidenceScore * 100)}%) · {formatSourceTag(item.dataSource)}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <section className="xl:col-span-6 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
          {!selected ? (
            <div className="p-6 text-xs text-[#14213D]/65">Select a case to view its hydraulic indicators, evidence, and physical inspection guidance.</div>
          ) : (
            <div className="divide-y divide-[#14213D]/14 text-xs">
              <div className="p-5">
                <p className="font-mono text-[#14213D] font-semibold">
                  {selected.label} · {selected.scope === 'shared_pipeline' ? 'SHARED PIPELINE CORRELATION' : 'SINGLE BRANCH PATTERN'}
                </p>
                <h2 className="mt-1 text-lg font-semibold text-[#14213D]">{selected.affectedZoneNames.join(' + ')}</h2>
                <p className="mt-0.5 text-[#14213D]/78">
                  {selected.waterBranch} · Sensors: <span className="font-mono">{selected.affectedSensors.join(', ')}</span>
                </p>
                <p className="mt-1 font-mono tabular-nums text-[#14213D]/65">
                  Window: {formatUtcTimestamp(selected.startTimestamp)} → {formatUtcTimestamp(selected.endTimestamp)}
                </p>
              </div>

              <div className="px-5 py-4 grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div>
                  <span className="text-[#14213D]/65 block">Observed total</span>
                  <span className="font-mono font-semibold tabular-nums text-base text-[#14213D]">{formatNum(selected.observedTotalLitres, 1)} L</span>
                </div>
                <div>
                  <span className="text-[#14213D]/65 block">Expected total</span>
                  <span className="font-mono font-semibold tabular-nums text-base text-[#14213D]/78">{formatNum(selected.expectedTotalLitres, 1)} L</span>
                </div>
                <div>
                  <span className="text-[#14213D]/65 block">Est. wasted</span>
                  <span className="font-mono font-semibold tabular-nums text-base text-[#14213D]">{formatNum(selected.estimatedWastedLitres, 1)} L</span>
                </div>
                <div>
                  <span className="text-[#14213D]/65 block">Zero-occ / Off-hrs</span>
                  <span className="font-mono font-semibold tabular-nums text-base text-[#14213D]">{selected.zeroOccupancyHours}h / {selected.offHoursCount}h</span>
                </div>
              </div>

              <div className="p-5 space-y-2">
                <h3 className="font-semibold text-[#14213D]">Triggered Hydraulic Indicators</h3>
                <ul className="space-y-1 text-[#14213D]/85 list-disc pl-4">
                  {selected.indicators.map((ind, i) => (
                    <li key={i}>{ind}</li>
                  ))}
                </ul>
              </div>

              <div className="p-5 space-y-2">
                <h3 className="font-semibold text-[#14213D]">Empirical Evidence</h3>
                <ul className="space-y-1 text-[#14213D]/85 list-disc pl-4 leading-relaxed">
                  {selected.evidence.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              </div>

              <div className="p-5 space-y-2 bg-[#14213D]/[0.04]">
                <h3 className="font-semibold text-[#14213D]">Alternative Hypotheses <span className="font-normal text-[#14213D]/65">· Physical check required</span></h3>
                <ul className="space-y-1 text-[#14213D]/85 list-disc pl-4 leading-relaxed">
                  {selected.hypotheses.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              </div>

              <div className="p-5 space-y-2">
                <h3 className="font-semibold text-[#14213D]">Recommended Physical Inspection</h3>
                <p className="text-[#14213D] leading-relaxed">{selected.recommendation}</p>
              </div>

              <div className="p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="leak-status" className="font-semibold text-[#14213D]">Investigation Status</label>
                  <select
                    id="leak-status"
                    value={statusDraft}
                    onChange={(e) => setStatusDraft(e.target.value as LeakageStatus)}
                    className="px-2.5 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D]"
                  >
                    <option value="open">Open</option>
                    <option value="inspection_scheduled">Inspection scheduled</option>
                    <option value="resolved">Resolved</option>
                  </select>
                </div>
                <textarea
                  rows={2}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="Log valve isolation outcome or technician dispatch note..."
                  className="w-full px-3 py-2 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] resize-none"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSave}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 font-medium text-[#F4EDE0] bg-[#14213D] rounded hover:bg-[#14213D]/88 disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Update Investigation</span>
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
