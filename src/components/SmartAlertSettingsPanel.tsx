import { useEffect, useState } from 'react';
import { Bell, Lock, Plus, RefreshCw, ShieldCheck, WifiOff } from 'lucide-react';
import type { AlertRole, SmartAlertDashboardPayload, SmartAlertSettings, ZoneId } from '../../shared/types.ts';
import { formatShortUtc } from '../lib/format.ts';

interface SmartAlertSettingsPanelProps {
  dashboard: SmartAlertDashboardPayload;
  busy: boolean;
  browserPermission: string;
  onRequestBrowserNotifications: (enable: boolean) => void;
  onSaveSettings: (patch: Partial<SmartAlertSettings>) => void;
  onFlushQueue: (disableOfflineMode: boolean) => void;
  onUpdateRule: (ruleId: string, patch: { enabled?: boolean; targetRoles?: AlertRole[] }) => void;
  onToggleRecipientAvailable: (recipientId: string, available: boolean) => void;
  onToggleRecipientZone: (recipientId: string, nextZones: ZoneId[]) => void;
  onAddRecipient: (payload: {
    fullName: string;
    role: AlertRole;
    building: string;
    floor: string;
    assignedZones: ZoneId[];
    responsibility: string;
    privateEmail: string;
    privatePhone: string;
  }) => Promise<boolean>;
  onRestoreAllRecipients: () => void;
}

const ALL_ROLES: Array<{ id: AlertRole; short: string; label: string }> = [
  { id: 'student', short: 'Student', label: 'Student' },
  { id: 'faculty', short: 'Faculty', label: 'Faculty' },
  { id: 'maintenance', short: 'Maint.', label: 'Maintenance Staff' },
  { id: 'zone_rep', short: 'Zone Rep', label: 'Zone Representative' },
  { id: 'administrator', short: 'Admin', label: 'Administrator' },
];

const ALL_ZONES: Array<{ id: ZoneId; code: string; label: string }> = [
  { id: 'classroom', code: 'RM-204', label: 'Classroom' },
  { id: 'lab', code: 'LAB-201', label: 'Lab' },
  { id: 'washroom', code: 'WSH-G02', label: 'Washroom' },
  { id: 'seminar', code: 'SEM-205', label: 'Seminar' },
  { id: 'canteen', code: 'CNT-G01', label: 'Canteen' },
];

