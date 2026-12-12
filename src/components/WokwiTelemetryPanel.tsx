import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Cpu, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import type { ZoneId } from '../../shared/types.ts';
import { formatNum, formatUtcTimestamp } from '../lib/format.ts';
import { getSupabaseClient } from '../lib/supabase.ts';
import { fetchWokwiTelemetry } from '../lib/wokwiTelemetry.ts';
import type { WokwiTelemetrySnapshot } from '../lib/wokwiTelemetry.ts';

export type WokwiLoadStatus = 'loading' | 'unconfigured' | 'blocked' | 'error' | 'ready';

export interface WokwiSharedState {
  status: WokwiLoadStatus;
  refreshing: boolean;
  autoRefresh: boolean;
  errorMessage: string | null;
  snapshot: WokwiTelemetrySnapshot | null;
  onRefresh: () => void;
  onToggleAutoRefresh: () => void;
}

interface WokwiTelemetryPanelProps {
  shared?: WokwiSharedState;
  onSelectZone?: (zoneId: ZoneId) => void;
}

const AUTO_REFRESH_MS = 10_000;

function formatAlertTypeLabel(raw: string): string {
  return raw.replace(/_/g, ' ');
}

export function WokwiTelemetryPanel({ shared, onSelectZone }: WokwiTelemetryPanelProps) {
  const [localStatus, setLocalStatus] = useState<WokwiLoadStatus>('loading');
  const [localRefreshing, setLocalRefreshing] = useState(false);
  const [localAutoRefresh, setLocalAutoRefresh] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSnapshot, setLocalSnapshot] = useState<WokwiTelemetrySnapshot | null>(null);

  const loadLocal = useCallback(async (forceRefresh = false, silent = false) => {
    if (silent) setLocalRefreshing(true);
    else setLocalStatus('loading');
    setLocalError(null);
    try {
      const resolution = await getSupabaseClient(forceRefresh);
      if (resolution.config.blockedReason) {
        setLocalStatus('blocked');
        setLocalError(resolution.config.blockedReason);
        setLocalSnapshot(null);
        return;
      }
      if (!resolution.client || !resolution.config.configured) {
        setLocalStatus('unconfigured');
        setLocalSnapshot(null);
        return;
      }
      const data = await fetchWokwiTelemetry(resolution.client);
      setLocalSnapshot(data);
      setLocalStatus('ready');
    } catch (err) {
      setLocalStatus('error');
      setLocalError(
        err instanceof Error ? err.message : 'Unable to fetch simulated ESP32 readings from Supabase.',
      );
    } finally {
      setLocalRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (shared) return;
    void loadLocal(false, false);
  }, [shared, loadLocal]);

  useEffect(() => {
    if (shared || !localAutoRefresh) return;
    const id = window.setInterval(() => {
      void loadLocal(false, true);
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [shared, localAutoRefresh, loadLocal]);

  const status = shared ? shared.status : localStatus;
  const refreshing = shared ? shared.refreshing : localRefreshing;
  const autoRefresh = shared ? shared.autoRefresh : localAutoRefresh;
  const errorMessage = shared ? shared.errorMessage : localError;
  const snapshot = shared ? shared.snapshot : localSnapshot;
  const handleRefresh = shared ? shared.onRefresh : () => void loadLocal(true, localStatus === 'ready');
  const handleToggleAuto = shared ? shared.onToggleAutoRefresh : () => setLocalAutoRefresh((prev) => !prev);

  const hasAnyData = Boolean(snapshot && (snapshot.activeZoneCount > 0 || snapshot.alerts.length > 0));
  const showStateCols = Boolean(
    snapshot?.zones.some((z) => z.lightStatus !== null || z.fanStatus !== null),
  );
  const showOccCol = Boolean(snapshot?.zones.some((z) => z.occupancy !== null));

  return (
    <section
      aria-label="Wokwi ESP32 simulated hardware telemetry"
      className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 bg-[#14213D] text-[#F4EDE0] border-b border-[#F4EDE0]/15">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Cpu className="w-4 h-4 text-[#FF6B5B] shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[#F4EDE0]">
              Wokwi ESP32 Latest Zone Table (Supabase · campus_zones &amp; sensor_readings)
            </h2>
            <span aria-hidden="true" className="text-[#F4EDE0]/45">·</span>
            <span className="font-mono text-[11px] font-semibold text-[#FF6B5B]">SIMULATED</span>
          </div>
          <p className="mt-0.5 text-xs text-[#F4EDE0]/78">
            Read-only latest simulated readings per zone (maps zone-prefixed and unprefixed ESP32 sensor_type names). Separate from local SQLite and historical research data.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            aria-pressed={autoRefresh}
            onClick={handleToggleAuto}
            className={`px-3 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap ${
              autoRefresh
                ? 'bg-[#FF6B5B] text-[#14213D] border-[#FF6B5B] font-semibold'
                : 'bg-[#F4EDE0]/10 text-[#F4EDE0] border-[#F4EDE0]/25 hover:border-[#FF6B5B]'
            }`}
          >
            {autoRefresh ? 'Auto-Refresh: ON (10s)' : 'Auto-Refresh: OFF'}
          </button>
          <button
            type="button"
            disabled={status === 'loading' || refreshing}
            onClick={handleRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#F4EDE0] bg-[#F4EDE0]/10 border border-[#F4EDE0]/25 rounded hover:border-[#FF6B5B] disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[#FF6B5B] ${status === 'loading' || refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {status === 'loading' && (
        <div className="px-5 py-7 flex items-center justify-center gap-3 text-xs text-[#14213D]">
          <Loader2 className="w-4 h-4 text-[#FF6B5B] animate-spin shrink-0" aria-hidden="true" />
          <span className="font-mono">Reading SIMULATED rows from Supabase sensor_readings and ai_alerts…</span>
        </div>
      )}

      {status === 'unconfigured' && (
        <div className="px-5 py-5 flex items-start gap-2.5 text-xs text-[#14213D]">
          <ShieldCheck className="w-4 h-4 text-[#FF6B5B] mt-0.5 shrink-0" aria-hidden="true" />
          <p className="text-[#14213D]/80">
            Configure <span className="font-mono text-[#14213D]">SUPABASE_URL</span> and{' '}
            <span className="font-mono text-[#14213D]">SUPABASE_PUBLISHABLE_KEY</span> in server secrets (or{' '}
            <span className="font-mono text-[#14213D]">VITE_SUPABASE_URL</span> and{' '}
            <span className="font-mono text-[#14213D]">VITE_SUPABASE_PUBLISHABLE_KEY</span> for static GitHub Pages builds) to read simulated ESP32 records. No placeholder values are generated.
          </p>
        </div>
      )}

      {(status === 'blocked' || status === 'error') && (
        <div role="alert" className="p-5 bg-[#FF6B5B]/14 flex items-start gap-2.5 text-xs text-[#14213D]">
          <AlertTriangle className="w-4 h-4 text-[#FF6B5B] mt-0.5 shrink-0" aria-hidden="true" />
          <div className="space-y-1.5">
            <p className="font-semibold text-[#14213D]">
              {status === 'blocked'
                ? 'Supabase configuration blocked for safety'
                : 'Unable to load simulated Wokwi ESP32 readings'}
            </p>
            <p className="text-[#14213D]/85">{errorMessage}</p>
            <button
              type="button"
              onClick={handleRefresh}
              className="mt-1 px-3 py-1.5 text-xs font-semibold text-[#F4EDE0] bg-[#14213D] rounded hover:bg-[#14213D]/88"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {status === 'ready' && snapshot && !hasAnyData && (
        <div className="px-5 py-5 space-y-2 text-xs text-[#14213D]">
          <p className="font-semibold text-[#14213D]">
            Connected to <span className="font-mono">{snapshot.zonesTableUsed}</span> ({snapshot.zones.length} zones ready) — 0 <span className="font-mono">SIMULATED</span> readings visible in <span className="font-mono">sensor_readings</span>.
          </p>
          <p className="text-[#14213D]/78 leading-relaxed">
            No fake values are shown. Once your Wokwi ESP32 uploads records (for example <span className="font-mono">Classroom_temperature</span>, <span className="font-mono">Laboratory_electricity_usage</span>, <span className="font-mono">Washroom_water_flow</span>, <span className="font-mono">SeminarHall_humidity</span>, <span className="font-mono">Canteen_light_level</span> with <span className="font-mono">source_type = &apos;SIMULATED&apos;</span>) and they are readable under your existing RLS policy, click <strong>Refresh</strong> or enable <strong>Auto-Refresh</strong>.
          </p>
          {snapshot.unmappedSensorTypes.length > 0 && (
            <p className="font-mono text-[11px] text-[#14213D]">
              Found {snapshot.rawRowsReturned} row(s) with unmapped sensor_type values: {snapshot.unmappedSensorTypes.join(', ')}
            </p>
          )}
          {snapshot.alertsNote && (
            <p className="font-mono text-[11px] text-[#14213D]/68">{snapshot.alertsNote}</p>
          )}
        </div>
      )}

      {status === 'ready' && snapshot && hasAnyData && (
        <div className="divide-y divide-[#14213D]/14">
          <div className="px-5 py-2.5 bg-[#14213D]/[0.04] flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[#14213D]/78">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-[#14213D]">
                {snapshot.distinctSources.length > 0 ? snapshot.distinctSources.join(' · ') : 'SIMULATED'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {snapshot.activeZoneCount} / {snapshot.zones.length} zones reporting
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {(snapshot.totalReadingCount ?? snapshot.readingRowsLoaded).toLocaleString('en-US')} sensor rows stored
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {(snapshot.totalAlertCount ?? snapshot.alerts.length).toLocaleString('en-US')} simulated alerts
              </span>
            </div>
            <span className="tabular-nums">
              {snapshot.latestRecordedAt
                ? `Latest reading: ${formatUtcTimestamp(snapshot.latestRecordedAt)}`
                : `Checked: ${formatUtcTimestamp(snapshot.fetchedAt)}`}
            </span>
          </div>

          {snapshot.unmappedSensorTypes.length > 0 && (
            <div className="px-5 py-2 bg-[#FF6B5B]/12 text-[11px] font-mono text-[#14213D]">
              Skipped unmapped sensor_type values: {snapshot.unmappedSensorTypes.join(', ')}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-[#14213D]/[0.07] border-b border-[#14213D]/14 text-[#14213D]/78">
                  <th className="px-4 py-2.5 font-medium">Zone</th>
                  <th className="px-3 py-2.5 font-medium text-right">Temp</th>
                  <th className="px-3 py-2.5 font-medium text-right">Humidity</th>
                  <th className="px-3 py-2.5 font-medium text-right">Light Level</th>
                  <th className="px-3 py-2.5 font-medium text-right">Electricity</th>
                  <th className="px-3 py-2.5 font-medium text-right">Water Flow</th>
                  {showOccCol && <th className="px-3 py-2.5 font-medium text-right">Occupancy</th>}
                  {showStateCols && (
                    <>
                      <th className="px-3 py-2.5 font-medium text-center">Light</th>
                      <th className="px-3 py-2.5 font-medium text-center">Fan</th>
                    </>
                  )}
                  <th className="px-3 py-2.5 font-medium">Source</th>
                  <th className="px-4 py-2.5 font-medium text-right">Recorded (UTC)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#14213D]/12">
                {snapshot.zones.map((z) => (
                  <tr
                    key={z.zoneId}
                    onClick={() => {
                      if (z.appZoneId && onSelectZone) onSelectZone(z.appZoneId);
                    }}
                    className={`hover:bg-[#14213D]/[0.05] ${z.appZoneId && onSelectZone ? 'cursor-pointer' : ''}`}
                  >
                    <td className="px-4 py-2.5 font-medium text-[#14213D] whitespace-nowrap">
                      <span className="font-mono text-[11px] text-[#14213D]/55 mr-1.5">#{z.zoneId}</span>
                      {z.zoneName}
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums text-right text-[#14213D]">
                      {z.temperature ? `${formatNum(z.temperature.value, 1)} ${z.temperature.unit}` : '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums text-right text-[#14213D]">
                      {z.humidity ? `${formatNum(z.humidity.value, 1)} ${z.humidity.unit}` : '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums text-right text-[#14213D]">
                      {z.lightLevel ? `${formatNum(z.lightLevel.value, 0)} ${z.lightLevel.unit}` : '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums text-right text-[#14213D]">
                      {z.electricityUsage
                        ? `${formatNum(z.electricityUsage.value, 2)} ${z.electricityUsage.unit}`
                        : '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums text-right text-[#14213D]">
                      {z.waterFlow ? `${formatNum(z.waterFlow.value, 2)} ${z.waterFlow.unit}` : '—'}
                    </td>
                    {showOccCol && (
                      <td className="px-3 py-2.5 font-mono tabular-nums text-right text-[#14213D]">
                        {z.occupancy !== null ? z.occupancy : '—'}
                      </td>
                    )}
                    {showStateCols && (
                      <>
                        <td className="px-3 py-2.5 font-mono text-center">
                          {z.lightStatus === null ? (
                            <span className="text-[#14213D]/45">—</span>
                          ) : z.lightStatus ? (
                            <span className="font-semibold text-[#FF6B5B]">ON</span>
                          ) : (
                            <span className="text-[#14213D]/60">OFF</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-center">
                          {z.fanStatus === null ? (
                            <span className="text-[#14213D]/45">—</span>
                          ) : z.fanStatus ? (
                            <span className="font-semibold text-[#FF6B5B]">ON</span>
                          ) : (
                            <span className="text-[#14213D]/60">OFF</span>
                          )}
                        </td>
                      </>
                    )}
                    <td className="px-3 py-2.5 font-mono text-[11px] text-[#14213D] whitespace-nowrap">
                      {z.hasData ? z.sourceLabel : 'WAITING'}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-right text-[#14213D]/68 whitespace-nowrap">
                      {z.lastRecordedAt ? formatUtcTimestamp(z.lastRecordedAt) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="px-5 py-3.5 space-y-2.5 bg-[#F4EDE0]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#14213D]">
                Recent Simulated Anomaly Alerts (ai_alerts)
              </h3>
              <span className="font-mono text-[11px] text-[#14213D]/65">SIMULATED</span>
            </div>

            {snapshot.alertsNote && (
              <p className="text-xs font-mono text-[#14213D]/70">{snapshot.alertsNote}</p>
            )}

            {snapshot.alerts.length === 0 ? (
              <p className="text-xs text-[#14213D]/65">
                No simulated anomaly alerts recorded in <span className="font-mono">ai_alerts</span> yet.
              </p>
            ) : (
              <ul className="divide-y divide-[#14213D]/12 border border-[#14213D]/16 rounded">
                {snapshot.alerts.slice(0, 8).map((alert) => {
                  const elevated = alert.severity === 'high' || alert.severity === 'critical';
                  return (
                    <li
                      key={alert.id}
                      className={`px-3.5 py-2.5 flex flex-wrap items-start justify-between gap-2 text-xs ${
                        elevated ? 'bg-[#FF6B5B]/12 border-l-2 border-l-[#FF6B5B]' : 'bg-[#F4EDE0]'
                      }`}
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[11px] font-semibold uppercase text-[#14213D]">
                            {alert.severity}
                          </span>
                          <span aria-hidden="true" className="text-[#14213D]/40">·</span>
                          <span className="font-semibold text-[#14213D]">{alert.zoneName}</span>
                          <span aria-hidden="true" className="text-[#14213D]/40">·</span>
                          <span className="font-mono text-[11px] text-[#14213D]/72 capitalize">
                            {formatAlertTypeLabel(alert.alertType)}
                          </span>
                        </div>
                        <p className="text-[#14213D]/85 break-words">{alert.message}</p>
                      </div>
                      <div className="text-right font-mono text-[10.5px] text-[#14213D]/65 shrink-0">
                        <div>{alert.sourceLabel}</div>
                        <div className="tabular-nums">
                          {alert.createdAt ? formatUtcTimestamp(alert.createdAt) : '—'}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
