import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, ArrowRight, Database, Droplets, Loader2, RefreshCw, ShieldCheck, Zap } from 'lucide-react';
import { formatNum, formatUtcTimestamp } from '../lib/format.ts';
import { aggregateResearchDataset, fetchHistoricalResearchDataset } from '../lib/researchReadings.ts';
import type { HistoricalResearchLoadResult, ResearchResourceType, TrendGranularity } from '../lib/researchReadings.ts';
import { getSupabaseClient } from '../lib/supabase.ts';
import type { SupabaseBrowserConfig } from '../lib/supabase.ts';

interface HistoricalResearchViewProps {
  compact?: boolean;
  onOpenFullView?: () => void;
}

function formatDateOnly(iso: string | null): string {
  if (!iso || iso.length < 10) return '—';
  return iso.slice(0, 10);
}

function shortenLabel(label: string, maxLen = 18): string {
  return label.length > maxLen ? `${label.slice(0, maxLen - 1)}…` : label;
}

function findSharedUnderscorePrefix(labels: string[]): string {
  if (labels.length < 2) return '';
  const split = labels.map((l) => l.split('_'));
  const minLen = Math.min(...split.map((s) => s.length));
  const shared: string[] = [];
  for (let i = 0; i < minLen - 1; i++) {
    const token = split[0][i];
    if (split.every((s) => s[i] === token)) {
      shared.push(token);
    } else {
      break;
    }
  }
  return shared.length > 0 ? `${shared.join('_')}_` : '';
}

