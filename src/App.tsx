import { useCallback, useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';
import type { CampusStateSnapshot, ZoneId } from '../shared/types.ts';
import { api } from './lib/api.ts';
import { AnomalyInvestigationView } from './components/AnomalyInvestigationView.tsx';
import { DataMiningLabView } from './components/DataMiningLabView.tsx';
import { DecisionLabView } from './components/DecisionLabView.tsx';
import { HistoricalResearchView } from './components/HistoricalResearchView.tsx';
import { LeakageInvestigationView } from './components/LeakageInvestigationView.tsx';
import { LiveCampusView } from './components/LiveCampusView.tsx';
import type { WorkspaceSection } from './components/LiveCampusView.tsx';
import { PredictiveIntelligenceView } from './components/PredictiveIntelligenceView.tsx';
import { ReportsEvidenceView } from './components/ReportsEvidenceView.tsx';
import { SensorControlView } from './components/SensorControlView.tsx';
import { SmartAlertCentreView } from './components/SmartAlertCentreView.tsx';
import { SustainabilityView } from './components/SustainabilityView.tsx';
import { WokwiTelemetryPanel } from './components/WokwiTelemetryPanel.tsx';

const WORKSPACE_SECTIONS: Array<{ id: WorkspaceSection; label: string; group: string }> = [
  { id: 'campus', label: 'Live Virtual Campus', group: 'Monitoring' },
  { id: 'research', label: 'Research Dataset', group: 'Monitoring' },
  { id: 'anomalies', label: 'Anomaly Investigation', group: 'Investigation' },
  { id: 'predictions', label: 'Predictive Intelligence', group: 'Investigation' },
  { id: 'leakage', label: 'Water Leakage Investigation', group: 'Investigation' },
  { id: 'mining', label: 'Data Mining Laboratory', group: 'Analysis' },
  { id: 'decision', label: 'AI Decision Laboratory', group: 'Analysis' },
  { id: 'sustainability', label: 'Sustainability Intelligence', group: 'Analysis' },
  { id: 'alerts', label: 'Smart Alert Centre', group: 'Operations' },
  { id: 'sensors', label: 'Sensor Control Centre', group: 'Operations' },
  { id: 'reports', label: 'Reports and Evidence', group: 'Operations' },
];

const TOP_NAV_LINKS: Array<{ id: WorkspaceSection; label: string }> = [
  { id: 'campus', label: 'Campus' },
  { id: 'anomalies', label: 'Anomalies' },
  { id: 'alerts', label: 'Smart Alerts' },
  { id: 'leakage', label: 'Leakage' },
  { id: 'reports', label: 'Reports' },
];

export default function App() {
  const [section, setSection] = useState<WorkspaceSection>('campus');
  const [selectedZone, setSelectedZone] = useState<ZoneId>('washroom');
  const [anomalyZoneFilter, setAnomalyZoneFilter] = useState<ZoneId | 'all'>('all');
  const [snapshot, setSnapshot] = useState<CampusStateSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stepping, setStepping] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const showNotice = useCallback((msg?: string) => {
    if (!msg) return;
    setNotice(msg);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const loadInitial = useCallback(async () => {
    try {
      setError(null);
      const snap = await api.getState();
      setSnapshot(snap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach local backend API.');
    }
  }, []);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  useEffect(() => {
    const active = WORKSPACE_SECTIONS.find((s) => s.id === section);
    document.title =
      section === 'campus' || !active
        ? 'ECONEX – Intelligent Campus Resource & Sustainability System'
        : `${active.label} – ECONEX`;
  }, [section]);

  // Auto-stepping simulation loop controlled by backend autoRunning flag and speedMultiplier
  useEffect(() => {
    if (!snapshot?.autoRunning) return;
    const intervalMs = Math.max(900, Math.round(3600 / Math.max(1, snapshot.speedMultiplier)));
    const timer = setInterval(() => {
      api
        .stepSimulation(1)
        .then((res) => setSnapshot(res.snapshot))
        .catch(() => {});
    }, intervalMs);
    return () => clearInterval(timer);
  }, [snapshot?.autoRunning, snapshot?.speedMultiplier]);

  const handleSnapshotUpdate = useCallback(
    (next: CampusStateSnapshot, msg?: string) => {
      setSnapshot(next);
      showNotice(msg);
    },
    [showNotice],
  );

  const handleHeaderStep = async () => {
    setStepping(true);
    try {
      const res = await api.stepSimulation(1);
      handleSnapshotUpdate(
        res.snapshot,
        `Stepped simulation +1 interval (${res.addedCount} simulated reading${res.addedCount === 1 ? '' : 's'} logged locally).`,
      );
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Step failed.');
    } finally {
      setStepping(false);
    }
  };

  const handleNavigate = (target: WorkspaceSection, zoneId?: ZoneId) => {
    if (zoneId) {
      setSelectedZone(zoneId);
      setAnomalyZoneFilter(target === 'anomalies' ? zoneId : 'all');
    } else if (target === 'anomalies') {
      setAnomalyZoneFilter('all');
    }
    setSection(target);
    setDrawerOpen(false);
  };

  const groups = ['Monitoring', 'Investigation', 'Analysis', 'Operations'];

  const renderSidebarNav = () => (
    <div className="flex flex-col h-full justify-between">
      <div className="px-4 py-3 border-b border-[#F4EDE0]/15 bg-[#14213D]">
        <p className="text-[11px] font-medium text-[#F4EDE0] leading-snug">
          Intelligent Campus Resource &amp; Sustainability System
        </p>
        <p className="mt-0.5 font-mono text-[10px] text-[#FF6B5B]">
          Sense. Analyse. Predict. Sustain.
        </p>
      </div>
      <nav aria-label="Intelligence workspace sections" className="flex-1 p-3 space-y-5 overflow-y-auto">
        {groups.map((grp) => (
          <div key={grp} className="space-y-0.5">
            <p className="px-3 pb-1 text-[11px] font-medium text-[#F4EDE0]/60">{grp}</p>
            {WORKSPACE_SECTIONS.filter((s) => s.group === grp).map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavigate(item.id)}
                  className={`w-full text-left px-3 py-2 rounded text-[13px] transition-colors flex items-center justify-between gap-2 whitespace-nowrap ${
                    active
                      ? 'bg-[#FF6B5B] text-[#14213D] font-semibold'
                      : 'text-[#F4EDE0]/82 hover:bg-[#F4EDE0]/10 hover:text-[#F4EDE0]'
                  }`}
                >
                  <span className="truncate">{item.label}</span>
                  {item.id === 'leakage' && snapshot && snapshot.activeLeakagesCount > 0 && (
                    <span className={`font-mono tabular-nums text-[11px] font-semibold shrink-0 ${active ? 'text-[#14213D]' : 'text-[#FF6B5B]'}`}>
                      {snapshot.activeLeakagesCount}
                    </span>
                  )}
                  {item.id === 'anomalies' && snapshot && snapshot.activeAnomaliesCount > 0 && (
                    <span className={`font-mono tabular-nums text-[11px] shrink-0 ${active ? 'text-[#14213D]' : 'text-[#F4EDE0]/70'}`}>
                      {snapshot.activeAnomaliesCount}
                    </span>
                  )}
                  {item.id === 'alerts' && snapshot && snapshot.activeSmartAlertsCount > 0 && (
                    <span className={`font-mono tabular-nums text-[11px] font-semibold shrink-0 ${active ? 'text-[#14213D]' : 'text-[#FF6B5B]'}`}>
                      {snapshot.activeSmartAlertsCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {snapshot && (
        <div className="px-4 py-3.5 border-t border-[#F4EDE0]/15 text-[11px] text-[#F4EDE0]/75 space-y-1 bg-[#14213D]">
          <p className={`font-mono font-semibold ${snapshot.operatingMode === 'ONLINE SYNC AVAILABLE' ? 'text-[#FF6B5B]' : 'text-[#F4EDE0]'}`}>
            {snapshot.operatingMode}
          </p>
          <p className="font-mono tabular-nums text-[#F4EDE0]/65">
            SQLite: {snapshot.totalReadings} rows · Queue: {snapshot.pendingSyncCount}
          </p>
          <p className="font-mono text-[#FF6B5B]">Sensors: SIMULATED</p>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#14213D] text-[#14213D]">
      {/* Strict 3-Zone Top Bar: Single-element wordmark — 5 single-line nav links — 1 primary CTA */}
      <header className="sticky top-0 z-30 h-14 px-4 lg:px-6 bg-[#14213D] border-b border-[#F4EDE0]/15 flex items-center justify-between gap-8">
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setDrawerOpen((v) => !v)}
            aria-label="Toggle workspace menu"
            className="lg:hidden p-1.5 text-[#F4EDE0] hover:text-[#FF6B5B] rounded"
          >
            {drawerOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <a
            href="#campus"
            onClick={(e) => {
              e.preventDefault();
              handleNavigate('campus');
            }}
            title="ECONEX – Intelligent Campus Resource & Sustainability System — Sense. Analyse. Predict. Sustain."
            className="text-base font-semibold tracking-tight text-[#F4EDE0] hover:text-[#FF6B5B] transition-colors whitespace-nowrap shrink-0"
          >
            ECONEX
          </a>
        </div>

        <nav className="hidden md:flex items-center gap-6 text-[13px] font-medium text-[#F4EDE0]/80" aria-label="Primary sections">
          {TOP_NAV_LINKS.map((link) => (
            <a
              key={link.id}
              href={`#${link.id}`}
              onClick={(e) => {
                e.preventDefault();
                handleNavigate(link.id);
              }}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b ${
                section === link.id
                  ? 'text-[#F4EDE0] border-[#FF6B5B]'
                  : 'border-transparent hover:text-[#FF6B5B] hover:border-[#FF6B5B]/60'
              }`}
            >
              {link.label}
            </a>
          ))}
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            disabled={stepping || !snapshot}
            onClick={handleHeaderStep}
            className="px-4 py-2 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {stepping ? 'Stepping...' : 'Step +1 Hour'}
          </button>
        </div>
      </header>

      {/* Mobile slide-over workspace drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-20 lg:hidden flex pt-14">
          <aside className="w-64 bg-[#14213D] border-r border-[#F4EDE0]/15 h-full shadow-lg">
            {renderSidebarNav()}
          </aside>
          <button
            type="button"
            aria-label="Close workspace menu"
            onClick={() => setDrawerOpen(false)}
            className="flex-1 bg-[#14213D]/60"
          />
        </div>
      )}

      {/* Main Split Shell */}
      <div className="flex-1 flex min-h-0 bg-[#F4EDE0]">
        <aside className="hidden lg:block w-60 shrink-0 bg-[#14213D] border-r border-[#F4EDE0]/15 sticky top-14 h-[calc(100vh-3.5rem)]">
          {renderSidebarNav()}
        </aside>

        <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 py-6 bg-[#14213D]/[0.05] text-[#14213D]">
          {notice && (
            <div
              role="status"
              className="mb-4 px-4 py-2.5 bg-[#14213D] border border-[#FF6B5B]/60 rounded-md flex items-center justify-between gap-3 text-xs text-[#F4EDE0]"
            >
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)} className="text-[#FF6B5B] hover:text-[#F4EDE0] font-medium shrink-0">
                Dismiss
              </button>
            </div>
          )}

          {error ? (
            <div className="max-w-[1360px] mx-auto space-y-6">
              <div className="bg-[#F4EDE0] border border-[#FF6B5B] rounded-md p-5 flex flex-wrap items-start justify-between gap-4 text-sm">
                <div className="space-y-1.5 max-w-2xl">
                  <h1 className="font-semibold text-[#14213D] underline decoration-[#FF6B5B] decoration-2 underline-offset-2">
                    Static read-only mode — Node.js backend unavailable
                  </h1>
                  <p className="text-xs text-[#14213D]/80 leading-relaxed">
                    Could not reach <span className="font-mono">/api/state</span> ({error}). Static hosts such as GitHub Pages serve only the frontend bundle and cannot run the Express server, local SQLite database, ML training, or MQTT actuator bridge. Deploy with a Node.js host (such as Cloud Run, Render, or Railway) for full offline/SQLite and actuator features. Read-only Supabase views remain available below when <span className="font-mono">VITE_SUPABASE_URL</span> and <span className="font-mono">VITE_SUPABASE_PUBLISHABLE_KEY</span> are set at build time.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadInitial()}
                  className="px-4 py-2 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 shrink-0"
                >
                  Retry Connection
                </button>
              </div>
              {section === 'research' ? (
                <HistoricalResearchView />
              ) : (
                <>
                  <WokwiTelemetryPanel onSelectZone={setSelectedZone} />
                  <HistoricalResearchView compact onOpenFullView={() => handleNavigate('research')} />
                </>
              )}
            </div>
          ) : !snapshot ? (
            <div className="py-20 text-center text-sm text-[#14213D]/70">
              Initializing ECONEX local SQLite store and training Isolation Forest models...
            </div>
          ) : (
            <div className="max-w-[1360px] mx-auto">
              {section === 'campus' && (
                <LiveCampusView
                  snapshot={snapshot}
                  busy={stepping}
                  onSnapshotUpdate={handleSnapshotUpdate}
                  onNavigate={handleNavigate}
                  selectedZone={selectedZone}
                  onSelectZone={setSelectedZone}
                />
              )}
              {section === 'research' && <HistoricalResearchView />}
              {section === 'anomalies' && (
                <AnomalyInvestigationView
                  snapshot={snapshot}
                  initialZone={anomalyZoneFilter}
                  onSnapshotUpdate={handleSnapshotUpdate}
                />
              )}
              {section === 'predictions' && (
                <PredictiveIntelligenceView snapshot={snapshot} initialZone={selectedZone} />
              )}
              {section === 'leakage' && (
                <LeakageInvestigationView snapshot={snapshot} onSnapshotUpdate={handleSnapshotUpdate} />
              )}
              {section === 'mining' && <DataMiningLabView snapshot={snapshot} />}
              {section === 'decision' && <DecisionLabView snapshot={snapshot} onNotice={showNotice} />}
              {section === 'sustainability' && <SustainabilityView snapshot={snapshot} />}
              {section === 'alerts' && (
                <SmartAlertCentreView
                  snapshot={snapshot}
                  onSnapshotUpdate={handleSnapshotUpdate}
                  onNotice={showNotice}
                />
              )}
              {section === 'sensors' && (
                <SensorControlView snapshot={snapshot} onSnapshotUpdate={handleSnapshotUpdate} />
              )}
              {section === 'reports' && (
                <ReportsEvidenceView snapshot={snapshot} onSnapshotUpdate={handleSnapshotUpdate} />
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
