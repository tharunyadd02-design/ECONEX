import { Lock, Power, ShieldAlert } from 'lucide-react';
import type {
  ActionCentreMode,
  SmartAlertDashboardPayload,
  VirtualDeviceState,
} from '../../shared/types.ts';
import { formatNum, formatShortUtc, formatSourceTag, formatUtcTimestamp, severityDisplay } from '../lib/format.ts';

interface SmartActionCentrePanelProps {
  dashboard: SmartAlertDashboardPayload;
  busy: boolean;
  onChangeMode: (mode: ActionCentreMode) => void;
  onSimulateToggle: (device: VirtualDeviceState, targetState: 'ON' | 'OFF', linkedAlertId?: string | null) => void;
  onOpenAlert: (alertId: string) => void;
}

const MODE_OPTIONS: Array<{ id: ActionCentreMode; title: string; subtitle: string }> = [
  {
    id: 'monitoring',
    title: 'MONITORING MODE',
    subtitle: 'Read-only telemetry and simulated device states',
  },
  {
    id: 'recommendation',
    title: 'RECOMMENDATION MODE',
    subtitle: 'AI-identified waste & human action prompts',
  },
  {
    id: 'automation_simulation',
    title: 'AUTOMATION SIMULATION MODE',
    subtitle: 'Virtual OFF test — physical hardware disabled',
  },
];

