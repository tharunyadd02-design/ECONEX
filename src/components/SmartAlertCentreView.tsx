import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCheck,
  Download,
  FlaskConical,
  Play,
  Power,
  RefreshCw,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import type {
  ActionCentreMode,
  AlertRole,
  CampusStateSnapshot,
  DeliveryStatus,
  SmartAlertDashboardPayload,
  SmartAlertRecord,
  SmartAlertScenarioResult,
  SmartAlertSettings,
  SmartAlertStatus,
  VirtualDeviceState,
  ZoneId,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import {
  formatNum,
  formatShortUtc,
  formatSourceTag,
  formatUtcTimestamp,
  severityDisplay,
  triggerFileDownload,
} from '../lib/format.ts';
import { SmartActionCentrePanel } from './SmartActionCentrePanel.tsx';
import { SmartAlertSettingsPanel } from './SmartAlertSettingsPanel.tsx';

type AlertSubTab =
  | 'active'
  | 'notifications'
  | 'details'
  | 'zones'
  | 'action_centre'
  | 'history'
  | 'settings'
  | 'scenarios';

interface SmartAlertCentreViewProps {
  snapshot: CampusStateSnapshot;
  onSnapshotUpdate: (next: CampusStateSnapshot, notice?: string) => void;
  onNotice: (msg?: string) => void;
}

const STATUS_META: Record<SmartAlertStatus, { label: string; colorClass: string }> = {
  new: { label: 'New', colorClass: 'text-[#14213D]' },
  acknowledged: { label: 'Acknowledged', colorClass: 'text-[#14213D]' },
  action_reported: { label: 'Action Reported', colorClass: 'text-[#14213D]' },
  verified: { label: 'Verified', colorClass: 'text-[#14213D]' },
  escalated: { label: 'Escalated', colorClass: 'text-[#14213D]' },
  resolved: { label: 'Resolved', colorClass: 'text-[#14213D]/78' },
};

const DELIVERY_LABELS: Record<DeliveryStatus, { label: string; colorClass: string }> = {
  delivered_in_app: { label: 'Delivered (In-App)', colorClass: 'text-[#14213D]' },
  delivered_browser: { label: 'Delivered (Browser)', colorClass: 'text-[#14213D]' },
  queued_offline: { label: 'Queued Offline — Not Yet Delivered', colorClass: 'text-[#14213D]' },
  generated_local: { label: 'Generated Locally', colorClass: 'text-[#14213D]/78' },
  push_not_configured: { label: 'External Push Not Configured', colorClass: 'text-[#14213D]/65' },
  failed: { label: 'Delivery Failed', colorClass: 'text-[#14213D]' },
};

const WORKFLOW_STAGES: Array<{ step: number; label: string }> = [
  { step: 1, label: 'Sensor reading' },
  { step: 2, label: 'Context analysis' },
  { step: 3, label: 'ML detection' },
  { step: 4, label: 'Alert created' },
  { step: 5, label: 'Recipient routed' },
  { step: 6, label: 'Notified / queued' },
  { step: 7, label: 'Acknowledged' },
  { step: 8, label: 'Action reported' },
  { step: 9, label: 'Verified' },
  { step: 10, label: 'Resolved' },
  { step: 11, label: 'Savings logged' },
];

const TEST_SCENARIOS: Array<{ id: string; num: string; title: string; summary: string }> = [
  { id: 'empty_classroom_fan', num: '01', title: 'Empty classroom with fan ON', summary: 'RM-204 occupancy = 0, Ceiling Fans ON → routes to nearby students (redacted) & faculty.' },
  { id: 'empty_classroom_lights', num: '02', title: 'Empty classroom with lights ON', summary: 'RM-204 occupancy = 0, Overhead LED Lighting ON → generates targeted light alert.' },
  { id: 'lab_after_hours', num: '03', title: 'Lab equipment operating after hours', summary: 'LAB-201 unoccupied off-hours load above protected server-rack baseline → lab faculty & maintenance.' },
  { id: 'washroom_water_leak', num: '04', title: 'Possible washroom water leakage', summary: 'WSH-G02 sustained night flow labelled SIMULATED LEAKAGE SCENARIO → maintenance staff.' },
  { id: 'seminar_elec_waste', num: '05', title: 'Seminar hall electricity wastage', summary: 'SEM-205 no event scheduled, zero occupants, AV + HVAC energized → assigned faculty.' },
  { id: 'no_available_recipient', num: '06', title: 'No available recipient', summary: 'Marks eligible faculty unavailable → alert retained locally, escalated with unassigned warning.' },
  { id: 'duplicate_prevention', num: '07', title: 'Duplicate alert prevention', summary: 'Evaluates the same active RM-204 event 3× → creates 1 alert and suppresses 2 duplicates.' },
  { id: 'offline_delivery_queue', num: '08', title: 'Offline notification queue', summary: 'Queues CNT-G01 notifications as queued_offline (not falsely marked delivered) until flushed.' },
  { id: 'acknowledge_and_resolve', num: '09', title: 'Alert acknowledgement & resolution', summary: 'Runs New → Acknowledged → Action Reported → Sensor Verified → Resolved with SIMULATED savings.' },
  { id: 'simulated_off_action', num: '10', title: 'Simulated OFF action', summary: 'Executes virtual OFF in Automation Simulation Mode with physical actuation permanently disabled.' },
];

function getBrowserPermissionState(): string {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return window.Notification.permission;
}

export function SmartAlertCentreView({
  snapshot,
  onSnapshotUpdate,
  onNotice,
}: SmartAlertCentreViewProps) {
  const [tab, setTab] = useState<AlertSubTab>('active');
  const [viewerId, setViewerId] = useState<string>('usr-admin-01');
  const [dashboard, setDashboard] = useState<SmartAlertDashboardPayload | null>(null);
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [workflowNote, setWorkflowNote] = useState('');
  const [markDevicesOffOnReport, setMarkDevicesOffOnReport] = useState(true);
  const [historyStatusFilter, setHistoryStatusFilter] = useState<string>('all');
  const [historyZoneFilter, setHistoryZoneFilter] = useState<string>('all');
  const [historySearch, setHistorySearch] = useState('');
  const [scenarioResults, setScenarioResults] = useState<SmartAlertScenarioResult[]>([]);
  const [browserPermission, setBrowserPermission] = useState<string>(() => getBrowserPermissionState());
  const browserNotifiedRef = useRef<Set<string>>(new Set());

  const loadDashboard = useCallback(async (activeViewer: string) => {
    try {
      setActionError(null);
      const data = await api.getAlertDashboard(activeViewer);
      setDashboard(data);
      setSelectedAlertId((prev) => {
        if (prev && data.historyAlerts.some((a) => a.alertId === prev)) return prev;
        return data.activeAlerts[0]?.alertId ?? data.historyAlerts[0]?.alertId ?? null;
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to load Smart Alert Centre.');
    }
  }, []);

  useEffect(() => {
    void loadDashboard(viewerId);
  }, [viewerId, snapshot.simulationClock, snapshot.totalReadings, loadDashboard]);

  // Emit real local browser notifications ONLY when explicitly enabled and permission is granted
  useEffect(() => {
    if (!dashboard?.settings.browserNotificationsEnabled) return;
    if (getBrowserPermissionState() !== 'granted') return;
    for (const n of dashboard.myNotifications) {
      const key = `${dashboard.viewer.id}:${n.alertId}`;
      if (n.status === 'delivered_in_app' && !n.readAt && !browserNotifiedRef.current.has(key)) {
        browserNotifiedRef.current.add(key);
        try {
          new window.Notification(`ECONEX Alert · ${n.roomLabel}`, {
            body: `${n.message} [${formatSourceTag(n.dataSource)}]`,
          });
          void api.recordBrowserDelivery(dashboard.viewer.id, n.alertId, true);
        } catch {
          void api.recordBrowserDelivery(dashboard.viewer.id, n.alertId, false);
        }
      }
    }
  }, [dashboard]);

  const selectedAlert: SmartAlertRecord | null = useMemo(() => {
    if (!dashboard) return null;
    if (selectedAlertId) {
      const hit = dashboard.historyAlerts.find((a) => a.alertId === selectedAlertId);
      if (hit) return hit;
    }
    return dashboard.activeAlerts[0] ?? dashboard.historyAlerts[0] ?? null;
  }, [dashboard, selectedAlertId]);

  const filteredHistory = useMemo(() => {
    if (!dashboard) return [];
    const q = historySearch.trim().toLowerCase();
    return dashboard.historyAlerts.filter((a) => {
      if (historyStatusFilter !== 'all' && a.status !== historyStatusFilter) return false;
      if (historyZoneFilter !== 'all' && a.zoneId !== historyZoneFilter) return false;
      if (q) {
        const hay = `${a.alertId} ${a.title} ${a.roomLabel} ${a.roomId} ${a.zoneName} ${a.deviceSummary} ${a.message}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [dashboard, historyStatusFilter, historyZoneFilter, historySearch]);

  const withBusy = async (fn: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenAlert = (alertId: string, focusDetailsTab = true) => {
    setSelectedAlertId(alertId);
    setWorkflowNote('');
    if (focusDetailsTab) setTab('details');
  };

  const handleEvaluate = () =>
    withBusy(async () => {
      const res = await api.evaluateAlerts(viewerId);
      setDashboard(res.dashboard);
      const { createdAlertIds, duplicateSuppressedIds, escalatedAlertIds, autoVerifiedAlertIds } = res.outcome;
      onSnapshotUpdate(
        res.snapshot,
        `Detection scan complete: ${createdAlertIds.length} new, ${duplicateSuppressedIds.length} duplicate(s) suppressed, ${escalatedAlertIds.length} escalated, ${autoVerifiedAlertIds.length} auto-verified.`,
      );
      if (createdAlertIds[0]) setSelectedAlertId(createdAlertIds[0]);
    });

  const handleEscalate = (forceImmediate: boolean) =>
    withBusy(async () => {
      const res = await api.escalateAlerts(viewerId, forceImmediate);
      setDashboard(res.dashboard);
      onSnapshotUpdate(
        res.snapshot,
        res.escalatedAlertIds.length > 0
          ? `Escalated ${res.escalatedAlertIds.length} unresolved alert(s) to next-tier roles.`
          : 'No active alerts met escalation criteria.',
      );
    });

  const handleAcknowledge = (alertId: string, customNote?: string) =>
    withBusy(async () => {
      const res = await api.acknowledgeAlert(viewerId, alertId, customNote ?? workflowNote);
      setDashboard(res.dashboard);
      setWorkflowNote('');
      onSnapshotUpdate(res.snapshot, `Alert ${res.alert.alertId} marked Acknowledged.`);
    });

  const handleReportAction = (alertId: string) =>
    withBusy(async () => {
      const res = await api.reportAlertAction(viewerId, alertId, workflowNote, markDevicesOffOnReport);
      setDashboard(res.dashboard);
      setWorkflowNote('');
      onSnapshotUpdate(res.snapshot, `Action reported for ${res.alert.roomLabel}. Ready for sensor or authorized staff verification.`);
    });

  const handleVerify = (alertId: string, mode: 'sensor' | 'manual', autoResolve: boolean) =>
    withBusy(async () => {
      const res = await api.verifyAlert(viewerId, alertId, mode, workflowNote, autoResolve);
      setDashboard(res.dashboard);
      setWorkflowNote('');
      onSnapshotUpdate(res.snapshot, res.message);
    });

  const handleResolve = (alertId: string) =>
    withBusy(async () => {
      const res = await api.resolveAlert(viewerId, alertId, workflowNote);
      setDashboard(res.dashboard);
      setWorkflowNote('');
      onSnapshotUpdate(
        res.snapshot,
        `Alert resolved. Recorded ${res.alert.estimatedSavings.classificationLabel}: ${res.alert.estimatedSavings.amount} ${res.alert.estimatedSavings.unit}.`,
      );
    });

  const handleSimulateToggle = (device: VirtualDeviceState, targetState: 'ON' | 'OFF', linkedAlertId?: string | null) =>
    withBusy(async () => {
      const res = await api.simulateVirtualDevice(viewerId, device.deviceId, targetState, linkedAlertId);
      setDashboard(res.dashboard);
      onSnapshotUpdate(
        res.snapshot,
        `SIMULATED ${targetState}: ${device.deviceName} (${device.roomId}). No physical hardware was actuated.`,
      );
    });

  const handleChangeMode = (mode: ActionCentreMode) =>
    withBusy(async () => {
      const res = await api.setActionCentreMode(viewerId, mode);
      setDashboard(res.dashboard);
      onNotice(`Smart Action Centre set to ${mode.replace('_', ' ').toUpperCase()} MODE.`);
    });

  const handleFlushQueue = (disableOfflineMode: boolean) =>
    withBusy(async () => {
      const res = await api.flushNotificationQueue(viewerId, disableOfflineMode);
      setDashboard(res.dashboard);
      onNotice(
        res.deliveredCount > 0
          ? `Flushed ${res.deliveredCount} queued offline notification(s) to in-app inboxes.`
          : 'No queued offline notifications were flushed.',
      );
    });

  const handleRequestBrowserNotifications = (enable: boolean) =>
    withBusy(async () => {
      if (typeof window === 'undefined' || !('Notification' in window)) {
        setBrowserPermission('unsupported');
        return;
      }
      if (enable && window.Notification.permission === 'default') {
        const result = await window.Notification.requestPermission();
        setBrowserPermission(result);
        if (result !== 'granted') {
          onNotice('Browser notification permission was not granted; continuing with in-app notifications only.');
          return;
        }
      } else {
        setBrowserPermission(window.Notification.permission);
      }
      const res = await api.updateAlertSettings(viewerId, { browserNotificationsEnabled: enable });
      setDashboard(res.dashboard);
      onNotice(enable ? 'Local browser notifications enabled for this device.' : 'Browser notifications disabled.');
    });

  const handleSaveSettings = (patch: Partial<SmartAlertSettings>) =>
    withBusy(async () => {
      const res = await api.updateAlertSettings(viewerId, patch);
      setDashboard(res.dashboard);
      onNotice('Smart Alert configuration saved locally to SQLite.');
    });

  const handleUpdateRule = (ruleId: string, patch: { enabled?: boolean; targetRoles?: AlertRole[] }) =>
    withBusy(async () => {
      const res = await api.updateRoutingRule(viewerId, ruleId, patch);
      setDashboard(res.dashboard);
      onNotice('Routing rule updated.');
    });

  const handleAddRecipient = async (payload: {
    fullName: string;
    role: AlertRole;
    building: string;
    floor: string;
    assignedZones: ZoneId[];
    responsibility: string;
    privateEmail: string;
    privatePhone: string;
  }): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    try {
      const res = await api.addAlertRecipient(viewerId, payload);
      setDashboard(res.dashboard);
      onNotice('Recipient saved locally.');
      return true;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to add recipient.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleRunScenario = (scenarioId: string) =>
    withBusy(async () => {
      const res = await api.runAlertScenario(viewerId, scenarioId);
      setDashboard(res.dashboard);
      if (res.alertId) setSelectedAlertId(res.alertId);
      setScenarioResults((prev) => [res, ...prev.filter((x) => x.scenarioId !== res.scenarioId)]);
      onSnapshotUpdate(res.snapshot, `${res.title}: ${res.summary}`);
    });

  const handleRunAllScenarios = () =>
    withBusy(async () => {
      const collected: SmartAlertScenarioResult[] = [];
      let latestRes: SmartAlertScenarioResult | null = null;
      for (const sc of TEST_SCENARIOS) {
        const res = await api.runAlertScenario(viewerId, sc.id);
        collected.push(res);
        latestRes = res;
      }
      // Restore recipient availability so subsequent browsing stays healthy after scenario 6
      if (latestRes) {
        setDashboard(latestRes.dashboard);
        if (latestRes.alertId) setSelectedAlertId(latestRes.alertId);
        onSnapshotUpdate(
          latestRes.snapshot,
          `Completed all 10 simulated workflow scenarios (${collected.filter((c) => c.passed).length}/10 passed).`,
        );
      }
      setScenarioResults(collected);
    });

  if (!dashboard) {
    return (
      <div className="py-16 text-center text-sm text-[#14213D]/65">
        {actionError ?? 'Loading ECONEX Smart Alert & Action Network...'}
      </div>
    );
  }

  const canManualVerify = dashboard.viewer.role !== 'student';
  const isAdmin = dashboard.viewer.role === 'administrator';
  const controlledDevicesForAlert = (alert: SmartAlertRecord) =>
    dashboard.devices.filter((d) => alert.deviceIds.includes(d.deviceId) && !d.isProtected && d.status === 'ON');

  const subTabs: Array<{ id: AlertSubTab; label: string; count?: number }> = [
    { id: 'active', label: 'Active Alerts', count: dashboard.activeAlerts.length },
    { id: 'notifications', label: 'My Notifications', count: dashboard.unreadCount },
    { id: 'details', label: 'Alert Details' },
    { id: 'zones', label: 'Assigned Zones' },
    { id: 'action_centre', label: 'Smart Action Centre' },
    { id: 'history', label: 'Alert History', count: dashboard.historyAlerts.length },
    { id: 'settings', label: 'Notification Settings' },
    { id: 'scenarios', label: 'Test Scenarios' },
  ];

  const renderAlertDetailCard = (alert: SmartAlertRecord, compact = false) => {
    const sev = severityDisplay(alert.severity);
    const st = STATUS_META[alert.status];
    const switchable = controlledDevicesForAlert(alert);

    return (
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
        <div className="px-5 py-4 border-b border-[#14213D]/14 flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
              <span className={`font-semibold ${sev.colorClass}`}>{sev.glyph} {sev.label.toUpperCase()}</span>
              <span className="text-[#14213D]/55">·</span>
              <span className={`font-semibold ${st.colorClass}`}>{st.label}</span>
              <span className="text-[#14213D]/55">·</span>
              <span className="text-[#14213D]/78">{alert.alertId}</span>
              <span className="text-[#14213D]/55">·</span>
              <span className="text-[#14213D]">{formatSourceTag(alert.dataSource)}</span>
              {alert.duplicateSuppressedCount > 0 && (
                <>
                  <span className="text-[#14213D]/55">·</span>
                  <span className="text-[#14213D]/65">{alert.duplicateSuppressedCount} dup. suppressed</span>
                </>
              )}
            </div>
            <h2 className="text-base font-semibold text-[#14213D]">{alert.title}</h2>
            <p className="text-xs text-[#14213D]/78">
              {alert.zoneName} · <span className="font-mono text-[#14213D]">{alert.roomLabel} ({alert.roomId})</span> · Sensor{' '}
              <span className="font-mono">{alert.sensorId}</span> · Detected{' '}
              <span className="font-mono tabular-nums">{formatUtcTimestamp(alert.timestamp)}</span>
            </p>
          </div>
          {compact && (
            <button
              type="button"
              onClick={() => setTab('details')}
              className="px-2.5 py-1 text-[11px] font-medium text-[#14213D] border border-[#FF6B5B]/30 rounded hover:bg-[#FF6B5B]/20 shrink-0"
            >
              Expand Full View
            </button>
          )}
        </div>

        <div className="p-5 space-y-5 text-xs">
          {/* Generated Notification Message */}
          <div className="bg-[#14213D]/[0.04] border border-[#14213D]/22 rounded p-3.5 space-y-1">
            <p className="font-mono text-[10px] font-semibold text-[#14213D]/65 uppercase">Notification Message</p>
            <p className="text-[13px] font-medium text-[#14213D] leading-relaxed">“{alert.message}”</p>
          </div>

          {alert.noRecipientWarning && (
            <div className="bg-[#FF6B5B]/18 border border-[#FF6B5B]/30 rounded p-3 flex items-start gap-2.5 text-[#14213D]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold">No Available Recipient</p>
                <p>{alert.noRecipientWarning}</p>
              </div>
            </div>
          )}

          {/* 11-Step Workflow Progress */}
          {!compact && (
            <div className="space-y-2">
              <p className="text-[11px] font-semibold text-[#14213D]/78">Smart Alert Workflow ({alert.workflowStep}/11)</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-1.5">
                {WORKFLOW_STAGES.map((ws) => {
                  const done = alert.workflowStep >= ws.step;
                  const current = alert.workflowStep === ws.step;
                  return (
                    <div
                      key={ws.step}
                      className={`px-2 py-1.5 rounded border font-mono text-[10px] ${
                        current
                          ? 'bg-[#FF6B5B]/14 border-[#FF6B5B] text-[#14213D] font-semibold'
                          : done
                            ? 'bg-[#14213D]/[0.04] border-[#14213D]/30 text-[#14213D]'
                            : 'bg-[#F4EDE0] border-[#14213D]/12 text-[#14213D]/55'
                      }`}
                    >
                      {ws.step}. {ws.label}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Core Evidence Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 border border-[#14213D]/14 rounded divide-y sm:divide-y-0 sm:divide-x divide-[#14213D]/14">
            <div className="p-3">
              <p className="text-[11px] text-[#14213D]/65">Observed vs Expected</p>
              <p className="mt-0.5 font-mono tabular-nums font-semibold text-[#14213D]">
                {formatNum(alert.observedValue, alert.unit === 'L' ? 1 : 2)} / {formatNum(alert.expectedValue, alert.unit === 'L' ? 1 : 2)} {alert.unit}
              </p>
            </div>
            <div className="p-3">
              <p className="text-[11px] text-[#14213D]/65">ML Anomaly Score</p>
              <p className="mt-0.5 font-mono tabular-nums font-semibold text-[#14213D]">
                {alert.anomalyScore.toFixed(3)}
              </p>
              <p className="text-[10px] text-[#14213D]/65">{alert.detectionSource.replaceAll('_', ' ')}</p>
            </div>
            <div className="p-3">
              <p className="text-[11px] text-[#14213D]/65">Occupancy / Context</p>
              <p className="mt-0.5 font-mono tabular-nums font-semibold text-[#14213D]">
                {alert.occupancy} · {alert.operatingStatus}
              </p>
              <p className="text-[10px] text-[#14213D]/65">Persisted {alert.persistenceMinutes} min</p>
            </div>
            <div className="p-3">
              <p className="text-[11px] text-[#14213D]/65">Device / Resource</p>
              <p className="mt-0.5 font-medium text-[#14213D]">{alert.deviceSummary}</p>
              <p className="text-[10px] font-mono capitalize text-[#14213D]/65">{alert.resourceType}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1">
              <p className="font-semibold text-[#14213D]">Reason for Detection</p>
              <p className="text-[#14213D]/78 leading-relaxed">{alert.detectionReason}</p>
            </div>
            <div className="space-y-1">
              <p className="font-semibold text-[#14213D]">Recommended Action</p>
              <p className="text-[#14213D]/78 leading-relaxed">{alert.recommendedAction}</p>
            </div>
          </div>

          {/* Assigned Recipients (privacy-redacted) */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-[#14213D]">Assigned Recipients</p>
              <span className="text-[11px] text-[#14213D]/65 inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-[#FF6B5B]" aria-hidden="true" />
                Student personal details masked
              </span>
            </div>
            {alert.assignedRecipients.length === 0 ? (
              <p className="font-mono text-[11px] text-[#14213D]">Unassigned (0 available eligible recipients)</p>
            ) : (
              <div className="border border-[#14213D]/14 rounded divide-y divide-[#14213D]/12">
                {alert.assignedRecipients.map((r, i) => (
                  <div key={`${r.recipientId}_${i}`} className="px-3 py-1.5 flex items-center justify-between gap-2">
                    <span className="text-[#14213D]">{r.label}</span>
                    <span className="font-mono text-[11px] text-[#14213D]/65">{r.roleLabel}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Savings Breakdown */}
          <div className="bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded p-3.5 space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#14213D]">Potential / Avoided Savings</span>
              <span className={`font-mono text-[11px] font-semibold ${alert.estimatedSavings.classification === 'measured' ? 'text-[#14213D]' : alert.estimatedSavings.classification === 'simulated' ? 'text-[#14213D]' : 'text-[#14213D]/78'}`}>
                {alert.estimatedSavings.classificationLabel}
              </span>
            </div>
            <p className="font-mono tabular-nums text-sm font-semibold text-[#14213D]">
              {formatNum(alert.estimatedSavings.amount, alert.estimatedSavings.unit === 'L' ? 1 : 2)} {alert.estimatedSavings.unit}
              <span className="mx-2 text-[#14213D]/55">·</span>
              ${alert.estimatedSavings.costAmount.toFixed(2)}
              {alert.estimatedSavings.co2Kg > 0 && (
                <>
                  <span className="mx-2 text-[#14213D]/55">·</span>
                  {formatNum(alert.estimatedSavings.co2Kg, 2)} kg CO₂e
                </>
              )}
            </p>
            <p className="font-mono text-[11px] text-[#14213D]/78">Formula: {alert.estimatedSavings.formula}</p>
            <p className="text-[11px] text-[#14213D]/65">{alert.estimatedSavings.disclaimer}</p>
          </div>

          {/* Verification & Action Status Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-mono text-[#14213D]/78">
            <div className="p-2.5 border border-[#14213D]/14 rounded">
              <span className="text-[#14213D]/65 block">Acknowledgement</span>
              <span className="text-[#14213D] font-semibold capitalize">{alert.acknowledgementStatus}</span>
              {alert.acknowledgedBy && <span className="block truncate text-[10px]">{alert.acknowledgedBy}</span>}
            </div>
            <div className="p-2.5 border border-[#14213D]/14 rounded">
              <span className="text-[#14213D]/65 block">Action Status</span>
              <span className="text-[#14213D] font-semibold">{alert.actionStatus.replaceAll('_', ' ')}</span>
              {alert.actionReportedBy && <span className="block truncate text-[10px]">{alert.actionReportedBy}</span>}
            </div>
            <div className="p-2.5 border border-[#14213D]/14 rounded">
              <span className="text-[#14213D]/65 block">Verification</span>
              <span className={`font-semibold ${alert.verificationStatus === 'condition_persists' ? 'text-[#14213D]' : 'text-[#14213D]'}`}>
                {alert.verificationStatus.replaceAll('_', ' ')}
              </span>
              {alert.verifiedBy && <span className="block truncate text-[10px]">{alert.verifiedBy}</span>}
            </div>
          </div>

          {/* Interactive Workflow Controls */}
          {alert.status !== 'resolved' && (
            <div className="border-t border-[#14213D]/14 pt-4 space-y-3">
              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-[#14213D]/78">
                  Action / inspection note (logged anonymously when acting as Student)
                  <input
                    type="text"
                    value={workflowNote}
                    onChange={(e) => setWorkflowNote(e.target.value)}
                    placeholder="e.g., Inspected room, confirmed vacant, switched off ceiling fan bank."
                    className="mt-1 w-full px-3 py-1.5 text-xs bg-[#F4EDE0] border border-[#14213D]/30 rounded"
                  />
                </label>
                <label className="inline-flex items-center gap-2 text-[11px] text-[#14213D]/78">
                  <input
                    type="checkbox"
                    checked={markDevicesOffOnReport}
                    onChange={(e) => setMarkDevicesOffOnReport(e.target.checked)}
                    className="accent-[#FF6B5B]"
                  />
                  <span>When clicking Action Completed, also update targeted virtual device(s) to OFF (SIMULATED)</span>
                </label>
              </div>

              <div className="flex flex-wrap gap-2">
                {alert.acknowledgementStatus !== 'acknowledged' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleAcknowledge(alert.alertId)}
                    className="px-3 py-1.5 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50"
                  >
                    Acknowledge
                  </button>
                )}
                {(alert.status === 'new' || alert.status === 'acknowledged' || alert.status === 'escalated') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleReportAction(alert.alertId)}
                    className="px-3 py-1.5 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50"
                  >
                    Action Completed
                  </button>
                )}
                {(alert.status === 'action_reported' || alert.status === 'acknowledged' || alert.status === 'escalated') && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleVerify(alert.alertId, 'sensor', true)}
                      className="px-3 py-1.5 text-xs font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-50"
                    >
                      Verify via Sensor Reading
                    </button>
                    <button
                      type="button"
                      disabled={busy || !canManualVerify}
                      title={canManualVerify ? 'Confirm resolution as authorized campus staff' : 'Requires Faculty, Maintenance, Zone Rep, or Administrator role'}
                      onClick={() => handleVerify(alert.alertId, 'manual', false)}
                      className="px-3 py-1.5 text-xs font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-45"
                    >
                      Manual Staff Verify
                    </button>
                  </>
                )}
                {(alert.status === 'verified' || (canManualVerify && alert.status === 'action_reported')) && (
                  <button
                    type="button"
                    disabled={busy || !canManualVerify}
                    onClick={() => handleResolve(alert.alertId)}
                    className="px-3 py-1.5 text-xs font-medium text-[#F4EDE0] bg-[#14213D] rounded hover:bg-[#14213D]/88 disabled:opacity-50"
                  >
                    Mark Resolved
                  </button>
                )}
                {switchable.map((dev) => (
                  <button
                    key={dev.deviceId}
                    type="button"
                    disabled={busy}
                    onClick={() => handleSimulateToggle(dev, 'OFF', alert.alertId)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#14213D] bg-[#FF6B5B]/16 border border-[#FF6B5B]/40 rounded hover:bg-[#FF6B5B]/28 disabled:opacity-50"
                  >
                    <Power className="w-3.5 h-3.5" aria-hidden="true" />
                    Simulate OFF: {dev.deviceName}
                  </button>
                ))}
              </div>
              {!canManualVerify && (
                <p className="text-[11px] text-[#14213D]/65">
                  Student role can acknowledge and report actions, or trigger automatic sensor verification. Manual staff verification requires Faculty, Maintenance, Zone Representative, or Administrator approval.
                </p>
              )}
            </div>
          )}

          {/* Chronological Audit Timeline */}
          <div className="border-t border-[#14213D]/14 pt-4 space-y-2">
            <p className="font-semibold text-[#14213D]">Workflow Audit History</p>
            <ol className="space-y-2 border-l border-[#14213D]/22 pl-3.5">
              {alert.history.map((h, idx) => (
                <li key={`${h.timestamp}_${idx}`} className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-[#14213D]/65">
                    <span className="font-semibold text-[#14213D]">{h.stage}</span>
                    <span>·</span>
                    <span className="tabular-nums">{formatShortUtc(h.timestamp)}</span>
                    <span>·</span>
                    <span>{h.actorLabel}</span>
                  </div>
                  <p className="text-xs text-[#14213D]/78">{h.summary}</p>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 bg-gradient-to-r from-[#14213D] via-[#14213D] via-68% to-[#FF6B5B] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
        <div>
          <p className="text-xs font-medium text-[#FF6B5B] mb-1">
            ECONEX Smart Alert &amp; Action Network · Sense. Analyse. Predict. Sustain.
          </p>
          <h1 className="text-2xl font-semibold text-[#F4EDE0]">Smart Alert Centre</h1>
          <p className="mt-1 text-sm text-[#F4EDE0]/82">
            Contextual &amp; Isolation Forest alert routing across 5 campus zones ·{' '}
            <span className="font-mono text-xs text-[#FF6B5B]">SIMULATED sensors</span> · Physical hardware control disabled
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="inline-flex items-center gap-2 bg-[#F4EDE0] border border-[#14213D]/30 rounded px-2.5 py-1.5">
            <span className="text-[#14213D]/65 whitespace-nowrap">Active role:</span>
            <select
              aria-label="Active role profile"
              value={viewerId}
              onChange={(e) => setViewerId(e.target.value)}
              className="font-medium text-[#14213D] bg-transparent focus:outline-none"
            >
              {dashboard.profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.roleLabel} — {p.switcherLabel} ({p.scopeHint})
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={handleEvaluate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#F4EDE0]/90 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#FF6B5B]" aria-hidden="true" />
            Scan Now
          </button>
          {isAdmin && (
            <button
              type="button"
              disabled={busy || dashboard.activeAlerts.length === 0}
              onClick={() => handleEscalate(true)}
              className="px-3 py-1.5 font-semibold text-[#F4EDE0] bg-[#14213D] border border-[#F4EDE0]/35 rounded hover:border-[#FF6B5B] disabled:opacity-45 whitespace-nowrap"
            >
              Escalate Active
            </button>
          )}
        </div>
      </div>

      {actionError && (
        <div role="alert" className="px-4 py-2.5 bg-[#FF6B5B]/18 border border-[#FF6B5B]/35 rounded-md flex items-center justify-between gap-3 text-xs text-[#14213D]">
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} className="font-medium underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* Offline Queue Banner when Queueing or Pending */}
      {(dashboard.settings.simulateOfflineDelivery || dashboard.queuedDeliveryCount > 0) && (
        <div className="px-4 py-2.5 bg-[#FF6B5B]/12 border border-[#FF6B5B]/35 rounded-md flex flex-wrap items-center justify-between gap-3 text-xs text-[#14213D]">
          <div className="flex items-center gap-2">
            <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              {dashboard.settings.simulateOfflineDelivery
                ? `Offline delivery mode is active — new notifications are stored as queued_offline (not marked delivered). `
                : ''}
              <strong className="font-mono tabular-nums">{dashboard.queuedDeliveryCount}</strong> queued notification(s) awaiting delivery.
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleFlushQueue(true)}
            className="px-3 py-1 font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap"
          >
            Go Online &amp; Flush Queue
          </button>
        </div>
      )}

      {/* 4-Cell Summary Strip */}
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-[#14213D]/14 text-xs">
        <div className="px-4 py-3.5">
          <p className="text-[#14213D]/65">Active Alerts</p>
          <p className="mt-1 text-xl font-mono font-semibold tabular-nums text-[#14213D]">
            {dashboard.workflowMetrics.activeCount}
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-[#14213D]/65">
            <span className={dashboard.workflowMetrics.escalatedCount > 0 ? 'text-[#14213D]' : ''}>
              {dashboard.workflowMetrics.escalatedCount} escalated
            </span>{' '}
            · {dashboard.workflowMetrics.duplicatesSuppressed} dup. suppressed
          </p>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[#14213D]/65">My Unread Inbox</p>
          <p className="mt-1 text-xl font-mono font-semibold tabular-nums text-[#14213D]">
            {dashboard.unreadCount}
          </p>
          <p className="mt-0.5 text-[11px] text-[#14213D]/65 truncate">
            {dashboard.viewer.displayName} ({dashboard.viewer.roleLabel})
          </p>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[#14213D]/65">Offline Delivery Queue</p>
          <p className={`mt-1 text-xl font-mono font-semibold tabular-nums ${dashboard.queuedDeliveryCount > 0 ? 'text-[#14213D]' : 'text-[#14213D]'}`}>
            {dashboard.queuedDeliveryCount}
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-[#14213D]/65">
            {dashboard.settings.pushServiceConfigured ? 'Push configured' : 'In-app / browser local'}
          </p>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[#14213D]/65">Savings Ledger (Separated)</p>
          <div className="mt-1 space-y-0.5 font-mono tabular-nums text-[11px]">
            <p className="text-[#14213D]">
              SIM: {formatNum(dashboard.savingsSummary.simulated.electricityKwh, 1)} kWh · {formatNum(dashboard.savingsSummary.simulated.waterLitres, 0)} L
            </p>
            <p className="text-[#14213D]/78">
              EST: {formatNum(dashboard.savingsSummary.estimated.electricityKwh, 1)} kWh · {formatNum(dashboard.savingsSummary.estimated.waterLitres, 0)} L
            </p>
            <p className="text-[#14213D]">
              MEAS: {formatNum(dashboard.savingsSummary.measured.electricityKwh, 1)} kWh · {formatNum(dashboard.savingsSummary.measured.waterLitres, 0)} L
            </p>
          </div>
        </div>
      </div>

      {/* Sub-Navigation Bar covering all Smart Alert views */}
      <div className="border-b border-[#14213D]/22 flex flex-wrap gap-1" role="tablist" aria-label="Smart Alert Centre views">
        {subTabs.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={`px-3.5 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                active
                  ? 'border-[#FF6B5B] text-[#14213D] font-semibold'
                  : 'border-transparent text-[#14213D]/78 hover:text-[#14213D]'
              }`}
            >
              <span>{t.label}</span>
              {t.count !== undefined && (
                <span className="font-mono tabular-nums text-[10px] text-[#14213D]/65">{t.count}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: ACTIVE ALERTS (Master-Detail) */}
      {tab === 'active' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          <div className="xl:col-span-5 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-[#14213D]/14 flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#14213D]">Active Campus Alerts</span>
              <span className="font-mono text-[11px] text-[#14213D]/65">{dashboard.activeAlerts.length} open</span>
            </div>
            {dashboard.activeAlerts.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#14213D]/65 space-y-3">
                <p>No active alerts right now. All monitored zones are clear or resolved.</p>
                <button
                  type="button"
                  onClick={() => setTab('scenarios')}
                  className="px-3 py-1.5 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85"
                >
                  Open 10 Test Scenarios
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[#14213D]/12">
                {dashboard.activeAlerts.map((a) => {
                  const sev = severityDisplay(a.severity);
                  const st = STATUS_META[a.status];
                  const isSel = selectedAlert?.alertId === a.alertId;
                  return (
                    <button
                      key={a.alertId}
                      type="button"
                      onClick={() => setSelectedAlertId(a.alertId)}
                      className={`w-full text-left p-4 space-y-1.5 transition-colors ${
                        isSel ? 'bg-[#FF6B5B]/14' : 'bg-[#F4EDE0] hover:bg-[#14213D]/[0.05]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                        <span className={`font-semibold ${sev.colorClass}`}>{sev.glyph} {sev.label}</span>
                        <span className={`font-semibold ${st.colorClass}`}>{st.label}</span>
                      </div>
                      <p className="text-[13px] font-semibold text-[#14213D]">{a.title}</p>
                      <p className="text-xs text-[#14213D]/78 line-clamp-2">{a.message}</p>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 font-mono text-[10px] text-[#14213D]/65">
                        <span>{a.roomId} · {a.deviceSummary}</span>
                        <span className="tabular-nums">{formatShortUtc(a.timestamp)} · {formatSourceTag(a.dataSource)}</span>
                      </div>
                      <div className="text-[11px] text-[#14213D]/78">
                        {a.noRecipientWarning ? (
                          <span className="text-[#14213D] font-medium">Unassigned — no available recipient</span>
                        ) : (
                          <span>
                            Routed to {a.assignedRecipients.length}: {a.assignedRecipients.map((r) => r.label).join(', ')}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="xl:col-span-7">
            {selectedAlert ? (
              renderAlertDetailCard(selectedAlert, true)
            ) : (
              <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-10 text-center text-xs text-[#14213D]/65">
                Select an alert to inspect detection evidence, workflow history, and actions.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: MY NOTIFICATIONS */}
      {tab === 'notifications' && (
        <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#FF6B5B]" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-[#14213D]">
                  My Notifications — {dashboard.viewer.displayName}
                </h2>
                <p className="text-xs text-[#14213D]/65">
                  Role: {dashboard.viewer.roleLabel} · {dashboard.viewer.building} ({dashboard.viewer.floor}) · Switch “Active role” above to preview Student, Faculty, Maintenance, or Zone Rep delivery.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={busy || dashboard.unreadCount === 0}
              onClick={() =>
                withBusy(async () => {
                  const res = await api.markAllNotificationsRead(viewerId);
                  setDashboard(res.dashboard);
                  onNotice(`Marked ${res.updated} notification(s) as read.`);
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-45"
            >
              <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
              Mark All Read
            </button>
          </div>
          {dashboard.myNotifications.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#14213D]/65">
              No notifications routed directly to {dashboard.viewer.displayName} ({dashboard.viewer.roleLabel}) yet.
            </div>
          ) : (
            <div className="divide-y divide-[#14213D]/12">
              {dashboard.myNotifications.map((n) => {
                const del = DELIVERY_LABELS[n.status];
                const st = STATUS_META[n.alertStatus];
                const sev = severityDisplay(n.alertSeverity);
                const unread = !n.readAt && (n.status === 'delivered_in_app' || n.status === 'delivered_browser');
                return (
                  <div key={n.id} className={`p-4 flex flex-col md:flex-row md:items-start justify-between gap-4 ${unread ? 'bg-[#FF6B5B]/12' : 'bg-[#F4EDE0]'}`}>
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                        <span className={`font-semibold ${sev.colorClass}`}>{sev.glyph} {sev.label}</span>
                        <span className="text-[#14213D]/55">·</span>
                        <span className={st.colorClass}>{st.label}</span>
                        <span className="text-[#14213D]/55">·</span>
                        <span className={del.colorClass}>{del.label}</span>
                        <span className="text-[#14213D]/55">·</span>
                        <span className="text-[#14213D]">{formatSourceTag(n.dataSource)}</span>
                        {unread && <span className="font-semibold text-[#14213D]">· UNREAD</span>}
                      </div>
                      <p className="text-sm font-semibold text-[#14213D]">{n.alertTitle}</p>
                      <p className="text-xs text-[#14213D]/85 leading-relaxed">{n.message}</p>
                      <p className="text-[11px] font-mono tabular-nums text-[#14213D]/65">
                        Created {formatUtcTimestamp(n.createdAt)}
                        {n.deliveredAt ? ` · Delivered ${formatShortUtc(n.deliveredAt)}` : ' · Not yet delivered'}
                      </p>
                    </div>
                    <div className="flex flex-wrap md:flex-col gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenAlert(n.alertId, true)}
                        className="px-3 py-1.5 text-xs font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
                      >
                        Alert Details
                      </button>
                      {n.alertStatus === 'new' && n.status !== 'queued_offline' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleAcknowledge(n.alertId, 'Acknowledged from My Notifications inbox.')}
                          className="px-3 py-1.5 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 whitespace-nowrap"
                        >
                          Acknowledge
                        </button>
                      )}
                      {unread && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            withBusy(async () => {
                              const res = await api.markNotificationRead(viewerId, n.id);
                              setDashboard(res.dashboard);
                            })
                          }
                          className="inline-flex items-center justify-center gap-1 px-3 py-1 text-[11px] text-[#14213D]/78 hover:text-[#14213D]"
                        >
                          <Check className="w-3 h-3" aria-hidden="true" />
                          Mark read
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

      {/* TAB 3: ALERT DETAILS */}
      {tab === 'details' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <label className="inline-flex items-center gap-2">
              <span className="text-[#14213D]/65 font-medium">Inspecting alert:</span>
              <select
                value={selectedAlert?.alertId ?? ''}
                onChange={(e) => setSelectedAlertId(e.target.value)}
                className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-[#14213D] font-mono text-[11px]"
              >
                {dashboard.historyAlerts.map((a) => (
                  <option key={a.alertId} value={a.alertId}>
                    [{STATUS_META[a.status].label}] {a.roomId} — {a.title} ({formatShortUtc(a.timestamp)})
                  </option>
                ))}
              </select>
            </label>
          </div>
          {selectedAlert ? (
            renderAlertDetailCard(selectedAlert, false)
          ) : (
            <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-10 text-center text-xs text-[#14213D]/65">
              No alerts stored yet. Run a scenario in the Test Scenarios tab or click Scan Now.
            </div>
          )}
        </div>
      )}

      {/* TAB 4: ASSIGNED ZONES */}
      {tab === 'zones' && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {dashboard.assignedZones.map((z) => {
            const r = z.latestReading;
            return (
              <div
                key={z.zoneId}
                className={`bg-[#F4EDE0] border rounded-md p-4 space-y-3 text-xs ${
                  z.viewerAssigned ? 'border-[#FF6B5B]/55' : 'border-[#14213D]/22'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-[11px] text-[#14213D]/65">{z.zoneCode} · {z.roomId} · {z.sensorId}</p>
                    <h2 className="text-sm font-semibold text-[#14213D]">{z.zoneName} — {z.roomLabel}</h2>
                    <p className="text-[11px] text-[#14213D]/65">{z.wing}</p>
                  </div>
                  {z.viewerAssigned && (
                    <span className="font-mono text-[10px] font-semibold text-[#14213D] shrink-0">
                      {z.viewerNearby ? 'NEARBY · ASSIGNED' : 'ASSIGNED'}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-3 border border-[#14213D]/14 rounded divide-x divide-[#14213D]/14 text-center font-mono tabular-nums">
                  <div className="py-2 px-1">
                    <span className="block text-[10px] text-[#14213D]/65">Occ.</span>
                    <span className="font-semibold text-[#14213D]">{r ? r.occupancy : '—'}</span>
                  </div>
                  <div className="py-2 px-1">
                    <span className="block text-[10px] text-[#14213D]/65">kWh</span>
                    <span className="font-semibold text-[#14213D]">{r ? formatNum(r.electricityKwh, 2) : '—'}</span>
                  </div>
                  <div className="py-2 px-1">
                    <span className="block text-[10px] text-[#14213D]/65">Litres</span>
                    <span className="font-semibold text-[#14213D]">{r ? formatNum(r.waterLitres, 1) : '—'}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between font-mono text-[11px] text-[#14213D]/78">
                  <span>Active alerts: <strong className={z.activeAlertCount > 0 ? 'text-[#14213D]' : 'text-[#14213D]'}>{z.activeAlertCount}</strong></span>
                  <span>Devices ON: <strong>{z.activeDevicesOnCount}</strong></span>
                  <span className="text-[#14213D]">{formatSourceTag(r?.dataSource ?? 'simulation')}</span>
                </div>

                <div className="border-t border-[#14213D]/12 pt-2.5 space-y-1">
                  <p className="text-[11px] font-medium text-[#14213D]/78">
                    Responsible Roster ({z.recipients.length})
                  </p>
                  {z.recipients.length === 0 ? (
                    <p className="text-[11px] text-[#14213D]">No assigned recipients</p>
                  ) : (
                    <ul className="space-y-0.5 text-[11px] text-[#14213D]/85">
                      {z.recipients.map((rec, i) => (
                        <li key={`${rec.recipientId}_${i}`} className="flex justify-between gap-2">
                          <span className="truncate">{rec.label}</span>
                          <span className="font-mono text-[10px] text-[#14213D]/65 shrink-0">{rec.roleLabel}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 5: SMART ACTION CENTRE */}
      {tab === 'action_centre' && (
        <SmartActionCentrePanel
          dashboard={dashboard}
          busy={busy}
          onChangeMode={handleChangeMode}
          onSimulateToggle={handleSimulateToggle}
          onOpenAlert={(id) => handleOpenAlert(id, true)}
        />
      )}

      {/* TAB 6: ALERT HISTORY */}
      {tab === 'history' && (
        <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Search room, alert, or device..."
                className="px-2.5 py-1.5 border border-[#14213D]/30 rounded text-xs w-52"
              />
              <select
                aria-label="Filter history by status"
                value={historyStatusFilter}
                onChange={(e) => setHistoryStatusFilter(e.target.value)}
                className="px-2.5 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-xs"
              >
                <option value="all">All Statuses</option>
                {Object.entries(STATUS_META).map(([k, v]) => (
                  <option key={k} value={k}>{v.label}</option>
                ))}
              </select>
              <select
                aria-label="Filter history by zone"
                value={historyZoneFilter}
                onChange={(e) => setHistoryZoneFilter(e.target.value)}
                className="px-2.5 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-xs"
              >
                <option value="all">All Zones</option>
                {dashboard.assignedZones.map((z) => (
                  <option key={z.zoneId} value={z.zoneId}>{z.zoneName} ({z.roomId})</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() =>
                triggerFileDownload(
                  `/api/export/smart-alerts.csv?viewerId=${encodeURIComponent(viewerId)}`,
                  'econex_smart_alerts.csv',
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B]"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Export Alerts CSV
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-[#14213D]/[0.04] border-b border-[#14213D]/14 text-[#14213D]/78">
                  <th className="py-2.5 px-4 font-medium">Detected (UTC)</th>
                  <th className="py-2.5 px-4 font-medium">Zone / Room</th>
                  <th className="py-2.5 px-4 font-medium">Alert &amp; Device</th>
                  <th className="py-2.5 px-4 font-medium">Severity</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Verification</th>
                  <th className="py-2.5 px-4 font-medium text-right">Savings</th>
                  <th className="py-2.5 px-4 font-medium text-right">Dup.</th>
                  <th className="py-2.5 px-4 font-medium">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#14213D]/12">
                {filteredHistory.map((a) => {
                  const sev = severityDisplay(a.severity);
                  const st = STATUS_META[a.status];
                  return (
                    <tr
                      key={a.alertId}
                      onClick={() => handleOpenAlert(a.alertId, true)}
                      className="hover:bg-[#14213D]/[0.05] cursor-pointer"
                    >
                      <td className="py-2.5 px-4 font-mono tabular-nums text-[11px] text-[#14213D]/65 whitespace-nowrap">
                        {formatShortUtc(a.timestamp)}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span className="font-medium text-[#14213D]">{a.roomLabel}</span>
                        <span className="block font-mono text-[10px] text-[#14213D]/65">{a.roomId} · {a.zoneName}</span>
                      </td>
                      <td className="py-2.5 px-4 max-w-xs">
                        <span className="font-medium text-[#14213D] block truncate">{a.title}</span>
                        <span className="text-[11px] text-[#14213D]/65 block truncate">{a.deviceSummary}</span>
                      </td>
                      <td className={`py-2.5 px-4 font-mono text-[11px] font-semibold whitespace-nowrap ${sev.colorClass}`}>
                        {sev.glyph} {sev.label}
                      </td>
                      <td className={`py-2.5 px-4 font-mono text-[11px] font-semibold whitespace-nowrap ${st.colorClass}`}>
                        {st.label}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[10px] text-[#14213D]/78 whitespace-nowrap">
                        {a.verificationStatus.replaceAll('_', ' ')}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[11px] whitespace-nowrap">
                        {formatNum(a.estimatedSavings.amount, a.estimatedSavings.unit === 'L' ? 1 : 2)} {a.estimatedSavings.unit}
                        <span className="block text-[9px] text-[#14213D]/65 uppercase">{a.estimatedSavings.classification}</span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[#14213D]/65">
                        {a.duplicateSuppressedCount}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[10px] text-[#14213D] whitespace-nowrap">
                        {formatSourceTag(a.dataSource)}
                      </td>
                    </tr>
                  );
                })}
                {filteredHistory.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-[#14213D]/65">
                      No alerts match the current filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 7: NOTIFICATION SETTINGS */}
      {tab === 'settings' && (
        <SmartAlertSettingsPanel
          dashboard={dashboard}
          busy={busy}
          browserPermission={browserPermission}
          onRequestBrowserNotifications={handleRequestBrowserNotifications}
          onSaveSettings={handleSaveSettings}
          onFlushQueue={handleFlushQueue}
          onUpdateRule={handleUpdateRule}
          onToggleRecipientAvailable={(recipientId, available) =>
            withBusy(async () => {
              const res = await api.updateAlertRecipient(viewerId, recipientId, { available });
              setDashboard(res.dashboard);
              onNotice(`Recipient availability updated to ${available ? 'Available' : 'Unavailable'}.`);
            })
          }
          onToggleRecipientZone={(recipientId, nextZones) =>
            withBusy(async () => {
              const res = await api.updateAlertRecipient(viewerId, recipientId, { assignedZones: nextZones });
              setDashboard(res.dashboard);
              onNotice('Recipient zone assignments saved.');
            })
          }
          onAddRecipient={handleAddRecipient}
          onRestoreAllRecipients={() =>
            withBusy(async () => {
              const res = await api.restoreAllRecipients(viewerId);
              setDashboard(res.dashboard);
              onNotice('All campus recipients restored to Available.');
            })
          }
        />
      )}

      {/* TAB 8: 10 SIMULATED WORKFLOW TEST SCENARIOS */}
      {tab === 'scenarios' && (
        <div className="space-y-5">
          <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <FlaskConical className="w-4 h-4 text-[#FF6B5B] shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-[#14213D]">End-to-End Simulated Scenario Testbed (SIMULATED)</h2>
                <p className="text-xs text-[#14213D]/65">
                  Each button runs against the real local SQLite database, Isolation Forest scoring, privacy-safe routing rules, and virtual device table.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleRunAllScenarios}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              Run All 10 Scenarios
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {TEST_SCENARIOS.map((sc) => {
              const result = scenarioResults.find((r) => r.scenarioId === sc.id);
              return (
                <div key={sc.id} className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-mono text-[10px] text-[#14213D]/65">SCENARIO {sc.num} · SIMULATED</p>
                      <h3 className="text-sm font-semibold text-[#14213D]">{sc.title}</h3>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRunScenario(sc.id)}
                      className="px-3 py-1 text-xs font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-50 shrink-0"
                    >
                      Run
                    </button>
                  </div>
                  <p className="text-[#14213D]/78">{sc.summary}</p>
                  {result && (
                    <div className={`p-2.5 rounded border text-[11px] space-y-1 ${result.passed ? 'bg-[#FF6B5B]/14 border-[#FF6B5B]/30 text-[#14213D]' : 'bg-[#FF6B5B]/18 border-[#FF6B5B]/30 text-[#14213D]'}`}>
                      <div className="flex items-center justify-between gap-2 font-mono font-semibold">
                        <span>{result.passed ? '● PASS' : '✖ CHECK'} · {result.dataSourceLabel}</span>
                        {result.alertId && (
                          <button
                            type="button"
                            onClick={() => handleOpenAlert(result.alertId!, true)}
                            className="text-[#14213D] underline font-sans font-medium"
                          >
                            Inspect Alert
                          </button>
                        )}
                      </div>
                      <p>{result.summary}</p>
                      {result.details.map((line, i) => (
                        <p key={i} className="text-[10px] text-[#14213D]/78">{line}</p>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
