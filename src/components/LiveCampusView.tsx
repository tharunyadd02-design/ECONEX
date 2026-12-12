import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowRight,
  Database,
  FastForward,
  HardDrive,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  StepForward,
  WifiOff,
} from 'lucide-react';
import type { CampusStateSnapshot, DayType, ZoneId } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import type { TimelinePoint } from '../lib/api.ts';
import { formatNum, formatShortUtc, formatSourceTag, formatUtcTimestamp, severityDisplay } from '../lib/format.ts';
import { getSupabaseClient } from '../lib/supabase.ts';
import {
  APP_ZONE_TO_SUPABASE_ZONE_ID,
  WOKWI_METRIC_LABELS,
  buildWokwiTimelineSeries,
  buildWokwiZoneComparison,
  fetchWokwiTelemetry,
} from '../lib/wokwiTelemetry.ts';
import type {
  WokwiTelemetrySnapshot,
  WokwiTimelineMetric,
  WokwiTimelineWindow,
} from '../lib/wokwiTelemetry.ts';
import { CampusBlueprint } from './CampusBlueprint.tsx';
import type { BlueprintLayer } from './CampusBlueprint.tsx';
import { HistoricalResearchView } from './HistoricalResearchView.tsx';
import { ResourceControlPanel } from './ResourceControlPanel.tsx';
import { WokwiTelemetryPanel } from './WokwiTelemetryPanel.tsx';
import type { WokwiLoadStatus, WokwiSharedState } from './WokwiTelemetryPanel.tsx';

export type WorkspaceSection =
  | 'campus'
  | 'research'
  | 'anomalies'
  | 'predictions'
  | 'leakage'
  | 'mining'
  | 'decision'
  | 'sustainability'
  | 'alerts'
  | 'sensors'
  | 'reports';

export type CampusDataSourceMode = 'sqlite' | 'supabase';

interface LiveCampusViewProps {
  snapshot: CampusStateSnapshot;
  busy: boolean;
  onSnapshotUpdate: (snap: CampusStateSnapshot, notice?: string) => void;
  onNavigate: (section: WorkspaceSection, zoneId?: ZoneId) => void;
  selectedZone: ZoneId;
  onSelectZone: (zoneId: ZoneId) => void;
}

const SCENARIO_PRESETS = [
  { value: 'normal', label: 'Normal baseline (clear faults)' },
  { value: 'classroom_hvac_waste', label: 'Classroom · Empty-room HVAC waste' },
  { value: 'lab_overnight_load', label: 'Lab · Overnight workstations left on' },
  { value: 'washroom_night_leak', label: 'Washroom · Simulated leakage scenario' },
  { value: 'canteen_continuous_leak', label: 'Canteen · Simulated continuous leak' },
  { value: 'shared_pipeline_leak', label: 'MAIN-W2 · Shared-pipeline leak (Z-03 + Z-05)' },
  { value: 'seminar_valve_drip', label: 'Seminar Hall · Stuck valve drip' },
  { value: 'canteen_peak_surge', label: 'Canteen · Equipment power surge' },
];

const SUPABASE_BASE_METRICS: WokwiTimelineMetric[] = [
  'electricity_usage',
  'water_flow',
  'temperature',
  'humidity',
  'light_level',
];

const AUTO_REFRESH_MS = 10_000;