export function SmartActionCentrePanel({
  dashboard,
  busy,
  onChangeMode,
  onSimulateToggle,
  onOpenAlert,
}: SmartActionCentrePanelProps) {
  const mode = dashboard.settings.actionCentreMode;

  return (
    <div className="space-y-5">
      {/* Three Clearly Separated Modes */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3" role="radiogroup" aria-label="Smart Action Centre operating mode">
        {MODE_OPTIONS.map((opt) => {
          const active = mode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={busy}
              onClick={() => onChangeMode(opt.id)}
              className={`text-left p-4 rounded-md border transition-colors ${
                active
                  ? 'bg-[#FF6B5B]/14 border-[#FF6B5B] text-[#14213D]'
                  : 'bg-[#F4EDE0] border-[#14213D]/22 text-[#14213D]/85 hover:bg-[#14213D]/[0.05]'
              }`}
            >
              <p className={`font-mono text-[11px] font-semibold ${active ? 'text-[#14213D]' : 'text-[#14213D]/78'}`}>
                {opt.title}
              </p>
              <p className="mt-1 text-xs text-[#14213D]/78">{opt.subtitle}</p>
            </button>
          );
        })}
      </div>

      {/* Permanent Virtual Hardware Safety Boundary */}
      <div className="bg-[#14213D]/[0.04] border border-[#14213D]/22 rounded-md px-4 py-3 flex items-start gap-3 text-xs text-[#14213D]/85">
        <ShieldAlert className="w-4 h-4 text-[#FF6B5B] shrink-0 mt-0.5" aria-hidden="true" />
        <p className="leading-relaxed">
          <span className="font-semibold text-[#14213D]">Safety &amp; Hardware Boundary (SIMULATED): </span>
          ECONEX currently operates on virtual sensors and simulated device states. Virtual OFF actions do{' '}
          <span className="font-semibold">not</span> physically switch off real fans, lights, electrical equipment, or water valves.
          Physical actuation remains permanently disabled unless approved real hardware and safety-reviewed control integration are installed.
        </p>
      </div>

      {/* MODE 1: MONITORING MODE */}
      {mode === 'monitoring' && (
        <div className="space-y-5">
          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#14213D]">Zone Resource Telemetry (Read-Only)</h2>
                <p className="text-xs text-[#14213D]/65">
                  Snapshot at <span className="font-mono tabular-nums">{formatUtcTimestamp(dashboard.simulationClock)}</span> · All virtual outputs labelled SIMULATED
                </p>
              </div>
              <span className="font-mono text-[11px] text-[#14213D]">MONITORING MODE</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#14213D]/[0.04] border-b border-[#14213D]/14 text-[#14213D]/78">
                    <th className="py-2.5 px-4 font-medium">Zone / Room</th>
                    <th className="py-2.5 px-4 font-medium">Sensor</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium text-right">Occupancy</th>
                    <th className="py-2.5 px-4 font-medium text-right">Electricity</th>
                    <th className="py-2.5 px-4 font-medium text-right">Water</th>
                    <th className="py-2.5 px-4 font-medium text-right">Devices ON</th>
                    <th className="py-2.5 px-4 font-medium">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#14213D]/12">
                  {dashboard.assignedZones.map((z) => {
                    const r = z.latestReading;
                    return (
                      <tr key={z.zoneId} className="hover:bg-[#14213D]/[0.05]">
                        <td className="py-2.5 px-4">
                          <span className="font-medium text-[#14213D]">{z.zoneName}</span>
                          <span className="block text-[11px] font-mono text-[#14213D]/65">{z.roomId} · {z.wing}</span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[#14213D]/78">{z.sensorId}</td>
                        <td className="py-2.5 px-4 capitalize text-[#14213D]/85">{r?.operatingStatus ?? '—'}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">{r ? r.occupancy : '—'}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[#14213D]">
                          {r ? `${formatNum(r.electricityKwh, 2)} kWh` : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[#14213D]">
                          {r ? `${formatNum(r.waterLitres, 1)} L` : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">{z.activeDevicesOnCount}</td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-[#14213D]">
                          {formatSourceTag(r?.dataSource ?? 'simulation')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-[#14213D]/14 flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#14213D]">Virtual Device States (Read-Only)</h2>
              <span className="text-[11px] text-[#14213D]/65">Switch to Automation Simulation Mode to test virtual OFF</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#14213D]/[0.04] border-b border-[#14213D]/14 text-[#14213D]/78">
                    <th className="py-2.5 px-4 font-medium">Room</th>
                    <th className="py-2.5 px-4 font-medium">Virtual Device</th>
                    <th className="py-2.5 px-4 font-medium">Resource</th>
                    <th className="py-2.5 px-4 font-medium">Virtual State</th>
                    <th className="py-2.5 px-4 font-medium text-right">Rated Draw</th>
                    <th className="py-2.5 px-4 font-medium">Last Updated</th>
                    <th className="py-2.5 px-4 font-medium">Physical Control</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#14213D]/12">
                  {dashboard.devices.map((d) => (
                    <tr key={d.deviceId} className="hover:bg-[#14213D]/[0.05]">
                      <td className="py-2.5 px-4 font-mono text-[#14213D]/78">{d.roomId}</td>
                      <td className="py-2.5 px-4">
                        <span className="font-medium text-[#14213D]">{d.deviceName}</span>
                        {d.isProtected && (
                          <span className="block text-[11px] text-[#14213D]/65">{d.protectionReason}</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 capitalize text-[#14213D]/78">{d.resourceType}</td>
                      <td className="py-2.5 px-4 font-mono font-semibold">
                        <span className={d.status === 'ON' ? (d.isProtected ? 'text-[#14213D]' : 'text-[#14213D]') : 'text-[#14213D]/65'}>
                          {d.status === 'ON' ? '● ON (SIM)' : '○ OFF (SIM)'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {formatNum(d.ratedLoadPerHour, d.unit === 'L' ? 0 : 1)} {d.unit}/h
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-[11px] text-[#14213D]/65">
                        {formatShortUtc(d.lastChangedAt)} · {d.lastChangedBy}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-[#14213D]/65">Disabled</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODE 2: RECOMMENDATION MODE */}
      {mode === 'recommendation' && (
        <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#14213D]">AI-Identified Action Recommendations</h2>
              <p className="text-xs text-[#14213D]/65">
                Human-in-the-loop prompts derived from contextual device states, Isolation Forest anomaly scores, and persistent water-flow scans.
              </p>
            </div>
            <span className="font-mono text-[11px] text-[#14213D]">{dashboard.recommendations.length} active</span>
          </div>
          {dashboard.recommendations.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#14213D]/65">
              No active waste recommendations right now. Trigger a simulated scenario in the Test Scenarios tab or step the simulation clock to evaluate new sensor readings.
            </div>
          ) : (
            <div className="divide-y divide-[#14213D]/12">
              {dashboard.recommendations.map((rec) => {
                const sev = severityDisplay(rec.severity);
                return (
                  <div key={rec.id} className="p-4 flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                        <span className={`font-semibold ${sev.colorClass}`}>{sev.glyph} {sev.label}</span>
                        <span className="text-[#14213D]/55">·</span>
                        <span className="text-[#14213D]">{rec.roomLabel} ({rec.roomId})</span>
                        <span className="text-[#14213D]/55">·</span>
                        <span className="text-[#14213D]/78">ML score {rec.anomalyScore.toFixed(3)}</span>
                        <span className="text-[#14213D]/55">·</span>
                        <span className="text-[#14213D]">{formatSourceTag(rec.dataSource)}</span>
                      </div>
                      <p className="text-sm font-semibold text-[#14213D]">{rec.title}</p>
                      <p className="text-xs text-[#14213D]/78 leading-relaxed">{rec.reason}</p>
                      <p className="text-xs text-[#14213D]">
                        <span className="font-medium">Recommended action: </span>
                        {rec.recommendedAction}
                      </p>
                      <p className="text-[11px] font-mono text-[#14213D]/65">
                        Estimated hourly avoidance: {formatNum(rec.estimatedHourlySaving, rec.unit === 'L' ? 1 : 2)} {rec.unit}/h (ESTIMATED)
                      </p>
                    </div>
                    <div className="flex flex-wrap lg:flex-col gap-2 shrink-0">
                      {rec.linkedAlertId && (
                        <button
                          type="button"
                          onClick={() => onOpenAlert(rec.linkedAlertId!)}
                          className="px-3 py-1.5 text-xs font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
                        >
                          Open Alert Details
                        </button>
                      )}
                      {rec.canSimulateOff && (
                        <button
                          type="button"
                          onClick={() => onChangeMode('automation_simulation')}
                          className="px-3 py-1.5 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 whitespace-nowrap"
                        >
                          Test Virtual OFF
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* MODE 3: AUTOMATION SIMULATION MODE */}
      {mode === 'automation_simulation' && (
        <div className="space-y-5">
          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#14213D]">Virtual Device Controls (Simulation Only)</h2>
                <p className="text-xs text-[#14213D]/65">
                  Toggling a virtual device updates SQLite state, writes an immutable simulation audit event, and clears matching simulated faults. Zero real-world hardware is switched.
                </p>
              </div>
              <span className="font-mono text-[11px] font-semibold text-[#14213D]">SIMULATED ACTUATION ONLY</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-[#14213D]/[0.04] border-b border-[#14213D]/14 text-[#14213D]/78">
                    <th className="py-2.5 px-4 font-medium">Zone / Room</th>
                    <th className="py-2.5 px-4 font-medium">Virtual Device</th>
                    <th className="py-2.5 px-4 font-medium">State (SIMULATED)</th>
                    <th className="py-2.5 px-4 font-medium text-right">Rated Load</th>
                    <th className="py-2.5 px-4 font-medium">Virtual Simulation Action</th>
                    <th className="py-2.5 px-4 font-medium">Physical Hardware</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#14213D]/12">
                  {dashboard.devices.map((d) => (
                    <tr key={d.deviceId} className="hover:bg-[#14213D]/[0.05]">
                      <td className="py-2.5 px-4">
                        <span className="font-medium text-[#14213D]">{d.roomLabel}</span>
                        <span className="block text-[11px] font-mono text-[#14213D]/65">{d.roomId} · {d.sensorId}</span>
                      </td>
                      <td className="py-2.5 px-4">
                        <span className="font-medium text-[#14213D]">{d.deviceName}</span>
                        {d.isProtected && (
                          <span className="block text-[11px] text-[#14213D]/65">{d.protectionReason}</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-mono font-semibold">
                        <span className={d.status === 'ON' ? (d.isProtected ? 'text-[#14213D]' : 'text-[#14213D]') : 'text-[#14213D]/65'}>
                          {d.status} (SIMULATED)
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {formatNum(d.ratedLoadPerHour, d.unit === 'L' ? 0 : 1)} {d.unit}/h
                      </td>
                      <td className="py-2.5 px-4">
                        {d.isProtected ? (
                          <span className="inline-flex items-center gap-1.5 text-[11px] text-[#14213D]/65">
                            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                            Protected essential load
                          </span>
                        ) : d.status === 'ON' ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onSimulateToggle(d, 'OFF')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Power className="w-3.5 h-3.5" aria-hidden="true" />
                            Simulate OFF
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onSimulateToggle(d, 'ON')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#14213D]/85 bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-50 whitespace-nowrap"
                          >
                            <Power className="w-3.5 h-3.5" aria-hidden="true" />
                            Simulate ON
                          </button>
                        )}
                      </td>
                      <td className="py-2.5 px-4">
                        <button
                          type="button"
                          disabled
                          title="Physical hardware control is permanently disabled until certified relays and safety review are installed."
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-mono text-[#14213D]/55 bg-[#14213D]/[0.07] border border-[#14213D]/16 rounded cursor-not-allowed whitespace-nowrap"
                        >
                          <Lock className="w-3 h-3" aria-hidden="true" />
                          Disabled
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Automation Simulation Audit Log */}
          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-[#14213D]/14 flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#14213D]">Automation Simulation Event Log</h2>
              <span className="font-mono text-[11px] text-[#14213D]/65">{dashboard.automationEvents.length} recorded</span>
            </div>
            {dashboard.automationEvents.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#14213D]/65">
                No simulated OFF/ON commands recorded yet. Click <span className="font-medium text-[#14213D]">Simulate OFF</span> on any running virtual device above to log an event.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-[#14213D]/[0.04] border-b border-[#14213D]/14 text-[#14213D]/78">
                      <th className="py-2 px-4 font-medium">Time (UTC)</th>
                      <th className="py-2 px-4 font-medium">Room &amp; Device</th>
                      <th className="py-2 px-4 font-medium">Transition</th>
                      <th className="py-2 px-4 font-medium">Triggered By</th>
                      <th className="py-2 px-4 font-medium text-right">Simulated Savings</th>
                      <th className="py-2 px-4 font-medium">Physical Relay</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#14213D]/12">
                    {dashboard.automationEvents.map((ev) => (
                      <tr key={ev.id} className="hover:bg-[#14213D]/[0.05]">
                        <td className="py-2 px-4 font-mono tabular-nums text-[11px] text-[#14213D]/65">
                          {formatShortUtc(ev.timestamp)}
                        </td>
                        <td className="py-2 px-4">
                          <span className="font-medium text-[#14213D]">{ev.deviceName}</span>
                          <span className="block text-[11px] text-[#14213D]/65">{ev.roomLabel} ({ev.roomId})</span>
                        </td>
                        <td className="py-2 px-4 font-mono text-[11px]">
                          {ev.previousState} → <span className="font-semibold text-[#14213D]">{ev.newState}</span>
                        </td>
                        <td className="py-2 px-4 text-[#14213D]/85">{ev.triggeredBy}</td>
                        <td className="py-2 px-4 text-right font-mono tabular-nums">
                          {ev.simulatedSavingsAmount > 0
                            ? `${formatNum(ev.simulatedSavingsAmount, ev.unit === 'L' ? 1 : 2)} ${ev.unit} ($${ev.simulatedCostSavings.toFixed(2)}) SIM`
                            : '—'}
                        </td>
                        <td className="py-2 px-4 font-mono text-[11px] text-[#14213D]/65">Not actuated</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
