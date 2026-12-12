import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Droplets,
  Fan,
  Lightbulb,
  Lock,
  Power,
  RefreshCw,
  ShieldAlert,
  Sliders,
  Unlock,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import type {
  ActuatorCommandStatus,
  ActuatorCommandValue,
  ActuatorKind,
  ControlOperatingMode,
  ElectricityLoadClassification,
  LeakageControlStatus,
  MqttConnectionState,
  ResourceControlSnapshot,
  RestorePolicy,
  SensorReading,
  ZoneId,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatNum, formatShortUtc, formatUtcTimestamp } from '../lib/format.ts';
import type { WokwiZoneSnapshot } from '../lib/wokwiTelemetry.ts';

interface ResourceControlPanelProps {
  selectedZone: ZoneId;
  onSelectZone: (zoneId: ZoneId) => void;
  dataSourceMode: 'sqlite' | 'supabase';
  sqliteLatestByZone: Record<ZoneId, SensorReading | null>;
  supabaseZones?: Partial<Record<ZoneId, WokwiZoneSnapshot | null>>;
}

const MODE_DEFS: Array<{ id: ControlOperatingMode; label: string; hint: string }> = [
  {
    id: 'MANUAL',
    label: 'MANUAL MODE',
    hint: 'Administrator switches lights, fans & valves directly. Manual commands lock automatic override until released.',
  },
  {
    id: 'AUTOMATIC',
    label: 'AUTOMATIC MODE',
    hint: 'Grace-period empty-room electricity shutdown and unauthorized continuous water-flow valve isolation.',
  },
  {
    id: 'SAFE',
    label: 'SAFE MODE',
    hint: 'Stops automatic switching and dispatches each zone’s configured safe actuator state (requires ESP32 ACK).',
  },
];

function mqttStateLabel(state: MqttConnectionState): string {
  if (state === 'connected') return 'MQTT CONNECTED';
  if (state === 'connecting') return 'MQTT CONNECTING';
  if (state === 'disconnected') return 'MQTT DISCONNECTED';
  if (state === 'error') return 'MQTT ERROR';
  return 'MQTT NOT CONFIGURED';
}

function elecClassLabel(cls: ElectricityLoadClassification): string {
  switch (cls) {
    case 'occupied_load':
      return 'Occupied load (normal)';
    case 'unoccupied_waste_candidate':
      return 'Unoccupied above threshold';
    case 'appliances_off_standby':
      return 'Appliances OFF — standby / base load';
    case 'idle_below_threshold':
      return 'Idle below threshold';
    default:
      return 'Awaiting telemetry';
  }
}

function leakStatusLabel(status: LeakageControlStatus): string {
  switch (status) {
    case 'authorized_use':
      return 'Authorized water use active';
    case 'grace_monitoring':
      return 'Continuous flow — grace timer active';
    case 'possible_leak_valve_pending':
      return 'Possible leakage — valve isolation pending';
    case 'isolated_confirmed':
      return 'Isolated — valve confirmed CLOSED';
    case 'normal':
      return 'Normal';
    default:
      return 'Awaiting telemetry';
  }
}

function cmdStatusLabel(status: ActuatorCommandStatus): string {
  switch (status) {
    case 'acknowledged':
      return '● Acknowledged';
    case 'pending_ack':
      return '◫ Pending ACK';
    case 'rejected':
      return '✖ Rejected';
    case 'timeout':
      return '▲ Timed out';
    default:
      return '✖ Failed';
  }
}