export function LiveCampusView({
  snapshot,
  busy,
  onSnapshotUpdate,
  onNavigate,
  selectedZone,
  onSelectZone,
}: LiveCampusViewProps) {
  const [dataSourceMode, setDataSourceMode] = useState<CampusDataSourceMode>('sqlite');
  const [layer, setLayer] = useState<BlueprintLayer>('all');
  const [timelineScope, setTimelineScope] = useState<ZoneId | 'all'>('all');
  const [timelineChannel, setTimelineChannel] = useState<'electricity' | 'water'>('electricity');
  const [timelineHours, setTimelineHours] = useState<24 | 48 | 72>(48);
  const [timeline, setTimeline] = useState<TimelinePoint[]>([]);
  const [preset, setPreset] = useState('shared_pipeline_leak');
  const [seedInput, setSeedInput] = useState(String(snapshot.globalSeed));
  const [localBusy, setLocalBusy] = useState(false);

  // Shared read-only Supabase (Wokwi SIMULATED) telemetry state
  const [wokwiStatus, setWokwiStatus] = useState<WokwiLoadStatus>('loading');
  const [wokwiRefreshing, setWokwiRefreshing] = useState(false);
  const [wokwiAutoRefresh, setWokwiAutoRefresh] = useState(false);
  const [wokwiError, setWokwiError] = useState<string | null>(null);
  const [wokwiSnapshot, setWokwiSnapshot] = useState<WokwiTelemetrySnapshot | null>(null);
  const [supaMetric, setSupaMetric] = useState<WokwiTimelineMetric>('electricity_usage');
  const [supaWindow, setSupaWindow] = useState<WokwiTimelineWindow>('all');
  const [browserOffline, setBrowserOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  useEffect(() => {
    setSeedInput(String(snapshot.globalSeed));
  }, [snapshot.globalSeed]);

  useEffect(() => {
    const onOffline = () => setBrowserOffline(true);
    const onOnline = () => setBrowserOffline(false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  const loadWokwi = useCallback(async (forceRefresh = false, silent = false) => {
    if (silent) setWokwiRefreshing(true);
    else setWokwiStatus('loading');
    setWokwiError(null);

    try {
      const resolution = await getSupabaseClient(forceRefresh);
      if (resolution.config.blockedReason) {
        setWokwiStatus('blocked');
        setWokwiError(resolution.config.blockedReason);
        setWokwiSnapshot(null);
        return;
      }
      if (!resolution.client || !resolution.config.configured) {
        setWokwiStatus('unconfigured');
        setWokwiSnapshot(null);
        return;
      }
      const data = await fetchWokwiTelemetry(resolution.client);
      setWokwiSnapshot(data);
      setWokwiStatus('ready');
    } catch (err) {
      setWokwiStatus('error');
      setWokwiError(
        err instanceof Error
          ? err.message
          : 'Unable to reach Supabase sensor_readings. You can continue working in Local Offline (SQLite) mode.',
      );
    } finally {
      setWokwiRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadWokwi(false, false);
  }, [loadWokwi]);

  useEffect(() => {
    if (!wokwiAutoRefresh) return;
    const id = window.setInterval(() => {
      void loadWokwi(false, true);
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [wokwiAutoRefresh, loadWokwi]);

  const handleSelectDataSource = (mode: CampusDataSourceMode) => {
    setDataSourceMode(mode);
    if (mode === 'supabase') {
      void loadWokwi(false, wokwiStatus === 'ready');
    }
  };

  useEffect(() => {
    let active = true;
    api
      .getTimeline(timelineScope, timelineHours)
      .then((res) => {
        if (active) setTimeline(res.timeline);
      })
      .catch(() => {
        // handled silently on refresh tick
      });
    return () => {
      active = false;
    };
  }, [timelineScope, timelineHours, snapshot.totalReadings, snapshot.simulationClock]);

  const isSupabaseMode = dataSourceMode === 'supabase';
  const isWorking = busy || localBusy;

  // Local SQLite derived aggregates
  const latestValues = snapshot.zones.map((z) => snapshot.latestByZone[z.zoneId]);
  const totalElec = latestValues.reduce((sum, r) => sum + (r?.electricityKwh ?? 0), 0);
  const totalWater = latestValues.reduce((sum, r) => sum + (r?.waterLitres ?? 0), 0);
  const totalOcc = latestValues.reduce((sum, r) => sum + (r?.occupancy ?? 0), 0);
  const runningCount = snapshot.sensors.filter((s) => s.status === 'running').length;

  const selectedMeta = snapshot.zones.find((z) => z.zoneId === selectedZone) ?? snapshot.zones[0];
  const scopeMeta =
    timelineScope === 'all' ? null : (snapshot.zones.find((z) => z.zoneId === timelineScope) ?? selectedMeta);
  const selectedSensor = snapshot.sensors.find((s) => s.zoneId === selectedZone) ?? snapshot.sensors[0];
  const selectedReading = snapshot.latestByZone[selectedZone];
  const selectedAnomalies = snapshot.recentAnomalies.filter((a) => a.zoneId === selectedZone).slice(0, 4);

  // Supabase (Wokwi SIMULATED) derived aggregates — strictly from real fetched rows, never fabricated
  const supaSelectedZone = wokwiSnapshot?.byAppZone[selectedZone] ?? null;
  const supaSelectedZoneId = APP_ZONE_TO_SUPABASE_ZONE_ID[selectedZone];
  const supaSelectedAlerts = useMemo(
    () => (wokwiSnapshot?.alerts ?? []).filter((a) => a.appZoneId === selectedZone).slice(0, 5),
    [wokwiSnapshot, selectedZone],
  );

  const supaSummary = useMemo(() => {
    const zones = wokwiSnapshot?.zones ?? [];
    const elec = zones.map((z) => z.electricityUsage).filter((v): v is NonNullable<typeof v> => v !== null);
    const water = zones.map((z) => z.waterFlow).filter((v): v is NonNullable<typeof v> => v !== null);
    const temp = zones.map((z) => z.temperature).filter((v): v is NonNullable<typeof v> => v !== null);
    const hum = zones.map((z) => z.humidity).filter((v): v is NonNullable<typeof v> => v !== null);
    const light = zones.map((z) => z.lightLevel).filter((v): v is NonNullable<typeof v> => v !== null);
    const hasOccupancy = zones.some((z) => z.occupancy !== null);
    return {
      elecSum: elec.length > 0 ? elec.reduce((s, r) => s + r.value, 0) : null,
      elecCount: elec.length,
      elecUnit: elec[0]?.unit ?? 'kWh',
      waterSum: water.length > 0 ? water.reduce((s, r) => s + r.value, 0) : null,
      waterCount: water.length,
      waterUnit: water[0]?.unit ?? 'L/min',
      tempAvg: temp.length > 0 ? temp.reduce((s, r) => s + r.value, 0) / temp.length : null,
      tempCount: temp.length,
      tempUnit: temp[0]?.unit ?? '°C',
      humAvg: hum.length > 0 ? hum.reduce((s, r) => s + r.value, 0) / hum.length : null,
      humUnit: hum[0]?.unit ?? '%',
      lightAvg: light.length > 0 ? light.reduce((s, r) => s + r.value, 0) / light.length : null,
      lightUnit: light[0]?.unit ?? 'lux',
      hasOccupancy,
    };
  }, [wokwiSnapshot]);

  const supaMetricOptions: WokwiTimelineMetric[] = useMemo(
    () => (supaSummary.hasOccupancy ? [...SUPABASE_BASE_METRICS, 'occupancy'] : SUPABASE_BASE_METRICS),
    [supaSummary.hasOccupancy],
  );

  const supaTimeline = useMemo(
    () =>
      buildWokwiTimelineSeries(wokwiSnapshot?.samples ?? [], {
        scope: timelineScope,
        metric: supaMetric,
        windowHours: supaWindow,
      }),
    [wokwiSnapshot, timelineScope, supaMetric, supaWindow],
  );

  const supaComparison = useMemo(
    () => buildWokwiZoneComparison(wokwiSnapshot?.zones ?? [], supaMetric),
    [wokwiSnapshot, supaMetric],
  );

  const wokwiSharedState: WokwiSharedState = useMemo(
    () => ({
      status: wokwiStatus,
      refreshing: wokwiRefreshing,
      autoRefresh: wokwiAutoRefresh,
      errorMessage: wokwiError,
      snapshot: wokwiSnapshot,
      onRefresh: () => void loadWokwi(true, wokwiStatus === 'ready'),
      onToggleAutoRefresh: () => setWokwiAutoRefresh((prev) => !prev),
    }),
    [wokwiStatus, wokwiRefreshing, wokwiAutoRefresh, wokwiError, wokwiSnapshot, loadWokwi],
  );

  const supaHasRows = Boolean(wokwiSnapshot && wokwiSnapshot.readingRowsLoaded > 0);
  const supaLineColor = supaMetric === 'water_flow' || supaMetric === 'temperature' ? '#FF6B5B' : '#14213D';

  const handleToggleAuto = async () => {
    setLocalBusy(true);
    try {
      const next = await api.updateSimulationConfig({ autoRunning: !snapshot.autoRunning });
      onSnapshotUpdate(next, next.autoRunning ? 'Continuous virtual sensor ticking started.' : 'Continuous ticking paused.');
    } finally {
      setLocalBusy(false);
    }
  };

  const handleStep = async (steps: number) => {
    setLocalBusy(true);
    try {
      const res = await api.stepSimulation(steps);
      onSnapshotUpdate(res.snapshot, `Advanced clock by ${steps} sampling step(s); stored ${res.addedCount} simulated readings.`);
    } finally {
      setLocalBusy(false);
    }
  };

  const handleSpeed = async (speed: number) => {
    const next = await api.updateSimulationConfig({ speedMultiplier: speed });
    onSnapshotUpdate(next);
  };

  const handleDayType = async (dayTypeOverride: DayType | 'auto') => {
    const next = await api.updateSimulationConfig({ dayTypeOverride });
    onSnapshotUpdate(next, `Day-type schedule set to ${dayTypeOverride}.`);
  };

  const handleApplyScenario = async () => {
    setLocalBusy(true);
    try {
      const res = await api.triggerScenario(preset, 4);
      onSnapshotUpdate(res.snapshot, `${res.message} (+${res.readingsAdded} simulated rows generated).`);
    } finally {
      setLocalBusy(false);
    }
  };

  const handleReseed = async () => {
    const parsed = Number(seedInput);
    const safe = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 202604;
    setLocalBusy(true);
    try {
      const res = await api.reseed(safe, 168, true);
      onSnapshotUpdate(res.snapshot, `Rebuilt 7-day SQLite baseline with deterministic seed ${res.seed} and retrained Isolation Forests.`);
    } finally {
      setLocalBusy(false);
    }
  };

  const handleToggleZoneSensor = async () => {
    setLocalBusy(true);
    try {
      const nextStatus = selectedSensor.status === 'running' ? 'paused' : 'running';
      const res = await api.updateSensor(selectedZone, { status: nextStatus });
      onSnapshotUpdate(res.snapshot, `${selectedSensor.sensorId} set to ${nextStatus}.`);
    } finally {
      setLocalBusy(false);
    }
  };

  const handleEmitZoneOnce = async () => {
    setLocalBusy(true);
    try {
      const res = await api.emitSingleSensor(selectedZone);
      onSnapshotUpdate(res.snapshot, `Emitted one simulated reading for ${selectedMeta.name}.`);
    } finally {
      setLocalBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Page Title, Data Source Switcher & Blueprint Overlay Selector */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-gradient-to-r from-[#14213D] via-[#14213D] via-68% to-[#FF6B5B] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
        <div>
          <p className="text-xs font-medium text-[#FF6B5B] mb-1">
            ECONEX – Intelligent Campus Resource &amp; Sustainability System · Sense. Analyse. Predict. Sustain.
          </p>
          <h1 className="text-2xl font-semibold text-[#F4EDE0]">Live Virtual Campus</h1>
          {isSupabaseMode ? (
            <p className="mt-1 text-sm text-[#F4EDE0]/82">
              Source: <span className="font-mono text-[#F4EDE0]">Supabase ({wokwiSnapshot?.zonesTableUsed ?? 'campus_zones'} · sensor_readings)</span>
              <span className="mx-2 text-[#F4EDE0]/45" aria-hidden="true">·</span>
              <span className="tabular-nums">{wokwiSnapshot?.activeZoneCount ?? 0} of 5 zones reporting</span>
              <span className="mx-2 text-[#F4EDE0]/45" aria-hidden="true">·</span>
              <span className="font-mono text-xs text-[#FF6B5B]">
                {wokwiSnapshot?.latestRecordedAt
                  ? `SIMULATED · Latest ${formatUtcTimestamp(wokwiSnapshot.latestRecordedAt)}`
                  : 'SIMULATED · No uploads visible yet'}
              </span>
            </p>
          ) : (
            <p className="mt-1 text-sm text-[#F4EDE0]/82">
              Simulated clock: <span className="font-mono tabular-nums text-[#F4EDE0]">{formatUtcTimestamp(snapshot.simulationClock)}</span>
              <span className="mx-2 text-[#F4EDE0]/45" aria-hidden="true">·</span>
              <span>{runningCount} of 5 virtual sensors active</span>
              <span className="mx-2 text-[#F4EDE0]/45" aria-hidden="true">·</span>
              <span className="font-mono text-xs text-[#FF6B5B]">All virtual outputs labelled SIMULATED</span>
            </p>
          )}
        </div>

        <div className="flex flex-col items-start lg:items-end gap-2">
          {/* Primary Data Source Switcher */}
          <div
            className="inline-flex items-center p-0.5 bg-[#14213D] border border-[#F4EDE0]/35 rounded-md"
            role="group"
            aria-label="Live Virtual Campus data source"
          >
            <button
              type="button"
              aria-pressed={!isSupabaseMode}
              onClick={() => handleSelectDataSource('sqlite')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                !isSupabaseMode
                  ? 'bg-[#F4EDE0] text-[#14213D] font-semibold'
                  : 'text-[#F4EDE0]/82 hover:text-[#F4EDE0]'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Local Offline (SQLite)</span>
            </button>
            <button
              type="button"
              aria-pressed={isSupabaseMode}
              onClick={() => handleSelectDataSource('supabase')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                isSupabaseMode
                  ? 'bg-[#FF6B5B] text-[#14213D] font-semibold'
                  : 'text-[#F4EDE0]/82 hover:text-[#F4EDE0]'
              }`}
            >
              <Database className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Supabase (Wokwi SIMULATED)</span>
            </button>
          </div>

          {/* Blueprint layer selector (interactive segmented buttons) */}
          <div className="inline-flex items-center p-0.5 bg-[#14213D] border border-[#F4EDE0]/25 rounded-md" role="group" aria-label="Blueprint layer overlay">
            {(
              [
                ['all', 'All Layers'],
                ['electricity', 'Electricity'],
                ['water', 'Water Mains'],
                ['anomalies', 'Anomalies'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setLayer(id)}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  layer === id ? 'bg-[#FF6B5B] text-[#14213D] font-semibold' : 'text-[#F4EDE0]/82 hover:text-[#F4EDE0]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Mode-Specific Control Strip */}
      {isSupabaseMode ? (
        <div className="space-y-3">
          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-[#14213D]">
              <span className="font-semibold">Supabase Read-Only Mode</span>
              <span aria-hidden="true" className="text-[#14213D]/40">·</span>
              <span className="font-mono text-[11px] text-[#14213D]/78">
                Publishable key · RLS enforced · source_type = SIMULATED
              </span>
              {wokwiSnapshot && (
                <>
                  <span aria-hidden="true" className="text-[#14213D]/40">·</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#14213D]/78">
                    {(wokwiSnapshot.totalReadingCount ?? wokwiSnapshot.readingRowsLoaded).toLocaleString('en-US')} rows in sensor_readings
                  </span>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={wokwiAutoRefresh}
                onClick={wokwiSharedState.onToggleAutoRefresh}
                className={`px-3 py-1.5 font-medium rounded border transition-colors whitespace-nowrap ${
                  wokwiAutoRefresh
                    ? 'bg-[#14213D] text-[#F4EDE0] border-[#14213D]'
                    : 'bg-[#F4EDE0] text-[#14213D] border-[#14213D]/30 hover:border-[#FF6B5B]'
                }`}
              >
                {wokwiAutoRefresh ? 'Auto-Refresh: ON (10s)' : 'Auto-Refresh: OFF'}
              </button>
              <button
                type="button"
                disabled={wokwiStatus === 'loading' || wokwiRefreshing}
                onClick={wokwiSharedState.onRefresh}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${wokwiStatus === 'loading' || wokwiRefreshing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Refresh Supabase</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectDataSource('sqlite')}
                className="px-3 py-1.5 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:border-[#FF6B5B] whitespace-nowrap"
              >
                Use Offline (SQLite)
              </button>
            </div>
          </div>

          {browserOffline && (
            <div
              role="alert"
              className="bg-[#FF6B5B]/16 border border-[#FF6B5B] rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#14213D]"
            >
              <div className="flex items-center gap-2">
                <WifiOff className="w-4 h-4 text-[#FF6B5B] shrink-0" aria-hidden="true" />
                <span>
                  Your browser appears offline. Live Supabase readings cannot refresh until connectivity returns.
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleSelectDataSource('sqlite')}
                className="px-3 py-1.5 font-semibold text-[#F4EDE0] bg-[#14213D] rounded hover:bg-[#14213D]/88 whitespace-nowrap"
              >
                Fall Back to Local Offline (SQLite)
              </button>
            </div>
          )}

          {(wokwiStatus === 'error' || wokwiStatus === 'blocked' || wokwiStatus === 'unconfigured') && (
            <div
              role="alert"
              className="bg-[#FF6B5B]/16 border border-[#FF6B5B] rounded-md px-4 py-3 flex flex-wrap items-start justify-between gap-3 text-xs text-[#14213D]"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-[#FF6B5B] mt-0.5 shrink-0" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold text-[#14213D]">
                    {wokwiStatus === 'unconfigured'
                      ? 'Supabase public environment variables are not configured.'
                      : wokwiStatus === 'blocked'
                        ? 'Supabase browser configuration blocked for safety.'
                        : 'Could not connect to Supabase sensor_readings.'}
                  </p>
                  <p className="text-[#14213D]/82">
                    {wokwiError ??
                      'Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in environment secrets, or continue offline with SQLite. No fake Supabase readings are generated.'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={wokwiSharedState.onRefresh}
                  className="px-3 py-1.5 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:border-[#14213D]"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectDataSource('sqlite')}
                  className="px-3 py-1.5 font-semibold text-[#F4EDE0] bg-[#14213D] rounded hover:bg-[#14213D]/88"
                >
                  Switch to Offline (SQLite)
                </button>
              </div>
            </div>
          )}

          {wokwiStatus === 'ready' && wokwiSnapshot && !supaHasRows && (
            <div className="bg-[#F4EDE0] border border-[#14213D]/30 border-l-4 border-l-[#FF6B5B] rounded-md px-4 py-3 text-xs text-[#14213D] space-y-1">
              <p className="font-semibold">
                Connected to Supabase ({wokwiSnapshot.zonesTableUsed}: {wokwiSnapshot.zones.length} zones verified) — no real SIMULATED ESP32 readings found in <span className="font-mono">sensor_readings</span> yet.
              </p>
              <p className="text-[#14213D]/78">
                The schematic, zone inspector, metric cards, and charts intentionally display empty placeholders (<span className="font-mono">—</span>) rather than fake numbers. Upload rows from your ESP32 (such as <span className="font-mono">Classroom_temperature</span>, <span className="font-mono">Laboratory_electricity_usage</span>, <span className="font-mono">Washroom_water_flow</span>, <span className="font-mono">SeminarHall_humidity</span>, <span className="font-mono">Canteen_light_level</span> with <span className="font-mono">source_type = &apos;SIMULATED&apos;</span>), or switch back to <strong>Local Offline (SQLite)</strong> to inspect the offline simulation.
              </p>
              {wokwiSnapshot.unmappedSensorTypes.length > 0 && (
                <p className="font-mono text-[11px] text-[#14213D]">
                  Returned {wokwiSnapshot.rawRowsReturned} row(s) with unrecognized sensor_type names: {wokwiSnapshot.unmappedSensorTypes.join(', ')}
                </p>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md px-4 py-3 flex flex-wrap items-center gap-x-5 gap-y-3 text-xs">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isWorking}
              onClick={handleToggleAuto}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                snapshot.autoRunning
                  ? 'bg-[#14213D] text-[#F4EDE0] border-[#14213D]'
                  : 'bg-[#14213D] text-[#F4EDE0] border-[#14213D]/30 hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B]'
              }`}
            >
              {snapshot.autoRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{snapshot.autoRunning ? 'Pause Stream' : 'Start Stream'}</span>
            </button>
            <button
              type="button"
              disabled={isWorking}
              onClick={() => handleStep(1)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <StepForward className="w-3.5 h-3.5" />
              <span>+1h</span>
            </button>
            <button
              type="button"
              disabled={isWorking}
              onClick={() => handleStep(6)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <FastForward className="w-3.5 h-3.5" />
              <span>+6h</span>
            </button>
          </div>

          <div className="h-5 w-px bg-[#14213D]/14 hidden xl:block" aria-hidden="true" />

          <div className="flex items-center gap-2">
            <span className="text-[#14213D]/65">Speed</span>
            <div className="inline-flex bg-[#14213D]/[0.08] rounded p-0.5 border border-[#14213D]/14">
              {[1, 2, 5].map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => handleSpeed(sp)}
                  className={`px-2 py-1 font-mono tabular-nums rounded text-[11px] whitespace-nowrap ${
                    snapshot.speedMultiplier === sp ? 'bg-[#14213D] text-[#F4EDE0] font-medium' : 'text-[#14213D]/78'
                  }`}
                >
                  {sp}x
                </button>
              ))}
            </div>
            <label className="sr-only" htmlFor="global-day-type">Day type override</label>
            <select
              id="global-day-type"
              value={snapshot.dayTypeOverride}
              onChange={(e) => handleDayType(e.target.value as DayType | 'auto')}
              className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-xs text-[#14213D]"
            >
              <option value="auto">Schedule: Auto calendar</option>
              <option value="weekday">Force: Weekday</option>
              <option value="weekend">Force: Weekend</option>
              <option value="holiday">Force: Holiday</option>
            </select>
          </div>

          <div className="h-5 w-px bg-[#14213D]/14 hidden xl:block" aria-hidden="true" />

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="scenario-preset" className="text-[#14213D]/65">Scenario</label>
            <select
              id="scenario-preset"
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
              className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-xs text-[#14213D] max-w-[260px]"
            >
              {SCENARIO_PRESETS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={isWorking}
              onClick={handleApplyScenario}
              className="px-3 py-1.5 font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              Inject (+4h)
            </button>
          </div>

          <div className="flex items-center gap-1.5 ml-auto">
            <label htmlFor="seed-input" className="text-[#14213D]/65">Seed</label>
            <input
              id="seed-input"
              type="number"
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value)}
              className="w-22 px-2 py-1.5 font-mono tabular-nums bg-[#F4EDE0] border border-[#14213D]/30 rounded text-xs text-[#14213D]"
            />
            <button
              type="button"
              disabled={isWorking}
              onClick={handleReseed}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-50 whitespace-nowrap shrink-0"
              title="Rebuild reproducible 7-day baseline history using this seed"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Re-seed</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Asymmetric Split Console: Blueprint (Focal Anchor) + Selected Zone Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        <div className="xl:col-span-8">
          <CampusBlueprint
            zones={snapshot.zones}
            sensors={snapshot.sensors}
            latestByZone={snapshot.latestByZone}
            recentAnomalies={snapshot.recentAnomalies}
            activeLeakages={snapshot.activeLeakages}
            selectedZone={selectedZone}
            layer={layer}
            dataSourceMode={dataSourceMode}
            supabaseZones={wokwiSnapshot?.byAppZone ?? null}
            supabaseAlerts={wokwiSnapshot?.alerts ?? []}
            supabaseLatestAt={wokwiSnapshot?.latestRecordedAt ?? null}
            onSelectZone={(z) => {
              onSelectZone(z);
              setTimelineScope(z);
            }}
          />
        </div>

        <aside className="xl:col-span-4 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden flex flex-col justify-between">
          {isSupabaseMode ? (
            <>
              <div>
                <div className="px-5 py-4 border-b border-[#F4EDE0]/15 bg-[#14213D] text-[#F4EDE0]">
                  <p className="text-xs font-mono text-[#FF6B5B]">
                    {selectedMeta.code} · Supabase Zone #{supaSelectedZoneId} · {supaSelectedZone?.hasData ? '● SIMULATED' : '◫ No data'}
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-[#F4EDE0]">
                    {supaSelectedZone?.zoneName ?? selectedMeta.name}
                  </h2>
                  <p className="mt-0.5 text-xs text-[#F4EDE0]/78">
                    {selectedMeta.wing} · campus_zones
                  </p>
                </div>

                {wokwiStatus === 'loading' ? (
                  <div className="px-5 py-10 flex items-center justify-center gap-2 text-xs text-[#14213D]">
                    <Loader2 className="w-4 h-4 text-[#FF6B5B] animate-spin" aria-hidden="true" />
                    <span className="font-mono">Loading zone telemetry…</span>
                  </div>
                ) : (
                  <>
                    <div className="px-5 py-4 grid grid-cols-2 gap-4 border-b border-[#14213D]/14">
                      <div>
                        <p className="text-xs text-[#14213D]/65">Electricity (SIMULATED)</p>
                        <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
                          {supaSelectedZone?.electricityUsage
                            ? formatNum(supaSelectedZone.electricityUsage.value, 2)
                            : '—'}
                          <span className="text-xs font-normal text-[#14213D]/65 ml-1">
                            {supaSelectedZone?.electricityUsage?.unit ?? 'kWh'}
                          </span>
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-[#14213D]/65">Water Flow (SIMULATED)</p>
                        <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
                          {supaSelectedZone?.waterFlow
                            ? formatNum(supaSelectedZone.waterFlow.value, 2)
                            : '—'}
                          <span className="text-xs font-normal text-[#14213D]/65 ml-1">
                            {supaSelectedZone?.waterFlow?.unit ?? 'L/min'}
                          </span>
                        </p>
                      </div>
                    </div>

                    <dl className="px-5 py-3.5 text-xs divide-y divide-[#14213D]/12 border-b border-[#14213D]/14">
                      <div className="py-2 flex justify-between gap-2">
                        <dt className="text-[#14213D]/65">Temperature</dt>
                        <dd className="font-mono tabular-nums text-[#14213D]">
                          {supaSelectedZone?.temperature
                            ? `${formatNum(supaSelectedZone.temperature.value, 1)} ${supaSelectedZone.temperature.unit}`
                            : '—'}
                        </dd>
                      </div>
                      <div className="py-2 flex justify-between gap-2">
                        <dt className="text-[#14213D]/65">Humidity</dt>
                        <dd className="font-mono tabular-nums text-[#14213D]">
                          {supaSelectedZone?.humidity
                            ? `${formatNum(supaSelectedZone.humidity.value, 1)} ${supaSelectedZone.humidity.unit}`
                            : '—'}
                        </dd>
                      </div>
                      <div className="py-2 flex justify-between gap-2">
                        <dt className="text-[#14213D]/65">Light level</dt>
                        <dd className="font-mono tabular-nums text-[#14213D]">
                          {supaSelectedZone?.lightLevel
                            ? `${formatNum(supaSelectedZone.lightLevel.value, 0)} ${supaSelectedZone.lightLevel.unit}`
                            : '—'}
                        </dd>
                      </div>
                      {supaSelectedZone && (supaSelectedZone.lightStatus !== null || supaSelectedZone.fanStatus !== null) && (
                        <div className="py-2 flex justify-between gap-2">
                          <dt className="text-[#14213D]/65">Light / Fan state</dt>
                          <dd className="font-mono text-[#14213D]">
                            {supaSelectedZone.lightStatus === null
                              ? '—'
                              : supaSelectedZone.lightStatus
                                ? 'Light ON'
                                : 'Light OFF'}
                            {' · '}
                            {supaSelectedZone.fanStatus === null
                              ? '—'
                              : supaSelectedZone.fanStatus
                                ? 'Fan ON'
                                : 'Fan OFF'}
                          </dd>
                        </div>
                      )}
                      {supaSelectedZone?.occupancy !== null && supaSelectedZone?.occupancy !== undefined && (
                        <div className="py-2 flex justify-between gap-2">
                          <dt className="text-[#14213D]/65">Simulated occupancy</dt>
                          <dd className="font-mono tabular-nums text-[#14213D]">
                            {supaSelectedZone.occupancy} / {selectedMeta.maxCapacity} people
                          </dd>
                        </div>
                      )}
                      <div className="py-2 flex justify-between gap-2">
                        <dt className="text-[#14213D]/65">Loaded rows</dt>
                        <dd className="font-mono tabular-nums text-[#14213D]">
                          {supaSelectedZone?.readingCount ?? 0} · {supaSelectedZone?.hasData ? supaSelectedZone.sourceLabel : 'WAITING'}
                        </dd>
                      </div>
                      <div className="py-2 flex justify-between gap-2">
                        <dt className="text-[#14213D]/65">Last recorded (UTC)</dt>
                        <dd className="font-mono tabular-nums text-[#14213D] text-right">
                          {supaSelectedZone?.lastRecordedAt
                            ? formatUtcTimestamp(supaSelectedZone.lastRecordedAt)
                            : 'No reading yet'}
                        </dd>
                      </div>
                    </dl>

                    <div className="px-5 py-3.5">
                      <div className="flex items-center justify-between mb-2">
                        <h3 className="text-xs font-semibold text-[#14213D]">Supabase Zone Alerts (ai_alerts)</h3>
                        <span className="font-mono text-[10.5px] text-[#14213D]/65">SIMULATED</span>
                      </div>
                      {supaSelectedAlerts.length === 0 ? (
                        <p className="text-xs text-[#14213D]/65">
                          No simulated alerts recorded in Supabase for {supaSelectedZone?.zoneName ?? selectedMeta.name}.
                        </p>
                      ) : (
                        <ul className="divide-y divide-[#14213D]/12 text-xs">
                          {supaSelectedAlerts.map((a) => (
                            <li key={a.id} className="py-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium text-[#14213D] capitalize">
                                  <span className="font-mono text-[10.5px] uppercase text-[#FF6B5B] mr-1.5">
                                    {a.severity}
                                  </span>
                                  {a.alertType.replace(/_/g, ' ')}
                                </span>
                                <span className="font-mono tabular-nums text-[11px] text-[#14213D]/65">
                                  {a.createdAt ? formatShortUtc(a.createdAt) : '—'}
                                </span>
                              </div>
                              <p className="mt-0.5 text-[#14213D]/78 text-[11px] break-words">{a.message}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className="px-5 py-3 border-t border-[#14213D]/14 bg-[#14213D]/[0.04] flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={wokwiStatus === 'loading' || wokwiRefreshing}
                  onClick={wokwiSharedState.onRefresh}
                  className="px-3 py-1.5 text-xs font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:border-[#FF6B5B] disabled:opacity-50 whitespace-nowrap"
                >
                  Refresh Zone
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectDataSource('sqlite')}
                  className="ml-auto text-xs font-medium text-[#14213D] underline decoration-[#FF6B5B] decoration-2 underline-offset-2 hover:decoration-[#14213D] whitespace-nowrap"
                >
                  Offline SQLite View
                </button>
              </div>
            </>
          ) : (
            <>
              <div>
                <div className="px-5 py-4 border-b border-[#F4EDE0]/15 bg-[#14213D] text-[#F4EDE0]">
                  <p className="text-xs font-mono text-[#FF6B5B]">
                    {selectedMeta.code} · {selectedMeta.sensorId} · {selectedSensor.status === 'running' ? '● Running' : '◫ Paused'}
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-[#F4EDE0]">{selectedMeta.name}</h2>
                  <p className="mt-0.5 text-xs text-[#F4EDE0]/78">{selectedMeta.wing}</p>
                </div>

                <div className="px-5 py-4 grid grid-cols-2 gap-4 border-b border-[#14213D]/14">
                  <div>
                    <p className="text-xs text-[#14213D]/65">Electricity ({formatSourceTag(selectedReading?.dataSource ?? 'simulation')})</p>
                    <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
                      {selectedReading ? formatNum(selectedReading.electricityKwh, 2) : '—'}
                      <span className="text-xs font-normal text-[#14213D]/65 ml-1">kWh</span>
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#14213D]/65">Water ({formatSourceTag(selectedReading?.dataSource ?? 'simulation')})</p>
                    <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
                      {selectedReading ? formatNum(selectedReading.waterLitres, 1) : '—'}
                      <span className="text-xs font-normal text-[#14213D]/65 ml-1">L</span>
                    </p>
                  </div>
                </div>

                <dl className="px-5 py-3.5 text-xs divide-y divide-[#14213D]/12 border-b border-[#14213D]/14">
                  <div className="py-2 flex justify-between gap-2">
                    <dt className="text-[#14213D]/65">Simulated occupancy</dt>
                    <dd className="font-mono tabular-nums text-[#14213D]">
                      {selectedReading?.occupancy ?? 0} / {selectedMeta.maxCapacity} people
                    </dd>
                  </div>
                  <div className="py-2 flex justify-between gap-2">
                    <dt className="text-[#14213D]/65">Operating status</dt>
                    <dd className="font-mono text-[#14213D]">
                      {selectedReading?.operatingStatus ?? '—'} · {selectedReading?.dayType ?? '—'}
                    </dd>
                  </div>
                  <div className="py-2 flex justify-between gap-2">
                    <dt className="text-[#14213D]/65">Scheduled hours</dt>
                    <dd className="font-mono tabular-nums text-[#14213D]">
                      {String(selectedSensor.operatingStartHour).padStart(2, '0')}:00–{String(selectedSensor.operatingEndHour).padStart(2, '0')}:00
                    </dd>
                  </div>
                  <div className="py-2 flex justify-between gap-2">
                    <dt className="text-[#14213D]/65">Utility links</dt>
                    <dd className="font-mono text-[#14213D] text-right">
                      {selectedMeta.electricalFeeder} / {selectedMeta.waterBranch}
                    </dd>
                  </div>
                  <div className="py-2 flex justify-between gap-2">
                    <dt className="text-[#14213D]/65">Active injection</dt>
                    <dd className="font-mono text-right text-[#14213D]">
                      {selectedSensor.activeFault === 'none' ? 'None (nominal)' : selectedSensor.activeFault.replace(/_/g, ' ')}
                    </dd>
                  </div>
                </dl>

                <div className="px-5 py-3.5">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-semibold text-[#14213D]">Recent Zone Findings</h3>
                    <button
                      type="button"
                      onClick={() => onNavigate('anomalies', selectedZone)}
                      className="inline-flex items-center gap-1 text-xs text-[#14213D] underline decoration-[#FF6B5B] decoration-2 underline-offset-2 hover:decoration-[#14213D] whitespace-nowrap"
                    >
                      <span>Investigate</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                  {selectedAnomalies.length === 0 ? (
                    <p className="text-xs text-[#14213D]/65">No recent anomalies flagged for {selectedMeta.name}.</p>
                  ) : (
                    <ul className="divide-y divide-[#14213D]/12 text-xs">
                      {selectedAnomalies.map((a) => {
                        const sev = severityDisplay(a.severity);
                        return (
                          <li key={a.id} className="py-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className={`font-medium ${sev.colorClass}`}>
                                {sev.glyph} {a.wasteFingerprint}
                              </span>
                              <span className="font-mono tabular-nums text-[11px] text-[#14213D]/65">
                                {formatShortUtc(a.timestamp)}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[#14213D]/78 font-mono tabular-nums text-[11px]">
                              {a.observedValue} vs {a.expectedValue} {a.unit} · score {a.anomalyScore.toFixed(3)}
                            </p>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>

              <div className="px-5 py-3 border-t border-[#14213D]/14 bg-[#14213D]/[0.04] flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isWorking}
                  onClick={handleToggleZoneSensor}
                  className="px-3 py-1.5 text-xs font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
                >
                  {selectedSensor.status === 'running' ? 'Pause Sensor' : 'Resume Sensor'}
                </button>
                <button
                  type="button"
                  disabled={isWorking}
                  onClick={handleEmitZoneOnce}
                  className="px-3 py-1.5 text-xs font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
                >
                  Emit Sample
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('sensors', selectedZone)}
                  className="ml-auto text-xs font-medium text-[#14213D] underline decoration-[#FF6B5B] decoration-2 underline-offset-2 hover:decoration-[#14213D] whitespace-nowrap"
                >
                  Configure
                </button>
              </div>
            </>
          )}
        </aside>
      </div>

      {/* Full-Width 4-Metric Hairline Strip */}
      {isSupabaseMode ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md divide-y lg:divide-y-0 divide-x divide-[#14213D]/14">
          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65">Campus Electricity · Latest</p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {supaSummary.elecSum !== null ? formatNum(supaSummary.elecSum, 2) : '—'}
              <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">{supaSummary.elecUnit}</span>
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65">
              SIMULATED · {supaSummary.elecCount}/5 zones
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65">Campus Water Flow · Latest</p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {supaSummary.waterSum !== null ? formatNum(supaSummary.waterSum, 2) : '—'}
              <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">{supaSummary.waterUnit}</span>
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65">
              SIMULATED · {supaSummary.waterCount}/5 zones
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65">Avg Ambient Environment</p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {supaSummary.tempAvg !== null ? formatNum(supaSummary.tempAvg, 1) : '—'}
              <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">{supaSummary.tempUnit}</span>
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65 tabular-nums">
              Hum {supaSummary.humAvg !== null ? `${formatNum(supaSummary.humAvg, 1)}${supaSummary.humUnit}` : '—'} · Light{' '}
              {supaSummary.lightAvg !== null ? `${formatNum(supaSummary.lightAvg, 0)} ${supaSummary.lightUnit}` : '—'}
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65">Supabase Anomaly Alerts</p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {wokwiSnapshot ? (wokwiSnapshot.totalAlertCount ?? wokwiSnapshot.alerts.length) : '—'}
              <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">alerts</span>
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65 tabular-nums">
              {wokwiSnapshot
                ? `${wokwiSnapshot.readingRowsLoaded.toLocaleString('en-US')} mapped SIMULATED rows`
                : 'Awaiting fetch'}
            </p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md divide-y lg:divide-y-0 divide-x divide-[#14213D]/14">
          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65">Campus Electricity · Latest tick</p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {formatNum(totalElec, 2)}
              <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">kWh</span>
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65">SIMULATED · 5 feeders</p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65">Campus Water Flow · Latest tick</p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {formatNum(totalWater, 1)}
              <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">L</span>
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65">SIMULATED · 4 branches</p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65">Simulated Occupancy</p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {totalOcc}
              <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">people</span>
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65">Capacity reference 512</p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65">Open Findings</p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {snapshot.activeAnomaliesCount}
              <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">anomalies</span>
            </p>
            <p className="mt-1 text-[11px] font-mono">
              <button
                type="button"
                onClick={() => onNavigate('leakage')}
                className="text-[#14213D] underline decoration-[#FF6B5B] decoration-2 underline-offset-2 hover:decoration-[#14213D]"
              >
                {snapshot.activeLeakagesCount} open possible leak case{snapshot.activeLeakagesCount === 1 ? '' : 's'}
              </button>
            </p>
          </div>
        </div>
      )}

      {/* Synchronized Time-Series & Historical Monitoring Chart Tray */}
      {isSupabaseMode ? (
        <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md divide-y divide-[#14213D]/14">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
            <div>
              <h2 className="text-sm font-semibold text-[#14213D]">
                Supabase Sensor Timeline &amp; Zone Comparison (SIMULATED)
              </h2>
              <p className="text-xs text-[#14213D]/65">
                {WOKWI_METRIC_LABELS[supaMetric]} ({supaTimeline.unit}) ·{' '}
                {timelineScope === 'all'
                  ? supaTimeline.aggregation === 'sum'
                    ? 'summed across reporting zones per minute'
                    : 'averaged across reporting zones per minute'
                  : (scopeMeta?.name ?? selectedMeta.name)}{' '}
                · Latest 1,000 SIMULATED rows from <span className="font-mono">sensor_readings</span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Supabase timeline scope"
                value={timelineScope}
                onChange={(e) => setTimelineScope(e.target.value as ZoneId | 'all')}
                className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-xs text-[#14213D]"
              >
                <option value="all">All Five Zones</option>
                {snapshot.zones.map((z) => (
                  <option key={z.zoneId} value={z.zoneId}>
                    {z.code} · {z.name}
                  </option>
                ))}
              </select>

              <div className="inline-flex flex-wrap bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14" role="group" aria-label="Supabase sensor metric">
                {supaMetricOptions.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setSupaMetric(m)}
                    className={`px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap ${
                      supaMetric === m ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78 hover:text-[#14213D]'
                    }`}
                  >
                    {WOKWI_METRIC_LABELS[m]}
                  </button>
                ))}
              </div>

              <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14" role="group" aria-label="Supabase time window">
                {([24, 48, 72, 'all'] as const).map((win) => (
                  <button
                    key={String(win)}
                    type="button"
                    onClick={() => setSupaWindow(win)}
                    className={`px-2 py-1 rounded font-mono text-[11px] whitespace-nowrap ${
                      supaWindow === win ? 'bg-[#14213D] text-[#F4EDE0] font-medium' : 'text-[#14213D]/78'
                    }`}
                  >
                    {win === 'all' ? 'All' : `${win}h`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-[#14213D]/14">
            <div className="xl:col-span-8 p-4 h-64">
              {wokwiStatus === 'loading' ? (
                <div className="h-full flex items-center justify-center gap-2 text-xs text-[#14213D]">
                  <Loader2 className="w-4 h-4 text-[#FF6B5B] animate-spin" aria-hidden="true" />
                  <span className="font-mono">Loading Supabase sensor timeline…</span>
                </div>
              ) : supaTimeline.points.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center px-6 gap-1.5 text-xs text-[#14213D]/70">
                  <p className="font-semibold text-[#14213D]">
                    No {WOKWI_METRIC_LABELS[supaMetric].toLowerCase()} readings available in Supabase
                    {timelineScope === 'all' ? '.' : ` for ${scopeMeta?.name ?? selectedMeta.name}.`}
                  </p>
                  <p>
                    Historical points will plot automatically once real <span className="font-mono">SIMULATED</span> rows appear in <span className="font-mono">sensor_readings</span>.
                  </p>
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={supaTimeline.points} margin={{ top: 8, right: 16, left: 4, bottom: 4 }}>
                    <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                      minTickGap={34}
                      stroke="rgba(20, 33, 61, 0.30)"
                    />
                    <YAxis
                      tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                      stroke="rgba(20, 33, 61, 0.30)"
                      width={54}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#F4EDE0',
                        borderColor: '#14213D',
                        borderRadius: '4px',
                        fontSize: '12px',
                        fontFamily: 'IBM Plex Mono, monospace',
                        color: '#14213D',
                      }}
                      formatter={(val) => [`${formatNum(Number(val), 2)} ${supaTimeline.unit}`, `${WOKWI_METRIC_LABELS[supaMetric]} (SIMULATED)`]}
                    />
                    <Line
                      type="monotone"
                      dataKey="value"
                      name={`${WOKWI_METRIC_LABELS[supaMetric]} (${supaTimeline.unit})`}
                      stroke={supaLineColor}
                      strokeWidth={2}
                      dot={supaTimeline.points.length <= 36 ? { r: 3, fill: supaLineColor } : false}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>

            <div className="xl:col-span-4 p-4 h-64 flex flex-col">
              <p className="text-[11px] font-mono text-[#14213D]/70 mb-2">
                Latest by Zone · {WOKWI_METRIC_LABELS[supaMetric]} ({supaComparison.unit})
              </p>
              <div className="flex-1 min-h-0">
                {!supaComparison.hasAnyValue ? (
                  <div className="h-full flex items-center justify-center text-center text-xs text-[#14213D]/65 px-4">
                    Awaiting readings across campus_zones #1–#5.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={supaComparison.points} margin={{ top: 6, right: 8, left: 0, bottom: 4 }}>
                      <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                      <XAxis
                        dataKey="shortLabel"
                        tick={{ fontSize: 10, fill: 'rgba(20, 33, 61, 0.72)' }}
                        stroke="rgba(20, 33, 61, 0.30)"
                        interval={0}
                      />
                      <YAxis
                        tick={{ fontSize: 10, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                        stroke="rgba(20, 33, 61, 0.30)"
                        width={44}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#F4EDE0',
                          borderColor: '#14213D',
                          borderRadius: '4px',
                          fontSize: '12px',
                          fontFamily: 'IBM Plex Mono, monospace',
                          color: '#14213D',
                        }}
                        formatter={(val) => [
                          val === null || val === undefined ? 'No data' : `${formatNum(Number(val), 2)} ${supaComparison.unit}`,
                          WOKWI_METRIC_LABELS[supaMetric],
                        ]}
                      />
                      <Bar dataKey="value" fill={supaLineColor} radius={[2, 2, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-b border-[#14213D]/14">
            <div>
              <h2 className="text-sm font-semibold text-[#14213D]">Observed vs Contextual Baseline Timeline</h2>
              <p className="text-xs text-[#14213D]/65">
                Solid curve: recorded reading ({timelineScope === 'all' ? 'all 5 zones summed' : (scopeMeta?.name ?? selectedMeta.name)}) · Dashed curve: historical contextual median
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Timeline scope"
                value={timelineScope}
                onChange={(e) => setTimelineScope(e.target.value as ZoneId | 'all')}
                className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-xs text-[#14213D]"
              >
                <option value="all">All Five Zones</option>
                {snapshot.zones.map((z) => (
                  <option key={z.zoneId} value={z.zoneId}>
                    {z.code} · {z.name}
                  </option>
                ))}
              </select>

              <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14">
                <button
                  type="button"
                  onClick={() => setTimelineChannel('electricity')}
                  className={`px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap ${
                    timelineChannel === 'electricity' ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'
                  }`}
                >
                  Electricity (kWh)
                </button>
                <button
                  type="button"
                  onClick={() => setTimelineChannel('water')}
                  className={`px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap ${
                    timelineChannel === 'water' ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'
                  }`}
                >
                  Water (L)
                </button>
              </div>

              <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14">
                {([24, 48, 72] as const).map((hrs) => (
                  <button
                    key={hrs}
                    type="button"
                    onClick={() => setTimelineHours(hrs)}
                    className={`px-2 py-1 rounded font-mono text-[11px] whitespace-nowrap ${
                      timelineHours === hrs ? 'bg-[#14213D] text-[#F4EDE0] font-medium' : 'text-[#14213D]/78'
                    }`}
                  >
                    {hrs}h
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="p-4 h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={timeline} margin={{ top: 8, right: 16, left: 4, bottom: 4 }}>
                <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                  minTickGap={34}
                  stroke="rgba(20, 33, 61, 0.30)"
                />
                <YAxis
                  tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                  stroke="rgba(20, 33, 61, 0.30)"
                  width={52}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#F4EDE0',
                    borderColor: '#14213D',
                    borderRadius: '4px',
                    fontSize: '12px',
                    fontFamily: 'IBM Plex Mono, monospace',
                  }}
                />
                <Line
                  type="monotone"
                  dataKey={timelineChannel === 'electricity' ? 'expectedElectricityKwh' : 'expectedWaterLitres'}
                  name={timelineChannel === 'electricity' ? 'Expected Baseline (kWh)' : 'Expected Baseline (L)'}
                  stroke="rgba(20, 33, 61, 0.52)"
                  strokeWidth={1.5}
                  strokeDasharray="4 4"
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey={timelineChannel === 'electricity' ? 'electricityKwh' : 'waterLitres'}
                  name={timelineChannel === 'electricity' ? 'Observed (kWh)' : 'Observed (L)'}
                  stroke={timelineChannel === 'electricity' ? '#14213D' : '#FF6B5B'}
                  strokeWidth={2}
                  isAnimationActive={false}
                  dot={(props) => {
                    const payload = props.payload as TimelinePoint;
                    const flagged =
                      timelineChannel === 'electricity' ? payload.hasElectricityAnomaly : payload.hasWaterAnomaly;
                    if (!flagged || props.cx === undefined || props.cy === undefined) return <g key={payload.timestamp} />;
                    return (
                      <circle
                        key={payload.timestamp}
                        cx={props.cx}
                        cy={props.cy}
                        r={4}
                        fill="#FF6B5B"
                        stroke="#14213D"
                        strokeWidth={1.4}
                      />
                    );
                  }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      <ResourceControlPanel
        selectedZone={selectedZone}
        onSelectZone={(z) => {
          onSelectZone(z);
          setTimelineScope(z);
        }}
        dataSourceMode={dataSourceMode}
        sqliteLatestByZone={snapshot.latestByZone}
        supabaseZones={wokwiSnapshot?.byAppZone}
      />
      <WokwiTelemetryPanel
        shared={wokwiSharedState}
        onSelectZone={(z) => {
          onSelectZone(z);
          setTimelineScope(z);
        }}
      />
      <HistoricalResearchView compact onOpenFullView={() => onNavigate('research')} />
    </div>
  );
}