function formatAxisNumber(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(val / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}k`;
  return String(val);
}

function formatRecordedStamp(iso: string): string {
  if (iso.length >= 16) return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
  return formatUtcTimestamp(iso);
}

export function HistoricalResearchView({ compact = false, onOpenFullView }: HistoricalResearchViewProps) {
  const [status, setStatus] = useState<'loading' | 'unconfigured' | 'blocked' | 'error' | 'ready'>('loading');
  const [config, setConfig] = useState<SupabaseBrowserConfig | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ loaded: number; total: number | null }>({ loaded: 0, total: null });
  const [dataset, setDataset] = useState<HistoricalResearchLoadResult | null>(null);

  const [buildingFilter, setBuildingFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [granularity, setGranularity] = useState<TrendGranularity>('daily');
  const [sampleResource, setSampleResource] = useState<ResearchResourceType | 'all'>('all');

  const loadDataset = useCallback(async (forceRefresh = false) => {
    setStatus('loading');
    setErrorMessage(null);
    setProgress({ loaded: 0, total: null });

    try {
      const resolution = await getSupabaseClient(forceRefresh);
      setConfig(resolution.config);

      if (resolution.config.blockedReason) {
        setStatus('blocked');
        setErrorMessage(resolution.config.blockedReason);
        setDataset(null);
        return;
      }

      if (!resolution.client || !resolution.config.configured) {
        setStatus('unconfigured');
        setDataset(null);
        return;
      }

      const result = await fetchHistoricalResearchDataset(resolution.client, (loaded, total) => {
        setProgress({ loaded, total });
      });
      setDataset(result);
      setStatus('ready');
    } catch (err) {
      setStatus('error');
      setDataset(null);
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Failed to load historical research readings from Supabase.',
      );
    }
  }, []);

  useEffect(() => {
    void loadDataset(false);
  }, [loadDataset]);

  const agg = useMemo(() => {
    if (!dataset) return null;
    return aggregateResearchDataset(dataset.readings, {
      building: buildingFilter,
      source: sourceFilter,
      granularity,
      sampleResource,
    });
  }, [dataset, buildingFilter, sourceFilter, granularity, sampleResource]);

  const hasMeasuredTag = dataset?.distinctSources.some((s) => s.toUpperCase() === 'REAL_RESEARCH_MEASURED') ?? false;
  const displayedSources =
    dataset && dataset.distinctSources.length > 0 ? dataset.distinctSources.join(' · ') : 'REAL_RESEARCH_MEASURED';
  const sharedBuildingPrefix = useMemo(
    () => findSharedUnderscorePrefix(dataset?.distinctBuildings ?? []),
    [dataset],
  );
  const formatBuildingTick = useCallback(
    (raw: unknown) => {
      const full = String(raw);
      const trimmed = sharedBuildingPrefix && full.startsWith(sharedBuildingPrefix)
        ? full.slice(sharedBuildingPrefix.length)
        : full;
      return shortenLabel(trimmed, 16);
    },
    [sharedBuildingPrefix],
  );
  const timezoneLabel =
    dataset && dataset.distinctTimezones.length === 1
      ? dataset.distinctTimezones[0]
      : dataset && dataset.distinctTimezones.length > 1
        ? 'Local'
        : 'UTC';

  const headerBand = compact ? (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 bg-[#14213D] text-[#F4EDE0] border-b border-[#F4EDE0]/15">
      <div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Database className="w-4 h-4 text-[#FF6B5B] shrink-0" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[#F4EDE0]">Historical Research Dataset (Supabase · resource_readings)</h2>
          <span aria-hidden="true" className="text-[#F4EDE0]/45">·</span>
          <span className="font-mono text-[11px] text-[#FF6B5B]">
            {status === 'ready' ? displayedSources : 'REAL_RESEARCH_MEASURED'}
          </span>
        </div>
        <p className="mt-0.5 text-xs text-[#F4EDE0]/78">
          Read-only historical research records separated from the simulated virtual sensors above (never presented as live campus telemetry).
        </p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={status === 'loading'}
          onClick={() => void loadDataset(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#F4EDE0] bg-[#F4EDE0]/10 border border-[#F4EDE0]/25 rounded hover:border-[#FF6B5B] disabled:opacity-50 whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-[#FF6B5B] ${status === 'loading' ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </button>
        {onOpenFullView && (
          <button
            type="button"
            onClick={onOpenFullView}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 whitespace-nowrap"
          >
            <span>Open Full View</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  ) : (
    <div className="flex flex-wrap items-start justify-between gap-4 bg-[#14213D] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
      <div>
        <p className="text-xs font-medium text-[#FF6B5B] mb-1">
          Supabase Read-Only Archive · {status === 'ready' ? displayedSources : 'REAL_RESEARCH_MEASURED'} · Historical Data (Not Live)
        </p>
        <h1 className="text-2xl font-semibold text-[#F4EDE0]">Historical Research Dataset</h1>
        <p className="mt-1 text-sm text-[#F4EDE0]/82">
          Reads verified historical electricity and water records directly from <span className="font-mono text-[#F4EDE0]">resource_readings</span> using the browser-safe Supabase publishable key with Row Level Security enforced.
        </p>
      </div>
      <button
        type="button"
        disabled={status === 'loading'}
        onClick={() => void loadDataset(true)}
        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap shrink-0"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${status === 'loading' ? 'animate-spin' : ''}`} aria-hidden="true" />
        <span>{status === 'loading' ? 'Loading...' : 'Refresh Dataset'}</span>
      </button>
    </div>
  );

  const renderBody = () => {
    if (status === 'loading') {
      return (
        <div className={`${compact ? 'px-5 py-8' : 'bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-10'} flex items-center justify-center gap-3 text-xs text-[#14213D]`}>
          <Loader2 className="w-4 h-4 text-[#FF6B5B] animate-spin shrink-0" aria-hidden="true" />
          <span className="font-mono tabular-nums">
            {progress.loaded > 0
              ? `Loading historical readings from Supabase resource_readings… ${progress.loaded.toLocaleString('en-US')}${progress.total !== null ? ` / ${progress.total.toLocaleString('en-US')}` : ''} rows`
              : 'Connecting to Supabase resource_readings (read-only, RLS active)…'}
          </span>
        </div>
      );
    }

    if (status === 'unconfigured') {
      return (
        <div className={`${compact ? 'px-5 py-5' : 'bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-6'} space-y-3 text-xs text-[#14213D]`}>
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-[#FF6B5B] mt-0.5 shrink-0" aria-hidden="true" />
            <div className="space-y-1.5">
              <p className="font-semibold text-[#14213D]">
                Supabase connection awaiting public configuration (no placeholder readings are generated)
              </p>
              <p className="text-[#14213D]/80 leading-relaxed">
                To display your imported historical research readings from <span className="font-mono text-[#14213D]">resource_readings</span> (labelled <span className="font-mono text-[#14213D]">REAL_RESEARCH_MEASURED</span>), add these two public values in <strong>AI Studio → Settings → Secrets</strong>, a local <span className="font-mono">.env</span> file, or GitHub Actions variables (prefixed with <span className="font-mono text-[#14213D]">VITE_</span> for static GitHub Pages builds):
              </p>
              <ul className="font-mono text-[11px] text-[#14213D] space-y-1 pt-1">
                <li>· SUPABASE_URL / VITE_SUPABASE_URL — your project URL (https://&lt;project-ref&gt;.supabase.co)</li>
                <li>· SUPABASE_PUBLISHABLE_KEY / VITE_SUPABASE_PUBLISHABLE_KEY — your publishable key (sb_publishable_…) or legacy public anon key</li>
              </ul>
              <p className="text-[#14213D]/68 pt-1">
                Never enter your <span className="font-mono">service_role</span> or secret key here. Existing Row Level Security (RLS) policies remain enabled and enforced on every browser query.
              </p>
            </div>
          </div>
        </div>
      );
    }

    if (status === 'blocked' || status === 'error') {
      return (
        <div role="alert" className={`${compact ? 'p-5 bg-[#FF6B5B]/14' : 'bg-[#FF6B5B]/16 border border-[#FF6B5B] rounded-md p-6'} space-y-3 text-xs text-[#14213D]`}>
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[#FF6B5B] mt-0.5 shrink-0" aria-hidden="true" />
            <div className="space-y-1.5">
              <p className="font-semibold text-[#14213D]">
                {status === 'blocked' ? 'Supabase configuration blocked for safety' : 'Unable to load resource_readings from Supabase'}
              </p>
              <p className="text-[#14213D]/85 leading-relaxed">{errorMessage}</p>
              {status === 'error' && (
                <p className="text-[#14213D]/70">
                  Verify that your <span className="font-mono">SUPABASE_URL</span> and publishable/anon key are accurate, the <span className="font-mono">resource_readings</span> table exists, and an RLS read-only <span className="font-mono">SELECT</span> policy permits access for the <span className="font-mono">anon</span> role (do not disable RLS).
                </p>
              )}
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => void loadDataset(true)}
                  className="px-3 py-1.5 text-xs font-semibold text-[#F4EDE0] bg-[#14213D] rounded hover:bg-[#14213D]/88"
                >
                  Retry Connection
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (!dataset || !agg) return null;

    if (dataset.rawRowsFetched === 0) {
      return (
        <div className={`${compact ? 'px-5 py-6' : 'bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-6'} space-y-2 text-xs text-[#14213D]`}>
          <p className="font-semibold text-[#14213D]">Connected to Supabase, but 0 rows were returned from resource_readings.</p>
          <p className="text-[#14213D]/78 leading-relaxed">
            If your 7,161 historical records are already imported, your Row Level Security policy may not yet allow read-only <span className="font-mono">SELECT</span> queries for the <span className="font-mono">anon</span> role on <span className="font-mono">public.resource_readings</span>. Keep RLS enabled and add a scoped read-only <span className="font-mono">SELECT</span> policy for the research table.
          </p>
          {config?.sourceVars.urlVar && (
            <p className="font-mono text-[11px] text-[#14213D]/65">
              Config source: {config.sourceVars.urlVar} + {config.sourceVars.keyVar} ({config.keyType === 'publishable' ? 'publishable key' : 'public anon key'})
            </p>
          )}
        </div>
      );
    }

    if (dataset.readings.length === 0) {
      return (
        <div role="alert" className={`${compact ? 'p-5 bg-[#FF6B5B]/14' : 'bg-[#FF6B5B]/16 border border-[#FF6B5B] rounded-md p-6'} space-y-2 text-xs text-[#14213D]`}>
          <p className="font-semibold text-[#14213D]">
            Loaded {dataset.rawRowsFetched.toLocaleString('en-US')} row(s) from resource_readings, but could not map resource, value, or timestamp columns automatically.
          </p>
          <p className="text-[#14213D]/82">
            Detected columns: <span className="font-mono text-[#14213D]">{dataset.detectedColumns.join(', ') || 'none'}</span>
          </p>
          <p className="text-[#14213D]/70">
            No values were estimated or substituted. Share these column names to map them explicitly.
          </p>
        </div>
      );
    }

    return (
      <div className={compact ? 'divide-y divide-[#14213D]/14' : 'space-y-5'}>
        {/* Filter & Provenance Bar */}
        <div className={`${compact ? 'px-5 py-3 bg-[#14213D]/[0.04]' : 'bg-[#F4EDE0] border border-[#14213D]/22 rounded-md px-4 py-3'} flex flex-wrap items-center justify-between gap-3 text-xs`}>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#14213D]/78">
            <span className="font-semibold text-[#14213D]">
              {hasMeasuredTag ? 'REAL_RESEARCH_MEASURED' : displayedSources}
            </span>
            {dataset.distinctDatasets.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{dataset.distinctDatasets.join(', ')}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {dataset.readings.length.toLocaleString('en-US')} historical records
              {dataset.exactRowCount !== null && dataset.exactRowCount !== dataset.rawRowsFetched
                ? ` (of ${dataset.exactRowCount.toLocaleString('en-US')} total)`
                : ''}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              Span {formatDateOnly(dataset.earliestTimestamp)} to {formatDateOnly(dataset.latestTimestamp)}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{dataset.distinctBuildings.length} building{dataset.distinctBuildings.length === 1 ? '' : 's'}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor={compact ? 'research-bldg-compact' : 'research-bldg-full'}>
              Filter by building
            </label>
            <select
              id={compact ? 'research-bldg-compact' : 'research-bldg-full'}
              value={buildingFilter}
              onChange={(e) => setBuildingFilter(e.target.value)}
              className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-xs text-[#14213D] focus:border-[#FF6B5B]"
            >
              <option value="all">All Buildings ({dataset.distinctBuildings.length})</option>
              {dataset.distinctBuildings.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>

            {dataset.distinctSources.length > 1 && (
              <>
                <label className="sr-only" htmlFor={compact ? 'research-src-compact' : 'research-src-full'}>
                  Filter by data source label
                </label>
                <select
                  id={compact ? 'research-src-compact' : 'research-src-full'}
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-xs text-[#14213D] font-mono focus:border-[#FF6B5B]"
                >
                  <option value="all">All Sources</option>
                  {dataset.distinctSources.map((src) => (
                    <option key={src} value={src}>
                      {src}
                    </option>
                  ))}
                </select>
              </>
            )}

            <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14" role="group" aria-label="Trend aggregation period">
              {(['daily', 'weekly', 'monthly'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setGranularity(g)}
                  className={`px-2.5 py-1 rounded text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                    granularity === g ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78 hover:text-[#14213D]'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>
        </div>

        {(dataset.truncated || dataset.skippedRows > 0 || dataset.zonesNote) && (
          <div className={`${compact ? 'px-5 py-2.5' : 'px-4 py-2.5 rounded-md border border-[#14213D]/20'} bg-[#14213D]/[0.05] text-[11px] text-[#14213D]/78 space-y-0.5`}>
            {dataset.truncated && (
              <p>
                Loaded the first {dataset.rawRowsFetched.toLocaleString('en-US')} of {dataset.exactRowCount?.toLocaleString('en-US') ?? '25,000+'} rows to keep browser memory responsive.
              </p>
            )}
            {dataset.skippedRows > 0 && (
              <p>
                Excluded {dataset.skippedRows.toLocaleString('en-US')} row(s) missing a recognized timestamp, resource type, or finite numeric value.
              </p>
            )}
            {dataset.zonesNote && !compact && <p>{dataset.zonesNote}</p>}
          </div>
        )}

        {/* Separate Electricity & Water KPI Strip */}
        <div className={`grid grid-cols-2 lg:grid-cols-4 bg-[#F4EDE0] divide-y lg:divide-y-0 divide-x divide-[#14213D]/14 ${compact ? '' : 'border border-[#14213D]/22 rounded-md'}`}>
          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65 flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-[#14213D]" aria-hidden="true" />
              <span>Electricity Readings</span>
            </p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {agg.electricity.count.toLocaleString('en-US')}
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65">
              {formatDateOnly(agg.electricity.earliestTimestamp)} → {formatDateOnly(agg.electricity.latestTimestamp)}
            </p>
          </div>

          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65">Historical Electricity Total</p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {agg.electricity.count > 0 ? formatNum(agg.electricity.total, 1) : '—'}
              <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">{agg.electricity.unit}</span>
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65 tabular-nums">
              {agg.electricity.mixedUnits.length > 0
                ? `Mixed units: ${agg.electricity.mixedUnits.join(', ')}`
                : agg.electricity.count > 0
                  ? `Mean ${formatNum(agg.electricity.average, 2)} ${agg.electricity.unit} / record`
                  : 'No electricity rows'}
            </p>
          </div>

          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65 flex items-center gap-1.5">
              <Droplets className="w-3.5 h-3.5 text-[#FF6B5B]" aria-hidden="true" />
              <span>Water Readings</span>
            </p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {agg.water.count.toLocaleString('en-US')}
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65">
              {formatDateOnly(agg.water.earliestTimestamp)} → {formatDateOnly(agg.water.latestTimestamp)}
            </p>
          </div>

          <div className="px-5 py-4">
            <p className="text-xs text-[#14213D]/65">Historical Water Total</p>
            <p className="mt-1.5 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
              {agg.water.count > 0 ? formatNum(agg.water.total, 1) : '—'}
              <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">{agg.water.unit}</span>
            </p>
            <p className="mt-1 text-[11px] font-mono text-[#14213D]/65 tabular-nums">
              {agg.water.mixedUnits.length > 0
                ? `Mixed units: ${agg.water.mixedUnits.join(', ')}`
                : agg.water.count > 0
                  ? `Mean ${formatNum(agg.water.average, 2)} ${agg.water.unit} / record`
                  : 'No water rows'}
            </p>
          </div>
        </div>

        {/* Separate Building-Wise Consumption Bar Charts */}
        <div className={`grid grid-cols-1 xl:grid-cols-2 ${compact ? 'divide-y xl:divide-y-0 xl:divide-x divide-[#14213D]/14' : 'gap-5'}`}>
          <section className={compact ? 'bg-[#F4EDE0]' : 'bg-[#F4EDE0] border border-[#14213D]/22 rounded-md'}>
            <div className="px-5 py-3 border-b border-[#14213D]/14 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#14213D]">Electricity Usage by Building</h3>
                <p className="text-xs text-[#14213D]/65">
                  Cumulative historical total ({agg.electricity.unit}) · {agg.electricityByBuilding.length} building{agg.electricityByBuilding.length === 1 ? '' : 's'}
                </p>
              </div>
              <span className="font-mono text-[11px] text-[#14213D]/65 shrink-0">ELECTRICITY</span>
            </div>
            <div className="p-4 h-60">
              {agg.electricityByBuilding.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-[#14213D]/65">
                  No historical electricity readings match the active filter.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={agg.electricityByBuilding} margin={{ top: 8, right: 16, left: 4, bottom: 12 }}>
                    <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                    <XAxis
                      dataKey="building"
                      tickFormatter={formatBuildingTick}
                      tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.72)' }}
                      stroke="rgba(20, 33, 61, 0.30)"
                      interval={0}
                      angle={agg.electricityByBuilding.length > 5 ? -20 : 0}
                      textAnchor={agg.electricityByBuilding.length > 5 ? 'end' : 'middle'}
                    />
                    <YAxis
                      tickFormatter={(v) => formatAxisNumber(Number(v))}
                      tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                      stroke="rgba(20, 33, 61, 0.30)"
                      width={56}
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
                      formatter={(val) => [`${formatNum(Number(val), 2)} ${agg.electricity.unit}`, 'Electricity']}
                    />
                    <Bar dataKey="total" name={`Electricity (${agg.electricity.unit})`} fill="#14213D" radius={[2, 2, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </section>

          <section className={compact ? 'bg-[#F4EDE0]' : 'bg-[#F4EDE0] border border-[#14213D]/22 rounded-md'}>
            <div className="px-5 py-3 border-b border-[#14213D]/14 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#14213D]">Water Usage by Building</h3>
                <p className="text-xs text-[#14213D]/65">
                  Cumulative historical total ({agg.water.unit}) · {agg.waterByBuilding.length} building{agg.waterByBuilding.length === 1 ? '' : 's'}
                </p>
              </div>
              <span className="font-mono text-[11px] text-[#14213D]/65 shrink-0">WATER</span>
            </div>
            <div className="p-4 h-60">
              {agg.waterByBuilding.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-[#14213D]/65">
                  No historical water readings match the active filter.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={agg.waterByBuilding} margin={{ top: 8, right: 16, left: 4, bottom: 12 }}>
                    <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                    <XAxis
                      dataKey="building"
                      tickFormatter={formatBuildingTick}
                      tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.72)' }}
                      stroke="rgba(20, 33, 61, 0.30)"
                      interval={0}
                      angle={agg.waterByBuilding.length > 5 ? -20 : 0}
                      textAnchor={agg.waterByBuilding.length > 5 ? 'end' : 'middle'}
                    />
                    <YAxis
                      tickFormatter={(v) => formatAxisNumber(Number(v))}
                      tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                      stroke="rgba(20, 33, 61, 0.30)"
                      width={56}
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
                      formatter={(val) => [`${formatNum(Number(val), 2)} ${agg.water.unit}`, 'Water']}
                    />
                    <Bar dataKey="total" name={`Water (${agg.water.unit})`} fill="#FF6B5B" radius={[2, 2, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </section>
        </div>

        {/* Separate Historical Trend Line Charts */}
        <div className={`grid grid-cols-1 xl:grid-cols-2 ${compact ? 'divide-y xl:divide-y-0 xl:divide-x divide-[#14213D]/14' : 'gap-5'}`}>
          <section className={compact ? 'bg-[#F4EDE0]' : 'bg-[#F4EDE0] border border-[#14213D]/22 rounded-md'}>
            <div className="px-5 py-3 border-b border-[#14213D]/14 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#14213D]">Historical Electricity Trend ({granularity})</h3>
                <p className="text-xs text-[#14213D]/65 tabular-nums">
                  {agg.electricityTrend.length} period{agg.electricityTrend.length === 1 ? '' : 's'} · Dashed line: period mean ({formatNum(agg.electricityTrendMean, 1)} {agg.electricity.unit})
                </p>
              </div>
            </div>
            <div className="p-4 h-60">
              {agg.electricityTrend.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-[#14213D]/65">
                  No electricity trend points available.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={agg.electricityTrend} margin={{ top: 8, right: 16, left: 4, bottom: 4 }}>
                    <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                    <XAxis
                      dataKey="label"
                      minTickGap={28}
                      tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                      stroke="rgba(20, 33, 61, 0.30)"
                    />
                    <YAxis
                      tickFormatter={(v) => formatAxisNumber(Number(v))}
                      tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                      stroke="rgba(20, 33, 61, 0.30)"
                      width={56}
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
                      formatter={(val) => [`${formatNum(Number(val), 2)} ${agg.electricity.unit}`, 'Electricity']}
                    />
                    <ReferenceLine y={agg.electricityTrendMean} stroke="rgba(20, 33, 61, 0.45)" strokeDasharray="4 4" />
                    <Line
                      type="monotone"
                      dataKey="total"
                      name={`Electricity (${agg.electricity.unit})`}
                      stroke="#14213D"
                      strokeWidth={2}
                      dot={agg.electricityTrend.length <= 24 ? { r: 2.5, fill: '#14213D' } : false}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </section>

          <section className={compact ? 'bg-[#F4EDE0]' : 'bg-[#F4EDE0] border border-[#14213D]/22 rounded-md'}>
            <div className="px-5 py-3 border-b border-[#14213D]/14 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#14213D]">Historical Water Trend ({granularity})</h3>
                <p className="text-xs text-[#14213D]/65 tabular-nums">
                  {agg.waterTrend.length} period{agg.waterTrend.length === 1 ? '' : 's'} · Dashed line: period mean ({formatNum(agg.waterTrendMean, 1)} {agg.water.unit})
                </p>
              </div>
            </div>
            <div className="p-4 h-60">
              {agg.waterTrend.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-[#14213D]/65">
                  No water trend points available.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={agg.waterTrend} margin={{ top: 8, right: 16, left: 4, bottom: 4 }}>
                    <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                    <XAxis
                      dataKey="label"
                      minTickGap={28}
                      tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                      stroke="rgba(20, 33, 61, 0.30)"
                    />
                    <YAxis
                      tickFormatter={(v) => formatAxisNumber(Number(v))}
                      tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                      stroke="rgba(20, 33, 61, 0.30)"
                      width={56}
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
                      formatter={(val) => [`${formatNum(Number(val), 2)} ${agg.water.unit}`, 'Water']}
                    />
                    <ReferenceLine y={agg.waterTrendMean} stroke="rgba(20, 33, 61, 0.45)" strokeDasharray="4 4" />
                    <Line
                      type="monotone"
                      dataKey="total"
                      name={`Water (${agg.water.unit})`}
                      stroke="#FF6B5B"
                      strokeWidth={2}
                      dot={agg.waterTrend.length <= 24 ? { r: 2.5, fill: '#FF6B5B' } : false}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </section>
        </div>

        {/* Full View Tables */}
        {!compact && (
          <>
            <section className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
              <div className="px-5 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#14213D]">Building-Wise Historical Summary</h2>
                  <p className="text-xs text-[#14213D]/65">
                    Electricity and water totals kept strictly in their own units. Last fetched {formatUtcTimestamp(dataset.fetchedAt)}.
                  </p>
                </div>
                <span className="font-mono text-[11px] text-[#14213D]/65">
                  Source: {displayedSources}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="bg-[#14213D]/[0.07] border-b border-[#14213D]/14 text-[#14213D]/78">
                      <th className="px-4 py-2.5 font-medium">Building / Zone</th>
                      <th className="px-4 py-2.5 font-medium text-right">Elec. Rows</th>
                      <th className="px-4 py-2.5 font-medium text-right">Elec. Total</th>
                      <th className="px-4 py-2.5 font-medium text-right">Elec. Avg</th>
                      <th className="px-4 py-2.5 font-medium text-right">Water Rows</th>
                      <th className="px-4 py-2.5 font-medium text-right">Water Total</th>
                      <th className="px-4 py-2.5 font-medium text-right">Water Avg</th>
                      <th className="px-4 py-2.5 font-medium">Source Label</th>
                      <th className="px-4 py-2.5 font-medium text-right">Latest Record</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#14213D]/12">
                    {agg.buildings.map((row) => (
                      <tr key={row.building} className="hover:bg-[#14213D]/[0.05]">
                        <td className="px-4 py-2.5 font-medium text-[#14213D]">{row.building}</td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-[#14213D]/78">
                          {row.electricityCount.toLocaleString('en-US')}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-[#14213D]">
                          {row.electricityCount > 0 ? `${formatNum(row.electricityTotal, 1)} ${row.electricityUnit}` : '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-[#14213D]/78">
                          {row.electricityCount > 0 ? `${formatNum(row.electricityAverage, 2)} ${row.electricityUnit}` : '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-[#14213D]/78">
                          {row.waterCount.toLocaleString('en-US')}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-[#14213D]">
                          {row.waterCount > 0 ? `${formatNum(row.waterTotal, 1)} ${row.waterUnit}` : '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-[#14213D]/78">
                          {row.waterCount > 0 ? `${formatNum(row.waterAverage, 2)} ${row.waterUnit}` : '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-[#14213D]">
                          {row.sources.join(', ')}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-[#14213D]/65">
                          {formatDateOnly(row.latestTimestamp)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
              <div className="px-5 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#14213D]">Latest 50 Historical Records</h2>
                  <p className="text-xs text-[#14213D]/65">
                    Direct read-only rows returned from Supabase <span className="font-mono">resource_readings</span> (sorted newest historical timestamp first).
                  </p>
                </div>
                <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14">
                  {(
                    [
                      ['all', 'All'],
                      ['electricity', 'Electricity'],
                      ['water', 'Water'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setSampleResource(val)}
                      className={`px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap ${
                        sampleResource === val ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78 hover:text-[#14213D]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="overflow-x-auto max-h-80">
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="sticky top-0 bg-[#F4EDE0]">
                    <tr className="bg-[#14213D]/[0.07] border-b border-[#14213D]/14 text-[#14213D]/78">
                      <th className="px-4 py-2 font-medium">Recorded At ({timezoneLabel})</th>
                      <th className="px-4 py-2 font-medium">Building / Zone</th>
                      <th className="px-4 py-2 font-medium">Resource</th>
                      <th className="px-4 py-2 font-medium text-right">Reading</th>
                      <th className="px-4 py-2 font-medium">Source Label</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#14213D]/12">
                    {agg.recentSample.map((r) => (
                      <tr key={r.id} className="hover:bg-[#14213D]/[0.05]">
                        <td className="px-4 py-2 font-mono tabular-nums text-[#14213D]/78">
                          {formatRecordedStamp(r.timestamp)}
                        </td>
                        <td className="px-4 py-2 text-[#14213D]">{r.building}</td>
                        <td className="px-4 py-2 font-medium text-[#14213D] capitalize">{r.resourceType}</td>
                        <td className="px-4 py-2 font-mono tabular-nums text-right text-[#14213D]">
                          {formatNum(r.value, 2)} <span className="text-[#14213D]/65">{r.unit}</span>
                        </td>
                        <td className="px-4 py-2 font-mono text-[11px] text-[#14213D]">{r.source}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    );
  };

  if (compact) {
    return (
      <section aria-label="Historical research dataset" className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
        {headerBand}
        {renderBody()}
      </section>
    );
  }

  return (
    <div className="space-y-5">
      {headerBand}
      {renderBody()}
    </div>
  );
}