export function SmartAlertSettingsPanel({
  dashboard,
  busy,
  browserPermission,
  onRequestBrowserNotifications,
  onSaveSettings,
  onFlushQueue,
  onUpdateRule,
  onToggleRecipientAvailable,
  onToggleRecipientZone,
  onAddRecipient,
  onRestoreAllRecipients,
}: SmartAlertSettingsPanelProps) {
  const isAdmin = dashboard.viewer.role === 'administrator';
  const s = dashboard.settings;

  const [detectionMin, setDetectionMin] = useState(String(s.detectionDurationMinutes));
  const [cooldownMin, setCooldownMin] = useState(String(s.cooldownMinutes));
  const [escalationMin, setEscalationMin] = useState(String(s.escalationMinutes));
  const [wasteHours, setWasteHours] = useState(String(s.assumedRemainingWasteHours));
  const [elecRate, setElecRate] = useState(String(s.electricityRatePerKwh));
  const [waterRate, setWaterRate] = useState(String(s.waterRatePerKl));
  const [co2Factor, setCo2Factor] = useState(String(s.emissionFactorKgPerKwh));

  // New recipient form (admin-only)
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<AlertRole>('faculty');
  const [newBuilding, setNewBuilding] = useState('West Academic Wing');
  const [newFloor, setNewFloor] = useState('Floor 1');
  const [newZones, setNewZones] = useState<ZoneId[]>(['classroom']);
  const [newResp, setNewResp] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');

  useEffect(() => {
    setDetectionMin(String(s.detectionDurationMinutes));
    setCooldownMin(String(s.cooldownMinutes));
    setEscalationMin(String(s.escalationMinutes));
    setWasteHours(String(s.assumedRemainingWasteHours));
    setElecRate(String(s.electricityRatePerKwh));
    setWaterRate(String(s.waterRatePerKl));
    setCo2Factor(String(s.emissionFactorKgPerKwh));
  }, [s]);

  const handleSubmitTiming = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveSettings({
      detectionDurationMinutes: Number(detectionMin),
      cooldownMinutes: Number(cooldownMin),
      escalationMinutes: Number(escalationMin),
      assumedRemainingWasteHours: Number(wasteHours),
      electricityRatePerKwh: Number(elecRate),
      waterRatePerKl: Number(waterRate),
      emissionFactorKgPerKwh: Number(co2Factor),
    });
  };

  const handleCreateRecipient = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await onAddRecipient({
      fullName: newName,
      role: newRole,
      building: newBuilding,
      floor: newFloor,
      assignedZones: newZones,
      responsibility: newResp || `${ALL_ROLES.find((r) => r.id === newRole)?.label ?? newRole} responder`,
      privateEmail: newEmail,
      privatePhone: newPhone,
    });
    if (ok) {
      setNewName('');
      setNewResp('');
      setNewEmail('');
      setNewPhone('');
      setShowAddForm(false);
    }
  };

  const toggleNewZone = (z: ZoneId) => {
    setNewZones((prev) => (prev.includes(z) ? prev.filter((item) => item !== z) : [...prev, z]));
  };

  return (
    <div className="space-y-6">
      {!isAdmin && (
        <div className="bg-[#14213D]/[0.04] border border-[#14213D]/22 rounded-md px-4 py-3 flex items-center gap-2.5 text-xs text-[#14213D]/78">
          <Lock className="w-4 h-4 text-[#14213D]/65 shrink-0" aria-hidden="true" />
          <span>
            Viewing as <strong className="text-[#14213D]">{dashboard.viewer.roleLabel}</strong>. Global timing, routing rules, and roster edits are restricted to the{' '}
            <strong className="text-[#14213D]">Administrator</strong> role on the server. You can still toggle browser notifications and your own availability.
          </span>
        </div>
      )}

      {/* Delivery Channels & Offline Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#14213D]">In-App Notifications</span>
            <span className="font-mono text-[11px] text-[#14213D]">PRIMARY · ACTIVE</span>
          </div>
          <p className="text-[#14213D]/78 leading-relaxed">
            Persisted in local SQLite (`alert_deliveries`). Works completely offline without Wi-Fi or third-party push servers.
          </p>
        </div>

        <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#14213D] inline-flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5 text-[#14213D]/78" aria-hidden="true" />
              Browser Notifications
            </span>
            <span className="font-mono text-[11px] text-[#14213D]/78 uppercase">{browserPermission}</span>
          </div>
          <p className="text-[#14213D]/78 leading-relaxed">
            Optional local OS banner via the browser Notification API when permission is granted. Recorded only when shown.
          </p>
          <button
            type="button"
            disabled={busy || browserPermission === 'unsupported' || browserPermission === 'denied'}
            onClick={() => onRequestBrowserNotifications(!s.browserNotificationsEnabled)}
            className="px-3 py-1.5 text-xs font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] disabled:opacity-50"
          >
            {browserPermission === 'unsupported'
              ? 'Not Supported in This Browser'
              : browserPermission === 'denied'
                ? 'Blocked by Browser Settings'
                : s.browserNotificationsEnabled && browserPermission === 'granted'
                  ? 'Disable Browser Banners'
                  : 'Enable Browser Notifications'}
          </button>
        </div>

        <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#14213D]">External Push Service</span>
            <span className={`font-mono text-[11px] ${s.pushServiceConfigured ? 'text-[#14213D]' : 'text-[#14213D]/65'}`}>
              {s.pushServiceConfigured ? 'CONFIGURED' : 'NOT CONFIGURED'}
            </span>
          </div>
          <p className="text-[#14213D]/78 leading-relaxed">{s.pushServiceNote}</p>
        </div>
      </div>

      {/* Offline Notification Queue Control */}
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <WifiOff className="w-4 h-4 text-[#14213D]/78" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-[#14213D]">Offline Notification Delivery Queue</h2>
              <p className="text-xs text-[#14213D]/65">
                When delivery connectivity is unavailable, notifications are queued with status <span className="font-mono">queued_offline</span> and never falsely marked delivered.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              disabled={busy || !isAdmin}
              onClick={() => onSaveSettings({ simulateOfflineDelivery: !s.simulateOfflineDelivery })}
              className={`px-3 py-1.5 rounded border font-medium disabled:opacity-50 ${
                s.simulateOfflineDelivery
                  ? 'bg-[#FF6B5B]/16 border-[#FF6B5B]/40 text-[#14213D]'
                  : 'bg-[#F4EDE0] border-[#14213D]/30 text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B]'
              }`}
            >
              {s.simulateOfflineDelivery ? 'Offline Delivery: ON (Queueing)' : 'Simulate Offline Delivery'}
            </button>
            <button
              type="button"
              disabled={busy || dashboard.queuedDeliveryCount === 0}
              onClick={() => onFlushQueue(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-[#14213D] bg-[#FF6B5B] hover:bg-[#FF6B5B]/85 font-semibold disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Go Online &amp; Flush ({dashboard.queuedDeliveryCount})
            </button>
          </div>
        </div>
        {dashboard.allQueuedDeliveries.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-[#14213D]/[0.04] border-b border-[#14213D]/14 text-[#14213D]/78">
                  <th className="py-2 px-4 font-medium">Queued At</th>
                  <th className="py-2 px-4 font-medium">Alert</th>
                  <th className="py-2 px-4 font-medium">Recipient</th>
                  <th className="py-2 px-4 font-medium">Status</th>
                  <th className="py-2 px-4 font-medium">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#14213D]/12">
                {dashboard.allQueuedDeliveries.slice(0, 12).map((q) => (
                  <tr key={q.id}>
                    <td className="py-2 px-4 font-mono tabular-nums text-[11px] text-[#14213D]/65">{formatShortUtc(q.createdAt)}</td>
                    <td className="py-2 px-4 text-[#14213D] font-medium">{q.alertTitle}</td>
                    <td className="py-2 px-4 text-[#14213D]/85">{q.recipientLabel}</td>
                    <td className="py-2 px-4 font-mono text-[11px] text-[#14213D]">queued_offline</td>
                    <td className="py-2 px-4 text-[#14213D]/65">{q.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Detection, Cooldown, Escalation & Savings Formula Settings */}
      <form onSubmit={handleSubmitTiming} className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#14213D]">Detection Timing, Escalation &amp; Savings Assumptions</h2>
            <p className="text-xs text-[#14213D]/65">
              Controls persistence before alerting, cooldown after resolution to prevent alert fatigue, escalation timer, and transparent savings formulas.
            </p>
          </div>
          <button
            type="submit"
            disabled={busy || !isAdmin}
            className="px-4 py-1.5 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50"
          >
            Save Configuration
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
          <label className="space-y-1">
            <span className="text-[#14213D]/78 font-medium">Detection duration (min)</span>
            <input
              type="number"
              min={15}
              max={360}
              disabled={!isAdmin}
              value={detectionMin}
              onChange={(e) => setDetectionMin(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-[#14213D]/30 rounded font-mono tabular-nums disabled:bg-[#14213D]/[0.05]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#14213D]/78 font-medium">Cooldown period (min)</span>
            <input
              type="number"
              min={15}
              max={720}
              disabled={!isAdmin}
              value={cooldownMin}
              onChange={(e) => setCooldownMin(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-[#14213D]/30 rounded font-mono tabular-nums disabled:bg-[#14213D]/[0.05]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#14213D]/78 font-medium">Escalation timer (min)</span>
            <input
              type="number"
              min={15}
              max={720}
              disabled={!isAdmin}
              value={escalationMin}
              onChange={(e) => setEscalationMin(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-[#14213D]/30 rounded font-mono tabular-nums disabled:bg-[#14213D]/[0.05]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#14213D]/78 font-medium">Assumed avoided hours</span>
            <input
              type="number"
              min={0.5}
              max={24}
              step={0.5}
              disabled={!isAdmin}
              value={wasteHours}
              onChange={(e) => setWasteHours(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-[#14213D]/30 rounded font-mono tabular-nums disabled:bg-[#14213D]/[0.05]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#14213D]/78 font-medium">Electricity tariff ($/kWh)</span>
            <input
              type="number"
              min={0.02}
              max={2.5}
              step={0.01}
              disabled={!isAdmin}
              value={elecRate}
              onChange={(e) => setElecRate(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-[#14213D]/30 rounded font-mono tabular-nums disabled:bg-[#14213D]/[0.05]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#14213D]/78 font-medium">Water tariff ($/1,000 L)</span>
            <input
              type="number"
              min={0.2}
              max={20}
              step={0.05}
              disabled={!isAdmin}
              value={waterRate}
              onChange={(e) => setWaterRate(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-[#14213D]/30 rounded font-mono tabular-nums disabled:bg-[#14213D]/[0.05]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[#14213D]/78 font-medium">Grid CO₂e (kg/kWh)</span>
            <input
              type="number"
              min={0.05}
              max={1.5}
              step={0.01}
              disabled={!isAdmin}
              value={co2Factor}
              onChange={(e) => setCo2Factor(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-[#14213D]/30 rounded font-mono tabular-nums disabled:bg-[#14213D]/[0.05]"
            />
          </label>
        </div>
      </form>

      {/* Role-Based Routing Rules */}
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-[#14213D]/14">
          <h2 className="text-sm font-semibold text-[#14213D]">Role-Based Alert Routing Rules</h2>
          <p className="text-xs text-[#14213D]/65">
            Administrators configure which roles receive primary notifications for each campus zone and detection category.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#14213D]/[0.04] border-b border-[#14213D]/14 text-[#14213D]/78">
                <th className="py-2.5 px-4 font-medium">Enabled</th>
                <th className="py-2.5 px-4 font-medium">Zone &amp; Rule</th>
                <th className="py-2.5 px-4 font-medium">Resource</th>
                {ALL_ROLES.map((r) => (
                  <th key={r.id} className="py-2.5 px-2.5 font-medium text-center">{r.short}</th>
                ))}
                <th className="py-2.5 px-4 font-medium">Escalates To</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#14213D]/12">
              {dashboard.routingRules.map((rule) => (
                <tr key={rule.id} className="hover:bg-[#14213D]/[0.05]">
                  <td className="py-2.5 px-4">
                    <input
                      type="checkbox"
                      aria-label={`Enable ${rule.label}`}
                      checked={rule.enabled}
                      disabled={busy || !isAdmin}
                      onChange={(e) => onUpdateRule(rule.id, { enabled: e.target.checked })}
                      className="rounded border-[#14213D]/30 accent-[#FF6B5B]"
                    />
                  </td>
                  <td className="py-2.5 px-4">
                    <span className="font-medium text-[#14213D]">{rule.zoneName}</span>
                    <span className="block text-[11px] text-[#14213D]/65">{rule.label}</span>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[11px] capitalize text-[#14213D]/78">{rule.resourceType}</td>
                  {ALL_ROLES.map((r) => {
                    const checked = rule.targetRoles.includes(r.id);
                    return (
                      <td key={r.id} className="py-2.5 px-2.5 text-center">
                        <input
                          type="checkbox"
                          aria-label={`Route ${rule.label} to ${r.label}`}
                          checked={checked}
                          disabled={busy || !isAdmin}
                          onChange={() => {
                            const next = checked
                              ? rule.targetRoles.filter((x) => x !== r.id)
                              : [...rule.targetRoles, r.id];
                            onUpdateRule(rule.id, { targetRoles: next });
                          }}
                          className="rounded border-[#14213D]/30 accent-[#FF6B5B]"
                        />
                      </td>
                    );
                  })}
                  <td className="py-2.5 px-4 text-[11px] text-[#14213D]/65">
                    {rule.escalationRoles.map((er) => ALL_ROLES.find((r) => r.id === er)?.short ?? er).join(', ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recipients & Student Privacy Boundary */}
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#14213D]">Recipients, Assignments &amp; Availability</h2>
            <p className="text-xs text-[#14213D]/65 inline-flex items-center gap-1.5 mt-0.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#FF6B5B] shrink-0" aria-hidden="true" />
              <span>{dashboard.privacyNotice}</span>
            </p>
          </div>
          {isAdmin && (
            <div className="flex flex-wrap gap-2 text-xs">
              <button
                type="button"
                disabled={busy}
                onClick={onRestoreAllRecipients}
                className="px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B]"
              >
                Restore All Available
              </button>
              <button
                type="button"
                onClick={() => setShowAddForm((v) => !v)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded font-semibold text-[#14213D] bg-[#FF6B5B] hover:bg-[#FF6B5B]/85"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add Recipient
              </button>
            </div>
          )}
        </div>

        {isAdmin && showAddForm && (
          <form onSubmit={handleCreateRecipient} className="p-4 bg-[#14213D]/[0.04] border-b border-[#14213D]/14 space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input
                type="text"
                required
                placeholder="Full name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded"
              />
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as AlertRole)}
                className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded"
              >
                {ALL_ROLES.map((r) => (
                  <option key={r.id} value={r.id}>{r.label}</option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Building"
                value={newBuilding}
                onChange={(e) => setNewBuilding(e.target.value)}
                className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded"
              />
              <input
                type="text"
                placeholder="Floor"
                value={newFloor}
                onChange={(e) => setNewFloor(e.target.value)}
                className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded"
              />
              <input
                type="text"
                placeholder="Responsibility note"
                value={newResp}
                onChange={(e) => setNewResp(e.target.value)}
                className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded sm:col-span-2"
              />
              <input
                type="email"
                placeholder="Email (masked for students)"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded"
              />
              <input
                type="text"
                placeholder="Phone / Ext (masked for students)"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-[#14213D]/78 font-medium">Assigned zones:</span>
                {ALL_ZONES.map((z) => (
                  <label key={z.id} className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={newZones.includes(z.id)}
                      onChange={() => toggleNewZone(z.id)}
                      className="accent-[#FF6B5B]"
                    />
                    <span>{z.label}</span>
                  </label>
                ))}
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setShowAddForm(false)} className="px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0]">
                  Cancel
                </button>
                <button type="submit" disabled={busy} className="px-3 py-1.5 rounded font-semibold text-[#14213D] bg-[#FF6B5B] hover:bg-[#FF6B5B]/85">
                  Save Member
                </button>
              </div>
            </div>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#14213D]/[0.04] border-b border-[#14213D]/14 text-[#14213D]/78">
                <th className="py-2.5 px-4 font-medium">Member</th>
                <th className="py-2.5 px-4 font-medium">Role</th>
                <th className="py-2.5 px-4 font-medium">Location</th>
                <th className="py-2.5 px-4 font-medium">Assigned Zones</th>
                <th className="py-2.5 px-4 font-medium">Contact</th>
                <th className="py-2.5 px-4 font-medium">Availability</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#14213D]/12">
              {dashboard.recipients.map((rec) => {
                const canToggleAvail = isAdmin || rec.isSelf;
                return (
                  <tr key={rec.id} className="hover:bg-[#14213D]/[0.05]">
                    <td className="py-2.5 px-4">
                      <span className="font-medium text-[#14213D]">
                        {rec.displayName}{rec.isSelf ? ' (You)' : ''}
                      </span>
                      <span className="block text-[11px] text-[#14213D]/65">{rec.responsibility}</span>
                    </td>
                    <td className="py-2.5 px-4 text-[#14213D]/85 whitespace-nowrap">{rec.roleLabel}</td>
                    <td className="py-2.5 px-4 text-[#14213D]/78">
                      {rec.building} · {rec.floor}
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="flex flex-wrap gap-2">
                        {ALL_ZONES.map((z) => {
                          const assigned = rec.assignedZones.includes(z.id);
                          return (
                            <label key={z.id} className={`inline-flex items-center gap-1 text-[11px] ${assigned ? 'text-[#14213D]' : 'text-[#14213D]/55'}`}>
                              <input
                                type="checkbox"
                                checked={assigned}
                                disabled={busy || !isAdmin}
                                onChange={() => {
                                  const next = assigned
                                    ? rec.assignedZones.filter((x) => x !== z.id)
                                    : [...rec.assignedZones, z.id];
                                  onToggleRecipientZone(rec.id, next);
                                }}
                                className="accent-[#FF6B5B]"
                              />
                              <span>{z.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-[#14213D]/65">
                      {rec.contactSummary ?? 'Redacted (private)'}
                    </td>
                    <td className="py-2.5 px-4">
                      <button
                        type="button"
                        disabled={busy || !canToggleAvail}
                        onClick={() => onToggleRecipientAvailable(rec.id, !rec.available)}
                        className={`px-2.5 py-1 text-[11px] font-mono rounded border disabled:opacity-50 whitespace-nowrap ${
                          rec.available
                            ? 'bg-[#FF6B5B]/14 border-[#FF6B5B]/30 text-[#14213D]'
                            : 'bg-[#FF6B5B]/18 border-[#FF6B5B]/30 text-[#14213D]'
                        }`}
                      >
                        {rec.available ? '● Available' : '○ Unavailable'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