export function ResourceControlPanel({
  selectedZone,
  onSelectZone,
  dataSourceMode,
  sqliteLatestByZone,
  supabaseZones,
}: ResourceControlPanelProps) {
  const [rc, setRc] = useState<ResourceControlSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showPolicyForm, setShowPolicyForm] = useState(false);

  // Held strictly in React memory (never localStorage or sessionStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [confirmPasscodeInput, setConfirmPasscodeInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);

  // Draft per-zone policy inputs
  const [draftElecThresh, setDraftElecThresh] = useState('0.65');
  const [draftElecGrace, setDraftElecGrace] = useState('60');
  const [draftRestorePolicy, setDraftRestorePolicy] = useState<RestorePolicy>('previous_auto');
  const [draftWaterThresh, setDraftWaterThresh] = useState('1.5');
  const [draftWaterGrace, setDraftWaterGrace] = useState('60');
  const [draftSafeLight, setDraftSafeLight] = useState<'ON' | 'OFF'>('OFF');
  const [draftSafeFan, setDraftSafeFan] = useState<'ON' | 'OFF'>('OFF');
  const [draftSafeValve, setDraftSafeValve] = useState<'OPEN' | 'CLOSED'>('CLOSED');

  const fetchState = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const snap = await api.getResourceControlState(adminToken, 'all');
        setRc(snap);
        if (adminToken && !snap.auth.authenticated) {
          setAdminToken(null);
        }
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'Unable to load Intelligent Resource Control state.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [adminToken],
  );

  useEffect(() => {
    void fetchState(false);
  }, [fetchState]);

  // Light polling while any command is waiting for ESP32 ACK or MQTT is actively connected
  const hasPendingAck = Boolean(
    rc?.zones.some((z) => z.lightPendingCommandId || z.fanPendingCommandId || z.valvePendingCommandId),
  );
  useEffect(() => {
    if (!hasPendingAck && rc?.mqtt.state !== 'connected') return;
    const timer = setInterval(() => {
      void fetchState(true);
    }, hasPendingAck ? 2500 : 10000);
    return () => clearInterval(timer);
  }, [hasPendingAck, rc?.mqtt.state, fetchState]);

  const activeZone = rc?.zones.find((z) => z.zoneId === selectedZone) ?? rc?.zones[0] ?? null;

  useEffect(() => {
    if (!activeZone) return;
    setDraftElecThresh(String(activeZone.elecMinThresholdKwh));
    setDraftElecGrace(String(activeZone.elecGraceSeconds));
    setDraftRestorePolicy(activeZone.restorePolicy);
    setDraftWaterThresh(String(activeZone.waterLeakThresholdLpm));
    setDraftWaterGrace(String(activeZone.waterGraceSeconds));
    setDraftSafeLight(activeZone.safeLightState);
    setDraftSafeFan(activeZone.safeFanState);
    setDraftSafeValve(activeZone.safeValveState);
  }, [activeZone?.zoneId, activeZone?.updatedAt]);

  const getCurrentTelemetryForZone = (zoneId: ZoneId) => {
    if (dataSourceMode === 'supabase') {
      const sz = supabaseZones?.[zoneId];
      if (!sz || !sz.hasData) {
        return {
          occupancy: null,
          electricityKwh: null,
          waterFlowLpm: null,
          sourceLabel: 'SUPABASE_SIMULATED',
          recordedAt: null,
          elecUnit: 'kWh',
          waterUnit: 'L/min',
        };
      }
      return {
        occupancy: sz.occupancy,
        electricityKwh: sz.electricityUsage ? sz.electricityUsage.value : null,
        waterFlowLpm: sz.waterFlow ? sz.waterFlow.value : null,
        sourceLabel: sz.sourceLabel || 'SUPABASE_SIMULATED',
        recordedAt: sz.lastRecordedAt,
        elecUnit: sz.electricityUsage?.unit ?? 'kWh',
        waterUnit: sz.waterFlow?.unit ?? 'L/min',
      };
    }
    const r = sqliteLatestByZone[zoneId];
    return {
      occupancy: r ? r.occupancy : null,
      electricityKwh: r ? r.electricityKwh : null,
      waterFlowLpm: r ? Math.round((r.waterLitres / 60) * 1000) / 1000 : null,
      sourceLabel: 'LOCAL_SQLITE_SIMULATED',
      recordedAt: r?.timestamp ?? null,
      elecUnit: 'kWh',
      waterUnit: 'L/min (est. from L/h)',
    };
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rc) return;
    setAuthError(null);
    setAuthBusy(true);
    try {
      if (rc.auth.authMode === 'setup_required') {
        if (passcodeInput.trim().length < 8) {
          setAuthError('Choose a passcode of at least 8 characters.');
          return;
        }
        if (passcodeInput !== confirmPasscodeInput) {
          setAuthError('Passcodes do not match.');
          return;
        }
        const res = await api.setupResourceControlAdmin(passcodeInput);
        setAdminToken(res.token);
        setPasscodeInput('');
        setConfirmPasscodeInput('');
        setInfoBanner('One-time administrator passcode saved on the server. Session is unlocked in memory.');
      } else {
        const res = await api.loginResourceControlAdmin(passcodeInput);
        setAdminToken(res.token);
        setPasscodeInput('');
        setInfoBanner('Administrator controls unlocked for this session.');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    setAuthBusy(true);
    try {
      await api.logoutResourceControlAdmin(adminToken);
      setAdminToken(null);
      setInfoBanner('Administrator controls locked.');
    } finally {
      setAuthBusy(false);
    }
  };

  const requireToken = (): string | null => {
    if (!adminToken || !rc?.auth.authenticated) {
      setErrorBanner('Unlock administrator controls above before changing automation settings or sending actuator commands.');
      return null;
    }
    return adminToken;
  };

  const handleMasterChange = async (payload: {
    masterAutomationEnabled?: boolean;
    operatingMode?: ControlOperatingMode;
    emergency?: boolean;
  }) => {
    const token = requireToken();
    if (!token) return;
    setBusy(true);
    setErrorBanner(null);
    setInfoBanner(null);
    try {
      const res = await api.setResourceControlMaster(token, payload);
      setRc(res.snapshot);
      if (res.warning) {
        setErrorBanner(res.warning);
      } else if (payload.operatingMode === 'SAFE') {
        setInfoBanner('SAFE MODE selected. Safe-state commands dispatched — awaiting ESP32 acknowledgements.');
      } else if (payload.operatingMode) {
        setInfoBanner(`Operating mode switched to ${payload.operatingMode}.`);
      } else {
        setInfoBanner(
          payload.masterAutomationEnabled
            ? 'Master automation enabled. Automatic actions trigger in AUTOMATIC mode after each zone’s grace period.'
            : 'Master automation paused.',
        );
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to update master control.');
    } finally {
      setBusy(false);
    }
  };

  const handleCommand = async (actuator: ActuatorKind, command: ActuatorCommandValue) => {
    if (!activeZone) return;
    const token = requireToken();
    if (!token) return;
    setBusy(true);
    setErrorBanner(null);
    setInfoBanner(null);
    try {
      const res = await api.sendActuatorCommand(token, activeZone.zoneId, {
        actuator,
        command,
        initiatedBy: 'MANUAL',
      });
      if (res.snapshot) setRc(res.snapshot);
      if (!res.ok) {
        setErrorBanner(res.error ?? 'Command failed. Confirmed actuator state was NOT changed.');
      } else {
        setInfoBanner(
          res.message ??
            `${activeZone.zoneName} ${actuator} ${command} sent (pending ESP32 acknowledgement).`,
        );
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to send actuator command.');
    } finally {
      setBusy(false);
    }
  };

  const handleZonePatch = async (patch: Parameters<typeof api.updateResourceZoneConfig>[2], successMsg: string) => {
    if (!activeZone) return;
    const token = requireToken();
    if (!token) return;
    setBusy(true);
    setErrorBanner(null);
    setInfoBanner(null);
    try {
      const res = await api.updateResourceZoneConfig(token, activeZone.zoneId, patch);
      setRc(res.snapshot);
      setInfoBanner(
        res.zone.configSyncedToEsp32
          ? `${successMsg} Synced via MQTT.`
          : `${successMsg} Saved locally (pending MQTT sync to ESP32).`,
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to save zone setting.');
    } finally {
      setBusy(false);
    }
  };

  const handleSavePolicies = async (e: React.FormEvent) => {
    e.preventDefault();
    await handleZonePatch(
      {
        elecMinThresholdKwh: Number(draftElecThresh),
        elecGraceSeconds: Number(draftElecGrace),
        restorePolicy: draftRestorePolicy,
        waterLeakThresholdLpm: Number(draftWaterThresh),
        waterGraceSeconds: Number(draftWaterGrace),
        safeLightState: draftSafeLight,
        safeFanState: draftSafeFan,
        safeValveState: draftSafeValve,
      },
      `${activeZone?.zoneName ?? 'Zone'} automation policy updated.`,
    );
  };

  const handleReleaseOverride = async (actuator: ActuatorKind | 'all') => {
    if (!activeZone) return;
    const token = requireToken();
    if (!token) return;
    setBusy(true);
    setErrorBanner(null);
    setInfoBanner(null);
    try {
      const res = await api.releaseActuatorOverride(token, activeZone.zoneId, actuator);
      setRc(res.snapshot);
      setInfoBanner(`Released manual override for ${activeZone.zoneName} (${actuator}).`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to release manual override.');
    } finally {
      setBusy(false);
    }
  };

  const handleEvaluateNow = async () => {
    const token = requireToken();
    if (!token || !rc) return;
    setBusy(true);
    setErrorBanner(null);
    setInfoBanner(null);
    try {
      const payload = rc.zones.map((z) => {
        const live = getCurrentTelemetryForZone(z.zoneId);
        return {
          zoneId: z.zoneId,
          occupancy: live.occupancy,
          electricityKwh: live.electricityKwh,
          waterFlowLpm: live.waterFlowLpm,
          sourceLabel: live.sourceLabel,
          recordedAt: live.recordedAt,
        };
      });
      const res = await api.evaluateResourceControl(token, payload);
      setRc(res.snapshot);
      if (res.warning) {
        setErrorBanner(res.warning);
      } else {
        setInfoBanner(
          `Evaluated ${res.evaluatedZones} zones from ${
            dataSourceMode === 'supabase' ? 'Supabase (Wokwi SIMULATED)' : 'Local Offline (SQLite)'
          } readings.`,
        );
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Evaluation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDismissAlert = async (alertId: string) => {
    const token = requireToken();
    if (!token) return;
    setBusy(true);
    try {
      const res = await api.resolveResourceControlAlert(token, alertId);
      setRc(res.snapshot);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to resolve alert.');
    } finally {
      setBusy(false);
    }
  };

  const liveTel = activeZone ? getCurrentTelemetryForZone(activeZone.zoneId) : null;
  const isUnlocked = Boolean(adminToken && rc?.auth.authenticated);
  const mqttConnected = rc?.mqtt.state === 'connected';

  return (
    <section
      aria-labelledby="intelligent-resource-control-heading"
      className="bg-[#F4EDE0] border border-[#14213D]/26 rounded-md overflow-hidden"
    >
      {/* Header */}
      <div className="bg-[#14213D] text-[#F4EDE0] px-5 py-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-mono text-[10.5px] uppercase tracking-wider text-[#FF6B5B]">
            Bidirectional IoT Actuator Control · Wokwi SIMULATED
          </p>
          <h2 id="intelligent-resource-control-heading" className="text-base font-semibold text-[#F4EDE0] mt-0.5">
            INTELLIGENT RESOURCE CONTROL
          </h2>
          <p className="text-xs text-[#F4EDE0]/75 mt-0.5">
            Automatic electricity and water conservation across zones 1–5. States update only after ESP32 MQTT acknowledgement.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`inline-flex items-center gap-1.5 font-mono text-[11px] px-2.5 py-1 rounded border ${
              mqttConnected
                ? 'bg-[#F4EDE0]/12 border-[#F4EDE0]/35 text-[#F4EDE0]'
                : 'bg-[#FF6B5B]/18 border-[#FF6B5B] text-[#F4EDE0]'
            }`}
          >
            {mqttConnected ? <Wifi className="w-3.5 h-3.5 text-[#FF6B5B]" /> : <WifiOff className="w-3.5 h-3.5 text-[#FF6B5B]" />}
            {rc ? mqttStateLabel(rc.mqtt.state) : 'LOADING'}
          </span>
          <span className="font-mono text-[11px] px-2.5 py-1 rounded border border-[#F4EDE0]/25 text-[#F4EDE0]/85">
            ESP32: {activeZone?.esp32Online ? 'ONLINE' : 'NO HEARTBEAT'}
          </span>
          <button
            type="button"
            onClick={() => void fetchState(false)}
            disabled={loading}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#F4EDE0]/30 text-[#F4EDE0] hover:bg-[#F4EDE0]/10 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {!rc ? (
        <div className="p-5 text-xs text-[#14213D]/70">Loading Intelligent Resource Control state...</div>
      ) : (
        <div className="p-5 space-y-5">
          {/* Honest MQTT connection / missing requirements notice */}
          {(!rc.mqtt.configured || rc.mqtt.state === 'disconnected' || rc.mqtt.state === 'error') && (
            <div className="bg-[#14213D]/[0.05] border border-[#FF6B5B] rounded-md px-4 py-3 text-xs text-[#14213D] space-y-1.5">
              <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-[#FF6B5B] shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    {!rc.mqtt.configured
                      ? 'MQTT broker and existing ESP32 topic paths are not configured yet.'
                      : rc.mqtt.lastError || `MQTT broker (${rc.mqtt.brokerHost}) is ${rc.mqtt.state}.`}
                  </p>
                  <p className="text-[#14213D]/78">
                    Sending a switch command right now will return a failed status and leave confirmed actuator states unchanged — ECONEX never simulates a successful ESP32 ACK when disconnected.
                  </p>
                  {rc.mqtt.missingRequirements.length > 0 && (
                    <ul className="list-disc pl-4 font-mono text-[11px] text-[#14213D]/85 space-y-0.5 pt-0.5">
                      {rc.mqtt.missingRequirements.map((req) => (
                        <li key={req}>{req}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Administrator authentication bar (session token stays in memory only) */}
          <div className="bg-[#14213D]/[0.04] border border-[#14213D]/18 rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            {isUnlocked ? (
              <>
                <div className="flex items-center gap-2 text-[#14213D]">
                  <Unlock className="w-4 h-4 text-[#FF6B5B]" aria-hidden="true" />
                  <span>
                    <span className="font-semibold">Administrator controls unlocked</span> ({rc.auth.actorLabel} ·{' '}
                    {rc.auth.authMode === 'env_secret' ? 'managed by secret' : 'local passcode hash'}).
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  disabled={authBusy}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded border border-[#14213D]/30 bg-[#F4EDE0] text-[#14213D] font-medium hover:border-[#FF6B5B]"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Lock Controls</span>
                </button>
              </>
            ) : (
              <form onSubmit={handleAuthSubmit} className="w-full flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-[#14213D]">
                  <Lock className="w-4 h-4 text-[#FF6B5B] shrink-0" aria-hidden="true" />
                  <span>
                    {rc.auth.authMode === 'setup_required'
                      ? 'First-run administrator setup: choose a passcode (min 8 chars) to lock actuator controls.'
                      : 'Administrator sign-in required to toggle modes, edit automation policies, or dispatch commands.'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    autoComplete={rc.auth.authMode === 'setup_required' ? 'new-password' : 'current-password'}
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    placeholder={rc.auth.authMode === 'setup_required' ? 'New admin passcode' : 'Admin passcode'}
                    className="px-2.5 py-1.5 rounded border border-[#14213D]/28 bg-[#F4EDE0] text-[#14213D] text-xs w-44"
                  />
                  {rc.auth.authMode === 'setup_required' && (
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={confirmPasscodeInput}
                      onChange={(e) => setConfirmPasscodeInput(e.target.value)}
                      placeholder="Confirm passcode"
                      className="px-2.5 py-1.5 rounded border border-[#14213D]/28 bg-[#F4EDE0] text-[#14213D] text-xs w-40"
                    />
                  )}
                  <button
                    type="submit"
                    disabled={authBusy || !passcodeInput.trim()}
                    className="px-3 py-1.5 rounded bg-[#FF6B5B] text-[#14213D] font-semibold hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap"
                  >
                    {rc.auth.authMode === 'setup_required' ? 'Set Passcode & Unlock' : 'Unlock'}
                  </button>
                </div>
                {authError && <p className="w-full text-[11px] font-medium text-[#FF6B5B]">{authError}</p>}
              </form>
            )}
          </div>

          {/* Feedback banners */}
          {errorBanner && (
            <div
              role="alert"
              className="bg-[#FF6B5B]/14 border border-[#FF6B5B] rounded-md px-4 py-2.5 text-xs text-[#14213D] flex items-start justify-between gap-3"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-[#FF6B5B] shrink-0 mt-0.5" />
                <span>{errorBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="font-mono text-[11px] underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
          {infoBanner && (
            <div className="bg-[#14213D]/[0.07] border border-[#14213D]/25 rounded-md px-4 py-2.5 text-xs text-[#14213D] flex items-center justify-between gap-3">
              <span>{infoBanner}</span>
              <button
                type="button"
                onClick={() => setInfoBanner(null)}
                className="font-mono text-[11px] underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* A. MASTER AUTOMATION SWITCH & OPERATING MODES */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[#14213D]">
                  A. Master Automation &amp; Operating Mode
                </h3>
                <p className="text-[11px] text-[#14213D]/68 mt-0.5">
                  Mode: <span className="font-mono font-semibold text-[#14213D]">{rc.operatingMode}</span> · Last set by{' '}
                  <span className="font-mono font-semibold text-[#14213D]">{rc.lastModeChangedBy}</span>
                  {rc.lastModeChangedAt ? ` at ${formatShortUtc(rc.lastModeChangedAt)} UTC` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  disabled={busy || !isUnlocked || rc.operatingMode === 'SAFE'}
                  onClick={() => void handleMasterChange({ masterAutomationEnabled: !rc.masterAutomationEnabled })}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded font-semibold border transition-colors disabled:opacity-50 ${
                    rc.masterAutomationEnabled
                      ? 'bg-[#FF6B5B] border-[#FF6B5B] text-[#14213D]'
                      : 'bg-[#14213D] border-[#14213D] text-[#F4EDE0]'
                  }`}
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>Master Automation: {rc.masterAutomationEnabled ? 'ON' : 'OFF'}</span>
                </button>
                <button
                  type="button"
                  disabled={busy || !isUnlocked}
                  onClick={() => void handleEvaluateNow()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#14213D]/30 bg-[#F4EDE0] text-[#14213D] font-medium hover:border-[#FF6B5B] disabled:opacity-50"
                >
                  <span>Evaluate Active Readings</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3" role="radiogroup" aria-label="Resource control operating mode">
              {MODE_DEFS.map((m) => {
                const active = rc.operatingMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={busy || !isUnlocked}
                    onClick={() => void handleMasterChange({ operatingMode: m.id, emergency: m.id === 'SAFE' })}
                    className={`text-left p-3.5 rounded-md border transition-colors disabled:opacity-65 ${
                      active
                        ? 'bg-[#14213D] border-[#14213D] text-[#F4EDE0]'
                        : 'bg-[#F4EDE0] border-[#14213D]/22 text-[#14213D] hover:border-[#FF6B5B]'
                    }`}
                  >
                    <p className={`font-mono text-[11px] font-semibold ${active ? 'text-[#FF6B5B]' : 'text-[#14213D]'}`}>
                      {m.label}
                    </p>
                    <p className={`text-[11px] mt-1 leading-relaxed ${active ? 'text-[#F4EDE0]/82' : 'text-[#14213D]/72'}`}>
                      {m.hint}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* D. ZONE CONTROL TABS (Zones 1..5) */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#14213D]">
                Zone Control (Independent Actuators &amp; Policies)
              </h3>
              {activeZone && (
                <button
                  type="button"
                  onClick={() => setShowPolicyForm((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#14213D] px-2.5 py-1 rounded border border-[#14213D]/25 hover:border-[#FF6B5B]"
                >
                  <Sliders className="w-3.5 h-3.5 text-[#FF6B5B]" />
                  <span>{showPolicyForm ? 'Hide Zone Settings' : 'Thresholds & Grace Period'}</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2" role="tablist" aria-label="Campus actuator control zones">
              {rc.zones.map((z) => {
                const isSelected = activeZone?.zoneId === z.zoneId;
                const hasOverride = z.lightManualOverride || z.fanManualOverride || z.valveManualOverride;
                const hasPending = Boolean(z.lightPendingCommand || z.fanPendingCommand || z.valvePendingCommand);
                const shortState = (s: string) => (s === 'UNKNOWN' ? '—' : s);
                return (
                  <button
                    key={z.zoneId}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => onSelectZone(z.zoneId)}
                    className={`text-left px-3 py-2.5 rounded-md border transition-colors ${
                      isSelected
                        ? 'bg-[#14213D] border-[#FF6B5B] text-[#F4EDE0]'
                        : 'bg-[#F4EDE0] border-[#14213D]/22 text-[#14213D] hover:bg-[#14213D]/[0.05]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className={`font-mono text-[10px] ${isSelected ? 'text-[#FF6B5B]' : 'text-[#14213D]/62'}`}>
                        ZONE {z.numericZoneId}
                      </span>
                      {(hasOverride || hasPending) && (
                        <span className="font-mono text-[9.5px] text-[#FF6B5B]">
                          {hasPending ? 'ACK…' : 'OVR'}
                        </span>
                      )}
                    </div>
                    <p className="text-xs font-semibold truncate mt-0.5">{z.zoneName}</p>
                    <p className={`font-mono text-[10px] mt-1 tabular-nums ${isSelected ? 'text-[#F4EDE0]/78' : 'text-[#14213D]/68'}`}>
                      L:{shortState(z.lightConfirmedState)} · F:{shortState(z.fanConfirmedState)} · V:{shortState(z.valveConfirmedState)}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* B. ELECTRICITY CONTROL & C. WATER CONTROL */}
          {activeZone && liveTel && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Electricity Control */}
              <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-4 space-y-4">
                <div className="flex items-start justify-between gap-2 border-b border-[#14213D]/14 pb-3">
                  <div className="flex items-center gap-2">
                    <Zap className="w-4 h-4 text-[#FF6B5B]" />
                    <div>
                      <h4 className="text-sm font-semibold text-[#14213D]">
                        B. Electricity Control · {activeZone.zoneName}
                      </h4>
                      <p className="text-[11px] font-mono text-[#14213D]/62">
                        zone_id {activeZone.numericZoneId} · grace {activeZone.elecGraceSeconds}s · min {activeZone.elecMinThresholdKwh} kWh
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy || !isUnlocked}
                    onClick={() =>
                      void handleZonePatch(
                        { autoElectricityEnabled: !activeZone.autoElectricityEnabled },
                        `${activeZone.zoneName} automatic electricity conservation ${!activeZone.autoElectricityEnabled ? 'enabled' : 'disabled'}.`,
                      )
                    }
                    className={`font-mono text-[10.5px] font-semibold px-2.5 py-1 rounded border disabled:opacity-50 ${
                      activeZone.autoElectricityEnabled
                        ? 'bg-[#14213D] border-[#14213D] text-[#F4EDE0]'
                        : 'bg-[#F4EDE0] border-[#14213D]/30 text-[#14213D]/75'
                    }`}
                  >
                    AUTO: {activeZone.autoElectricityEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Light & Fan actuator rows */}
                <div className="space-y-2.5 text-xs">
                  {/* Light */}
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded px-3 py-2.5">
                    <div>
                      <div className="flex items-center gap-1.5 font-semibold text-[#14213D]">
                        <Lightbulb className="w-3.5 h-3.5 text-[#FF6B5B]" />
                        <span>Simulated Light</span>
                        <span className="font-mono text-[11px] text-[#14213D]/72">
                          ({activeZone.lightConfirmedState === 'UNKNOWN' ? 'Unconfirmed' : `Confirmed ${activeZone.lightConfirmedState}`})
                        </span>
                      </div>
                      <p className="font-mono text-[10.5px] text-[#14213D]/62">
                        {activeZone.lightDeviceId}
                        {activeZone.lightPendingCommand ? ` · Pending ${activeZone.lightPendingCommand} (awaiting ACK)` : ''}
                        {activeZone.lightManualOverride ? ' · MANUAL OVERRIDE' : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {activeZone.lightManualOverride && (
                        <button
                          type="button"
                          disabled={busy || !isUnlocked}
                          onClick={() => void handleReleaseOverride('light')}
                          className="font-mono text-[10.5px] underline text-[#14213D] mr-1 disabled:opacity-50"
                        >
                          Release
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || !isUnlocked}
                        onClick={() => void handleCommand('light', 'ON')}
                        className={`px-2.5 py-1 rounded font-mono text-[11px] font-semibold border disabled:opacity-50 ${
                          activeZone.lightConfirmedState === 'ON'
                            ? 'bg-[#FF6B5B] border-[#FF6B5B] text-[#14213D]'
                            : 'bg-[#F4EDE0] border-[#14213D]/30 text-[#14213D] hover:border-[#FF6B5B]'
                        }`}
                      >
                        ON
                      </button>
                      <button
                        type="button"
                        disabled={busy || !isUnlocked}
                        onClick={() => void handleCommand('light', 'OFF')}
                        className={`px-2.5 py-1 rounded font-mono text-[11px] font-semibold border disabled:opacity-50 ${
                          activeZone.lightConfirmedState === 'OFF'
                            ? 'bg-[#14213D] border-[#14213D] text-[#F4EDE0]'
                            : 'bg-[#F4EDE0] border-[#14213D]/30 text-[#14213D] hover:border-[#14213D]'
                        }`}
                      >
                        OFF
                      </button>
                    </div>
                  </div>

                  {/* Fan */}
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded px-3 py-2.5">
                    <div>
                      <div className="flex items-center gap-1.5 font-semibold text-[#14213D]">
                        <Fan className="w-3.5 h-3.5 text-[#FF6B5B]" />
                        <span>Simulated Fan</span>
                        <span className="font-mono text-[11px] text-[#14213D]/72">
                          ({activeZone.fanConfirmedState === 'UNKNOWN' ? 'Unconfirmed' : `Confirmed ${activeZone.fanConfirmedState}`})
                        </span>
                      </div>
                      <p className="font-mono text-[10.5px] text-[#14213D]/62">
                        {activeZone.fanDeviceId}
                        {activeZone.fanPendingCommand ? ` · Pending ${activeZone.fanPendingCommand} (awaiting ACK)` : ''}
                        {activeZone.fanManualOverride ? ' · MANUAL OVERRIDE' : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {activeZone.fanManualOverride && (
                        <button
                          type="button"
                          disabled={busy || !isUnlocked}
                          onClick={() => void handleReleaseOverride('fan')}
                          className="font-mono text-[10.5px] underline text-[#14213D] mr-1 disabled:opacity-50"
                        >
                          Release
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || !isUnlocked}
                        onClick={() => void handleCommand('fan', 'ON')}
                        className={`px-2.5 py-1 rounded font-mono text-[11px] font-semibold border disabled:opacity-50 ${
                          activeZone.fanConfirmedState === 'ON'
                            ? 'bg-[#FF6B5B] border-[#FF6B5B] text-[#14213D]'
                            : 'bg-[#F4EDE0] border-[#14213D]/30 text-[#14213D] hover:border-[#FF6B5B]'
                        }`}
                      >
                        ON
                      </button>
                      <button
                        type="button"
                        disabled={busy || !isUnlocked}
                        onClick={() => void handleCommand('fan', 'OFF')}
                        className={`px-2.5 py-1 rounded font-mono text-[11px] font-semibold border disabled:opacity-50 ${
                          activeZone.fanConfirmedState === 'OFF'
                            ? 'bg-[#14213D] border-[#14213D] text-[#F4EDE0]'
                            : 'bg-[#F4EDE0] border-[#14213D]/30 text-[#14213D] hover:border-[#14213D]'
                        }`}
                      >
                        OFF
                      </button>
                    </div>
                  </div>
                </div>

                {/* Authorized electricity override */}
                <label className="flex items-center justify-between gap-2 text-xs text-[#14213D] pt-0.5 cursor-pointer">
                  <span>Authorized override (pause auto-shutoff while empty)</span>
                  <input
                    type="checkbox"
                    disabled={busy || !isUnlocked}
                    checked={activeZone.authorizedElecOverride}
                    onChange={(e) =>
                      void handleZonePatch(
                        { authorizedElecOverride: e.target.checked },
                        `${activeZone.zoneName} authorized electricity override ${e.target.checked ? 'enabled' : 'cleared'}.`,
                      )
                    }
                    className="accent-[#FF6B5B]"
                  />
                </label>

                <dl className="divide-y divide-[#14213D]/12 text-xs border-t border-[#14213D]/14">
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-[#14213D]/68">Occupancy status</dt>
                    <dd className="font-mono tabular-nums text-[#14213D]">
                      {liveTel.occupancy === null ? '— (no reading)' : liveTel.occupancy === 0 ? '0 (Unoccupied)' : `${liveTel.occupancy} detected`}
                    </dd>
                  </div>
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-[#14213D]/68">Current electricity</dt>
                    <dd className="font-mono tabular-nums text-[#14213D]">
                      {liveTel.electricityKwh === null ? '—' : `${formatNum(liveTel.electricityKwh, 2)} ${liveTel.elecUnit}`}
                    </dd>
                  </div>
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-[#14213D]/68">Load classification</dt>
                    <dd className="font-medium text-[#14213D] text-right">
                      {elecClassLabel(activeZone.electricityClassification)}
                      {activeZone.elecGraceRemainingSeconds !== null ? ` (${activeZone.elecGraceRemainingSeconds}s left)` : ''}
                    </dd>
                  </div>
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-[#14213D]/68">Wasted without occupancy (est.)</dt>
                    <dd className="font-mono tabular-nums text-[#14213D]">{formatNum(activeZone.estimatedUnoccupiedWasteKwh, 2)} kWh</dd>
                  </div>
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-[#14213D]/68">Electricity saved (ESTIMATED / MEASURED)</dt>
                    <dd className="font-mono tabular-nums text-[#14213D]">
                      {formatNum(activeZone.estimatedElectricitySavedKwh, 2)} / {formatNum(activeZone.measuredElectricitySavedKwh, 2)} kWh
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Water Control */}
              <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-4 space-y-4">
                <div className="flex items-start justify-between gap-2 border-b border-[#14213D]/14 pb-3">
                  <div className="flex items-center gap-2">
                    <Droplets className="w-4 h-4 text-[#FF6B5B]" />
                    <div>
                      <h4 className="text-sm font-semibold text-[#14213D]">
                        C. Water Control · {activeZone.zoneName}
                      </h4>
                      <p className="text-[11px] font-mono text-[#14213D]/62">
                        zone_id {activeZone.numericZoneId} · grace {activeZone.waterGraceSeconds}s · leak ≥ {activeZone.waterLeakThresholdLpm} L/min
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy || !isUnlocked}
                    onClick={() =>
                      void handleZonePatch(
                        { autoWaterEnabled: !activeZone.autoWaterEnabled },
                        `${activeZone.zoneName} automatic leakage protection ${!activeZone.autoWaterEnabled ? 'enabled' : 'disabled'}.`,
                      )
                    }
                    className={`font-mono text-[10.5px] font-semibold px-2.5 py-1 rounded border disabled:opacity-50 ${
                      activeZone.autoWaterEnabled
                        ? 'bg-[#14213D] border-[#14213D] text-[#F4EDE0]'
                        : 'bg-[#F4EDE0] border-[#14213D]/30 text-[#14213D]/75'
                    }`}
                  >
                    AUTO: {activeZone.autoWaterEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Valve actuator row */}
                <div className="flex flex-wrap items-center justify-between gap-2 bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded px-3 py-2.5 text-xs">
                  <div>
                    <div className="flex items-center gap-1.5 font-semibold text-[#14213D]">
                      <Droplets className="w-3.5 h-3.5 text-[#FF6B5B]" />
                      <span>Simulated Water Valve</span>
                      <span className="font-mono text-[11px] text-[#14213D]/72">
                        ({activeZone.valveConfirmedState === 'UNKNOWN' ? 'Unconfirmed' : `Confirmed ${activeZone.valveConfirmedState}`})
                      </span>
                    </div>
                    <p className="font-mono text-[10.5px] text-[#14213D]/62">
                      {activeZone.valveDeviceId}
                      {activeZone.valvePendingCommand ? ` · Pending ${activeZone.valvePendingCommand} (awaiting ACK)` : ''}
                      {activeZone.valveManualOverride ? ' · MANUAL OVERRIDE' : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {activeZone.valveManualOverride && (
                      <button
                        type="button"
                        disabled={busy || !isUnlocked}
                        onClick={() => void handleReleaseOverride('valve')}
                        className="font-mono text-[10.5px] underline text-[#14213D] mr-1 disabled:opacity-50"
                      >
                        Release
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy || !isUnlocked}
                      onClick={() => void handleCommand('valve', 'OPEN')}
                      className={`px-2.5 py-1 rounded font-mono text-[11px] font-semibold border disabled:opacity-50 ${
                        activeZone.valveConfirmedState === 'OPEN'
                          ? 'bg-[#FF6B5B] border-[#FF6B5B] text-[#14213D]'
                          : 'bg-[#F4EDE0] border-[#14213D]/30 text-[#14213D] hover:border-[#FF6B5B]'
                      }`}
                    >
                      OPEN
                    </button>
                    <button
                      type="button"
                      disabled={busy || !isUnlocked}
                      onClick={() => void handleCommand('valve', 'CLOSE')}
                      className={`px-2.5 py-1 rounded font-mono text-[11px] font-semibold border disabled:opacity-50 ${
                        activeZone.valveConfirmedState === 'CLOSED'
                          ? 'bg-[#14213D] border-[#14213D] text-[#F4EDE0]'
                          : 'bg-[#F4EDE0] border-[#14213D]/30 text-[#14213D] hover:border-[#14213D]'
                      }`}
                    >
                      CLOSE
                    </button>
                  </div>
                </div>

                {/* Authorized water use guard */}
                <label className="flex items-center justify-between gap-2 text-xs text-[#14213D] cursor-pointer">
                  <span>Authorized water-use activity in progress (blocks auto-close)</span>
                  <input
                    type="checkbox"
                    disabled={busy || !isUnlocked}
                    checked={activeZone.authorizedWaterUse}
                    onChange={(e) =>
                      void handleZonePatch(
                        { authorizedWaterUse: e.target.checked },
                        `${activeZone.zoneName} authorized water-use lock ${e.target.checked ? 'enabled' : 'cleared'}.`,
                      )
                    }
                    className="accent-[#FF6B5B]"
                  />
                </label>

                <dl className="divide-y divide-[#14213D]/12 text-xs border-t border-[#14213D]/14">
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-[#14213D]/68">Current water flow</dt>
                    <dd className="font-mono tabular-nums text-[#14213D]">
                      {liveTel.waterFlowLpm === null ? '—' : `${formatNum(liveTel.waterFlowLpm, 2)} ${liveTel.waterUnit}`}
                    </dd>
                  </div>
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-[#14213D]/68">Leakage status</dt>
                    <dd className="font-medium text-[#14213D] text-right">
                      {leakStatusLabel(activeZone.leakageStatus)}
                      {activeZone.waterGraceRemainingSeconds !== null ? ` (${activeZone.waterGraceRemainingSeconds}s left)` : ''}
                    </dd>
                  </div>
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-[#14213D]/68">Valve status (confirmed)</dt>
                    <dd className="font-mono text-[#14213D]">{activeZone.valveConfirmedState}</dd>
                  </div>
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-[#14213D]/68">Water saved (ESTIMATED / MEASURED)</dt>
                    <dd className="font-mono tabular-nums text-[#14213D]">
                      {formatNum(activeZone.estimatedWaterSavedLitres, 1)} / {formatNum(activeZone.measuredWaterSavedLitres, 1)} L
                    </dd>
                  </div>
                  <div className="py-1.5 flex justify-between gap-2">
                    <dt className="text-[#14213D]/68">Last valve operation</dt>
                    <dd className="font-mono text-[11px] text-[#14213D] text-right">
                      {activeZone.lastValveOpSummary
                        ? `${activeZone.lastValveOpSummary} · ${activeZone.lastValveOpAt ? formatShortUtc(activeZone.lastValveOpAt) : ''}`
                        : 'None confirmed yet'}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          )}

          {/* Collapsible per-zone policy configuration */}
          {showPolicyForm && activeZone && (
            <form
              onSubmit={handleSavePolicies}
              className="bg-[#14213D]/[0.04] border border-[#14213D]/20 rounded-md p-4 space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-semibold text-[#14213D]">
                  Automation Policy &amp; Safe States · {activeZone.zoneName}
                </h4>
                <span className="font-mono text-[10.5px] text-[#14213D]/68">
                  ESP32 Config: {activeZone.configSyncedToEsp32 ? 'SYNCED' : 'LOCAL ONLY (PENDING MQTT)'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <label className="space-y-1">
                  <span className="text-[#14213D]/75 block">Min electricity threshold (kWh)</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    max="100"
                    value={draftElecThresh}
                    onChange={(e) => setDraftElecThresh(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-[#14213D]/25 bg-[#F4EDE0] font-mono text-[#14213D]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#14213D]/75 block">Electricity grace period (sec)</span>
                  <input
                    type="number"
                    step="5"
                    min="5"
                    max="3600"
                    value={draftElecGrace}
                    onChange={(e) => setDraftElecGrace(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-[#14213D]/25 bg-[#F4EDE0] font-mono text-[#14213D]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#14213D]/75 block">Water leak threshold (L/min)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    max="200"
                    value={draftWaterThresh}
                    onChange={(e) => setDraftWaterThresh(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-[#14213D]/25 bg-[#F4EDE0] font-mono text-[#14213D]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#14213D]/75 block">Water grace period (sec)</span>
                  <input
                    type="number"
                    step="5"
                    min="5"
                    max="3600"
                    value={draftWaterGrace}
                    onChange={(e) => setDraftWaterGrace(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-[#14213D]/25 bg-[#F4EDE0] font-mono text-[#14213D]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#14213D]/75 block">Occupancy restore policy</span>
                  <select
                    value={draftRestorePolicy}
                    onChange={(e) => setDraftRestorePolicy(e.target.value as RestorePolicy)}
                    className="w-full px-2.5 py-1.5 rounded border border-[#14213D]/25 bg-[#F4EDE0] text-[#14213D]"
                  >
                    <option value="previous_auto">Restore auto-shutoff light &amp; fan</option>
                    <option value="lights_only">Restore auto-shutoff light only</option>
                    <option value="none">Manual restore only</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[#14213D]/75 block">Safe-mode light</span>
                  <select
                    value={draftSafeLight}
                    onChange={(e) => setDraftSafeLight(e.target.value as 'ON' | 'OFF')}
                    className="w-full px-2.5 py-1.5 rounded border border-[#14213D]/25 bg-[#F4EDE0] font-mono text-[#14213D]"
                  >
                    <option value="OFF">OFF</option>
                    <option value="ON">ON</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[#14213D]/75 block">Safe-mode fan</span>
                  <select
                    value={draftSafeFan}
                    onChange={(e) => setDraftSafeFan(e.target.value as 'ON' | 'OFF')}
                    className="w-full px-2.5 py-1.5 rounded border border-[#14213D]/25 bg-[#F4EDE0] font-mono text-[#14213D]"
                  >
                    <option value="OFF">OFF</option>
                    <option value="ON">ON</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[#14213D]/75 block">Safe-mode valve</span>
                  <select
                    value={draftSafeValve}
                    onChange={(e) => setDraftSafeValve(e.target.value as 'OPEN' | 'CLOSED')}
                    className="w-full px-2.5 py-1.5 rounded border border-[#14213D]/25 bg-[#F4EDE0] font-mono text-[#14213D]"
                  >
                    <option value="CLOSED">CLOSED</option>
                    <option value="OPEN">OPEN</option>
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-[#14213D]/68">
                  Manual OFF commands are never overridden when occupancy returns until explicitly released.
                </span>
                <button
                  type="submit"
                  disabled={busy || !isUnlocked}
                  className="px-3.5 py-1.5 rounded bg-[#FF6B5B] text-[#14213D] font-semibold hover:bg-[#FF6B5B]/85 disabled:opacity-50"
                >
                  Save Zone Policy
                </button>
              </div>
            </form>
          )}

          {/* Active deduplicated control alerts */}
          {rc.activeAlerts.length > 0 && (
            <div className="border border-[#14213D]/22 rounded-md overflow-hidden">
              <div className="px-4 py-2.5 bg-[#14213D]/[0.05] border-b border-[#14213D]/14 flex items-center justify-between text-xs">
                <span className="font-semibold text-[#14213D]">
                  Active Control &amp; Conservation Alerts ({rc.activeAlerts.length})
                </span>
                <span className="font-mono text-[10.5px] text-[#14213D]/65">Deduplicated per incident</span>
              </div>
              <div className="divide-y divide-[#14213D]/12 text-xs">
                {rc.activeAlerts.slice(0, 6).map((a) => (
                  <div key={a.id} className="px-4 py-2.5 flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      <p className="font-semibold text-[#14213D]">
                        <span className="font-mono text-[10.5px] text-[#FF6B5B] uppercase mr-1.5">[{a.severity}]</span>
                        {a.title}
                        {a.occurrenceCount > 1 && (
                          <span className="font-mono text-[10.5px] text-[#14213D]/65 ml-1.5">×{a.occurrenceCount}</span>
                        )}
                      </p>
                      <p className="text-[#14213D]/75">{a.message}</p>
                    </div>
                    {isUnlocked && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDismissAlert(a.id)}
                        className="font-mono text-[10.5px] underline text-[#14213D] shrink-0"
                      >
                        Resolve
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Bidirectional command & acknowledgement log */}
          <div className="border border-[#14213D]/22 rounded-md overflow-hidden">
            <div className="px-4 py-2.5 bg-[#14213D]/[0.05] border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#14213D]">
                Recent Actuator Commands &amp; ESP32 Acknowledgements
              </span>
              <span className="font-mono text-[10.5px] text-[#14213D]/65">
                Envelope: command_id · zone_id · device_id · command · timestamp
              </span>
            </div>
            {rc.recentCommands.length === 0 ? (
              <p className="px-4 py-4 text-xs text-[#14213D]/65">
                No actuator commands dispatched yet. Every command is logged here with initiator (MANUAL, AUTOMATIC, EMERGENCY, or SYSTEM) and stays unconfirmed until ESP32 acknowledges the matching command_id.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-[#14213D]/[0.03] border-b border-[#14213D]/14 text-[#14213D]/75">
                      <th className="py-2 px-3 font-medium">Time (UTC)</th>
                      <th className="py-2 px-3 font-medium">Zone / Device</th>
                      <th className="py-2 px-3 font-medium">Command</th>
                      <th className="py-2 px-3 font-medium">Initiated By</th>
                      <th className="py-2 px-3 font-medium">Status</th>
                      <th className="py-2 px-3 font-medium">Confirmed</th>
                      <th className="py-2 px-3 font-medium">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#14213D]/12">
                    {rc.recentCommands.slice(0, 12).map((c) => (
                      <tr key={c.commandId}>
                        <td className="py-2 px-3 font-mono text-[11px] tabular-nums whitespace-nowrap text-[#14213D]/78" title={formatUtcTimestamp(c.createdAt)}>
                          {formatShortUtc(c.createdAt)}
                        </td>
                        <td className="py-2 px-3">
                          <span className="font-medium text-[#14213D]">Z{c.numericZoneId} · {c.zoneName}</span>
                          <span className="block font-mono text-[10px] text-[#14213D]/60">
                            {c.deviceId} · #{c.commandId.slice(0, 8)}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-mono font-semibold text-[#14213D]">
                          {c.actuator.toUpperCase()} → {c.command}
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] text-[#14213D]">{c.initiatedBy}</td>
                        <td
                          className={`py-2 px-3 font-mono text-[11px] whitespace-nowrap ${
                            c.status === 'acknowledged' ? 'text-[#14213D] font-semibold' : 'text-[#FF6B5B] font-semibold'
                          }`}
                        >
                          {cmdStatusLabel(c.status)}
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] text-[#14213D]">
                          {c.confirmedState ?? 'Unchanged'}
                        </td>
                        <td className="py-2 px-3 text-[11px] text-[#14213D]/75 max-w-xs">
                          {c.errorMessage ?? c.reason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <p className="text-[11px] text-[#14213D]/65 leading-relaxed">
            {rc.hardwareStatusNote} {rc.supabaseMigrationNote}
          </p>
        </div>
      )}
    </section>
  );
}
