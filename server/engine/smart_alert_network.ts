import crypto from 'node:crypto';
import type {
  AcknowledgementStatus,
  ActionCentreMode,
  ActionRecommendationItem,
  ActionStatus,
  AlertAssignedRecipient,
  AlertDeliveryRecord,
  AlertRecipientView,
  AlertRole,
  AlertRoutingRule,
  AnomalyEvent,
  AutomationSimulationEvent,
  DataSource,
  DeliveryChannel,
  DeliveryStatus,
  LeakageInvestigation,
  OperatingStatus,
  ResourceType,
  SavingsBucketTotals,
  SavingsClassification,
  SensorConfig,
  SensorReading,
  SeverityLevel,
  SmartAlertCategory,
  SmartAlertDashboardPayload,
  SmartAlertRecord,
  SmartAlertSavings,
  SmartAlertSettings,
  SmartAlertStatus,
  SmartAlertTimelineEntry,
  SmartAlertZoneAssignment,
  VerificationStatus,
  VirtualDeviceState,
  VirtualDeviceType,
  ZoneId,
} from '../../shared/types.ts';
import { CAMPUS_ZONES, ZONE_MAP } from '../virtual_sensors/base_sensor.ts';
import { round2 } from '../virtual_sensors/prng.ts';
import { ZONE_ORDER } from '../virtual_sensors/sensor_manager.ts';
import type { CampusDatabase } from './database.ts';

export class SmartAlertError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

interface RawRecipientRow {
  id: string;
  fullName: string;
  role: AlertRole;
  building: string;
  floor: string;
  assignedZones: ZoneId[];
  assignedRooms: string[];
  responsibility: string;
  available: boolean;
  nearbyZone: ZoneId | null;
  privateEmail: string;
  privatePhone: string;
  studentCode: string;
}

interface StoredAssignedRecipient {
  recipientId: string;
  role: AlertRole;
}

export const ROLE_LABELS: Record<AlertRole, string> = {
  student: 'Student',
  faculty: 'Faculty',
  maintenance: 'Maintenance Staff',
  zone_rep: 'Zone Representative',
  administrator: 'Administrator',
};

export const VALID_ALERT_ROLES = new Set<string>(['student', 'faculty', 'maintenance', 'zone_rep', 'administrator']);
export const VALID_ACTION_MODES = new Set<string>(['monitoring', 'recommendation', 'automation_simulation']);

export const ZONE_ROOM_MAP: Record<ZoneId, { roomId: string; roomLabel: string; building: string; floor: string }> = {
  classroom: { roomId: 'RM-204', roomLabel: 'Classroom 204', building: 'West Academic Wing', floor: 'Floor 1' },
  lab: { roomId: 'LAB-201', roomLabel: 'Computer Lab B', building: 'West Academic Wing', floor: 'Floor 2' },
  washroom: { roomId: 'WSH-G02', roomLabel: 'Ground Floor Washroom', building: 'Central Utility Core', floor: 'Ground' },
  seminar: { roomId: 'SEM-205', roomLabel: 'Main Seminar Hall', building: 'East Common Wing', floor: 'Floor 2' },
  canteen: { roomId: 'CNT-G01', roomLabel: 'Campus Canteen', building: 'East Common Wing', floor: 'Ground' },
};

const AUTHORIZED_VERIFIER_ROLES = new Set<AlertRole>(['faculty', 'maintenance', 'zone_rep', 'administrator']);

function isPublicHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '::1' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      h.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
    ) {
      return false;
    }
    return h.includes('.');
  } catch {
    return false;
  }
}

function getPushServiceStatus(): { configured: boolean; note: string } {
  const enabled = String(process.env.PUSH_NOTIFICATIONS_ENABLED ?? '').toLowerCase() === 'true';
  const url = String(process.env.PUSH_WEBHOOK_URL ?? '').trim();
  const key = String(process.env.PUSH_API_KEY ?? '').trim();
  if (!enabled) {
    return {
      configured: false,
      note: 'External push gateway disabled (PUSH_NOTIFICATIONS_ENABLED=false). Primary in-app delivery and optional browser notifications run locally.',
    };
  }
  if (!url || !key || !isPublicHttpsUrl(url)) {
    return {
      configured: false,
      note: 'External push gateway not configured cleanly. Provide a valid public HTTPS PUSH_WEBHOOK_URL and server-side PUSH_API_KEY to enable optional push relay.',
    };
  }
  return {
    configured: true,
    note: 'External HTTPS push relay is configured server-side (credentials remain backend-only).',
  };
}

function maskEmail(email: string): string {
  const trimmed = email.trim();
  const at = trimmed.indexOf('@');
  if (at <= 0) return 'redacted';
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  return `${local[0]}***@${domain}`;
}

function maskPhone(phone: string): string {
  const digits = phone.replace(/[^0-9]/g, '');
  if (digits.length < 4) return '***';
  return `***-${digits.slice(-4)}`;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function defaultSettings(): SmartAlertSettings {
  const push = getPushServiceStatus();
  return {
    detectionDurationMinutes: 60,
    cooldownMinutes: 180,
    escalationMinutes: 90,
    actionCentreMode: 'monitoring',
    browserNotificationsEnabled: false,
    simulateOfflineDelivery: false,
    electricityRatePerKwh: 0.14,
    waterRatePerKl: 1.85,
    emissionFactorKgPerKwh: 0.42,
    assumedRemainingWasteHours: 2.5,
    pushServiceConfigured: push.configured,
    pushServiceNote: push.note,
  };
}

const DEFAULT_RECIPIENTS: RawRecipientRow[] = [
  {
    id: 'usr-admin-01',
    fullName: 'Ananya Deshmukh',
    role: 'administrator',
    building: 'All Campus Buildings',
    floor: 'All Floors',
    assignedZones: ['classroom', 'lab', 'washroom', 'seminar', 'canteen'],
    assignedRooms: ['RM-204', 'LAB-201', 'WSH-G02', 'SEM-205', 'CNT-G01'],
    responsibility: 'Campus Sustainability & Alert Routing Administrator',
    available: true,
    nearbyZone: null,
    privateEmail: 'sustainability-admin@econex.local',
    privatePhone: 'ext-1001',
    studentCode: '',
  },
  {
    id: 'usr-fac-cls-01',
    fullName: 'Dr. Meera Nair',
    role: 'faculty',
    building: 'West Academic Wing',
    floor: 'Floor 1',
    assignedZones: ['classroom', 'seminar'],
    assignedRooms: ['RM-204', 'SEM-205'],
    responsibility: 'Academic Block & Seminar Hall Faculty Coordinator',
    available: true,
    nearbyZone: 'classroom',
    privateEmail: 'm.nair@econex.local',
    privatePhone: 'ext-2104',
    studentCode: '',
  },
  {
    id: 'usr-fac-lab-01',
    fullName: 'Prof. Arvind Rao',
    role: 'faculty',
    building: 'West Academic Wing',
    floor: 'Floor 2',
    assignedZones: ['lab'],
    assignedRooms: ['LAB-201'],
    responsibility: 'Computer Laboratory Faculty-in-Charge',
    available: true,
    nearbyZone: 'lab',
    privateEmail: 'a.rao@econex.local',
    privatePhone: 'ext-2201',
    studentCode: '',
  },
  {
    id: 'usr-mnt-01',
    fullName: 'R. Karthik',
    role: 'maintenance',
    building: 'Central Utility Core',
    floor: 'Ground',
    assignedZones: ['washroom', 'canteen', 'lab'],
    assignedRooms: ['WSH-G02', 'CNT-G01', 'LAB-201'],
    responsibility: 'Plumbing & Electrical Facilities Technician',
    available: true,
    nearbyZone: 'washroom',
    privateEmail: 'facilities-plumbing@econex.local',
    privatePhone: 'ext-3012',
    studentCode: '',
  },
  {
    id: 'usr-mnt-02',
    fullName: 'S. Priya Menon',
    role: 'maintenance',
    building: 'East Common Wing',
    floor: 'Ground',
    assignedZones: ['canteen', 'seminar', 'classroom'],
    assignedRooms: ['CNT-G01', 'SEM-205', 'RM-204'],
    responsibility: 'HVAC & Building Operations Engineer',
    available: true,
    nearbyZone: 'canteen',
    privateEmail: 'facilities-hvac@econex.local',
    privatePhone: 'ext-3018',
    studentCode: '',
  },
  {
    id: 'usr-rep-01',
    fullName: 'Devika Sharma',
    role: 'zone_rep',
    building: 'East Common Wing',
    floor: 'Ground',
    assignedZones: ['canteen', 'classroom', 'lab', 'washroom', 'seminar'],
    assignedRooms: ['CNT-G01', 'RM-204'],
    responsibility: 'Canteen Supervisor & Campus Zone Sustainability Representative',
    available: true,
    nearbyZone: 'canteen',
    privateEmail: 'zone-rep@econex.local',
    privatePhone: 'ext-2405',
    studentCode: '',
  },
  {
    id: 'usr-stu-01',
    fullName: 'Aarav Kulkarni',
    role: 'student',
    building: 'West Academic Wing',
    floor: 'Floor 1',
    assignedZones: ['classroom'],
    assignedRooms: ['RM-204'],
    responsibility: 'Opted-in Nearby Classroom Eco Volunteer (Private Identity)',
    available: true,
    nearbyZone: 'classroom',
    privateEmail: 'aarav.kulkarni@student.econex.local',
    privatePhone: '555-0142',
    studentCode: 'STU-2026-1042',
  },
  {
    id: 'usr-stu-02',
    fullName: 'Neha Verma',
    role: 'student',
    building: 'West Academic Wing',
    floor: 'Floor 1',
    assignedZones: ['classroom'],
    assignedRooms: ['RM-204'],
    responsibility: 'Opted-in Nearby Floor 1 Student Volunteer (Private Identity)',
    available: true,
    nearbyZone: 'classroom',
    privateEmail: 'neha.verma@student.econex.local',
    privatePhone: '555-0187',
    studentCode: 'STU-2026-1087',
  },
];

const DEFAULT_ROUTING_RULES: Array<Omit<AlertRoutingRule, 'zoneName' | 'updatedAt'>> = [
  {
    id: 'rule-classroom-device',
    zoneId: 'classroom',
    resourceType: 'electricity',
    alertCategory: 'empty_classroom_device',
    label: 'Classroom empty-room fans, lights, or HVAC left ON',
    targetRoles: ['student', 'faculty'],
    escalationRoles: ['zone_rep', 'maintenance', 'administrator'],
    enabled: true,
  },
  {
    id: 'rule-lab-after-hours',
    zoneId: 'lab',
    resourceType: 'electricity',
    alertCategory: 'lab_after_hours',
    label: 'Computer lab equipment or lights ON after operating hours',
    targetRoles: ['faculty', 'maintenance'],
    escalationRoles: ['zone_rep', 'administrator'],
    enabled: true,
  },
  {
    id: 'rule-washroom-leak',
    zoneId: 'washroom',
    resourceType: 'water',
    alertCategory: 'washroom_water_leak',
    label: 'Washroom unusual continuous water flow / possible leakage',
    targetRoles: ['maintenance'],
    escalationRoles: ['zone_rep', 'administrator'],
    enabled: true,
  },
  {
    id: 'rule-seminar-unscheduled',
    zoneId: 'seminar',
    resourceType: 'electricity',
    alertCategory: 'seminar_unscheduled_load',
    label: 'Seminar hall high electricity with no scheduled event',
    targetRoles: ['faculty'],
    escalationRoles: ['zone_rep', 'maintenance', 'administrator'],
    enabled: true,
  },
  {
    id: 'rule-canteen-off-hours',
    zoneId: 'canteen',
    resourceType: 'both',
    alertCategory: 'canteen_off_hours',
    label: 'Canteen unusual electricity or water use outside operating periods',
    targetRoles: ['zone_rep', 'maintenance'],
    escalationRoles: ['administrator'],
    enabled: true,
  },
  {
    id: 'rule-shared-trunk-leak',
    zoneId: 'washroom',
    resourceType: 'water',
    alertCategory: 'shared_pipeline_leak',
    label: 'Shared trunk MAIN-W2 concurrent water anomaly (Washroom + Canteen)',
    targetRoles: ['maintenance', 'zone_rep'],
    escalationRoles: ['administrator'],
    enabled: true,
  },
];

interface DefaultDeviceSeed {
  deviceId: string;
  zoneId: ZoneId;
  deviceType: VirtualDeviceType;
  deviceName: string;
  resourceType: ResourceType;
  ratedLoadPerHour: number;
  unit: 'kWh' | 'L';
  isProtected: boolean;
  protectionReason: string | null;
}

const DEFAULT_DEVICES: DefaultDeviceSeed[] = [
  {
    deviceId: 'dev-cls-fans',
    zoneId: 'classroom',
    deviceType: 'ceiling_fans',
    deviceName: 'Ceiling Fans (Bank A & B)',
    resourceType: 'electricity',
    ratedLoadPerHour: 1.4,
    unit: 'kWh',
    isProtected: false,
    protectionReason: null,
  },
  {
    deviceId: 'dev-cls-lights',
    zoneId: 'classroom',
    deviceType: 'lighting',
    deviceName: 'Overhead LED Lighting',
    resourceType: 'electricity',
    ratedLoadPerHour: 1.2,
    unit: 'kWh',
    isProtected: false,
    protectionReason: null,
  },
  {
    deviceId: 'dev-cls-hvac',
    zoneId: 'classroom',
    deviceType: 'hvac',
    deviceName: 'Split HVAC Unit',
    resourceType: 'electricity',
    ratedLoadPerHour: 3.4,
    unit: 'kWh',
    isProtected: false,
    protectionReason: null,
  },
  {
    deviceId: 'dev-lab-workstations',
    zoneId: 'lab',
    deviceType: 'workstations',
    deviceName: 'Workstation Benches (48 PCs)',
    resourceType: 'electricity',
    ratedLoadPerHour: 5.8,
    unit: 'kWh',
    isProtected: false,
    protectionReason: null,
  },
  {
    deviceId: 'dev-lab-lights',
    zoneId: 'lab',
    deviceType: 'lighting',
    deviceName: 'Lab Overhead Lighting',
    resourceType: 'electricity',
    ratedLoadPerHour: 1.5,
    unit: 'kWh',
    isProtected: false,
    protectionReason: null,
  },
  {
    deviceId: 'dev-lab-server',
    zoneId: 'lab',
    deviceType: 'server_rack',
    deviceName: 'Local Server Rack & UPS',
    resourceType: 'electricity',
    ratedLoadPerHour: 2.9,
    unit: 'kWh',
    isProtected: true,
    protectionReason: 'Protected critical IT load — excluded from automatic/simulated shutoff.',
  },
  {
    deviceId: 'dev-wsh-valve',
    zoneId: 'washroom',
    deviceType: 'water_valve',
    deviceName: 'Branch Supply Isolation Valve (Simulated)',
    resourceType: 'water',
    ratedLoadPerHour: 65,
    unit: 'L',
    isProtected: false,
    protectionReason: null,
  },
  {
    deviceId: 'dev-sem-av',
    zoneId: 'seminar',
    deviceType: 'stage_av',
    deviceName: 'Stage AV, Projector & Lighting Rig',
    resourceType: 'electricity',
    ratedLoadPerHour: 4.2,
    unit: 'kWh',
    isProtected: false,
    protectionReason: null,
  },
  {
    deviceId: 'dev-sem-hvac',
    zoneId: 'seminar',
    deviceType: 'hvac',
    deviceName: 'Auditorium Chiller Air Handler',
    resourceType: 'electricity',
    ratedLoadPerHour: 6.5,
    unit: 'kWh',
    isProtected: false,
    protectionReason: null,
  },
  {
    deviceId: 'dev-cnt-kitchen',
    zoneId: 'canteen',
    deviceType: 'kitchen_equipment',
    deviceName: 'Kitchen Warmers & Exhaust Hood',
    resourceType: 'electricity',
    ratedLoadPerHour: 4.8,
    unit: 'kWh',
    isProtected: false,
    protectionReason: null,
  },
  {
    deviceId: 'dev-cnt-valve',
    zoneId: 'canteen',
    deviceType: 'water_valve',
    deviceName: 'Kitchen Prep Supply Line (Simulated)',
    resourceType: 'water',
    ratedLoadPerHour: 52,
    unit: 'L',
    isProtected: false,
    protectionReason: null,
  },
  {
    deviceId: 'dev-cnt-fridge',
    zoneId: 'canteen',
    deviceType: 'cold_chain',
    deviceName: 'Cold-Chain Refrigeration Units',
    resourceType: 'electricity',
    ratedLoadPerHour: 3.1,
    unit: 'kWh',
    isProtected: true,
    protectionReason: 'Protected food-safety refrigeration load — cannot be switched OFF.',
  },
];

interface DetectionCandidate {
  zoneId: ZoneId;
  resourceType: ResourceType;
  alertCategory: SmartAlertCategory;
  conditionKey: string;
  deviceIds: string[];
  deviceSummary: string;
  title: string;
  message: string;
  detectionReason: string;
  detectionSource: SmartAlertRecord['detectionSource'];
  anomalyId: string | null;
  anomalyScore: number;
  observedValue: number;
  expectedValue: number;
  hourlyExcess: number;
  unit: 'kWh' | 'L';
  occupancy: number;
  operatingStatus: OperatingStatus;
  eventScheduled: boolean;
  persistenceMinutes: number;
  severity: SeverityLevel;
  recommendedAction: string;
  dataSource: DataSource;
  timestamp: string;
  sensorId: string;
}

export class SmartAlertNetwork {
  private readonly campusDb: CampusDatabase;

  constructor(campusDb: CampusDatabase) {
    this.campusDb = campusDb;
    this.ensureSeeded();
  }

  private get db() {
    return this.campusDb.rawConnection;
  }

  ensureSeeded(): void {
    const recCount = (this.db.prepare('SELECT COUNT(*) as c FROM alert_recipients').get() as { c: number }).c;
    if (recCount === 0) {
      const stmt = this.db.prepare(`
        INSERT INTO alert_recipients (
          id, full_name, role, building, floor, assigned_zones_json, assigned_rooms_json,
          responsibility, available, nearby_zone, private_email, private_phone, student_code
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of DEFAULT_RECIPIENTS) {
        stmt.run(
          r.id,
          r.fullName,
          r.role,
          r.building,
          r.floor,
          JSON.stringify(r.assignedZones),
          JSON.stringify(r.assignedRooms),
          r.responsibility,
          r.available ? 1 : 0,
          r.nearbyZone,
          r.privateEmail,
          r.privatePhone,
          r.studentCode,
        );
      }
    }

    const ruleCount = (this.db.prepare('SELECT COUNT(*) as c FROM alert_routing_rules').get() as { c: number }).c;
    if (ruleCount === 0) {
      const nowIso = new Date().toISOString();
      const stmt = this.db.prepare(`
        INSERT INTO alert_routing_rules (
          id, zone_id, resource_type, alert_category, label,
          target_roles_json, escalation_roles_json, enabled, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const rule of DEFAULT_ROUTING_RULES) {
        stmt.run(
          rule.id,
          rule.zoneId,
          rule.resourceType,
          rule.alertCategory,
          rule.label,
          JSON.stringify(rule.targetRoles),
          JSON.stringify(rule.escalationRoles),
          rule.enabled ? 1 : 0,
          nowIso,
        );
      }
    }

    const devCount = (this.db.prepare('SELECT COUNT(*) as c FROM virtual_device_states').get() as { c: number }).c;
    if (devCount === 0) {
      this.resetVirtualDevices('2026-04-15T06:00:00.000Z');
    }

    if (!this.campusDb.getState('smart_alert_settings')) {
      this.campusDb.setState('smart_alert_settings', JSON.stringify(defaultSettings()));
    }
    if (!this.campusDb.getState('smart_alert_cooldown_suppressed')) {
      this.campusDb.setState('smart_alert_cooldown_suppressed', '0');
    }
  }

  resetVirtualDevices(clockIso: string): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO virtual_device_states (
        device_id, zone_id, room_id, room_label, sensor_id, device_type, device_name,
        resource_type, status, rated_load_per_hour, unit, is_protected, protection_reason,
        last_changed_at, last_changed_by, change_source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const d of DEFAULT_DEVICES) {
      const room = ZONE_ROOM_MAP[d.zoneId];
      const zone = ZONE_MAP[d.zoneId];
      stmt.run(
        d.deviceId,
        d.zoneId,
        room.roomId,
        room.roomLabel,
        zone.sensorId,
        d.deviceType,
        d.deviceName,
        d.resourceType,
        d.isProtected ? 'ON' : 'OFF',
        d.ratedLoadPerHour,
        d.unit,
        d.isProtected ? 1 : 0,
        d.protectionReason,
        clockIso,
        'System schedule',
        'sensor_schedule',
      );
    }
  }

  syncDevicesWithSensors(
    latestByZone: Record<ZoneId, SensorReading | null>,
    configs: SensorConfig[],
    activeLeakages: LeakageInvestigation[],
    clockIso: string,
    preserveInjected = true,
  ): void {
    const configByZone = new Map<ZoneId, SensorConfig>(configs.map((c) => [c.zoneId, c]));
    const existing = this.getDevices();
    const leakZones = new Set<ZoneId>();
    for (const l of activeLeakages) {
      if (l.status !== 'resolved') {
        for (const z of l.affectedZones) leakZones.add(z);
      }
    }

    const updateStmt = this.db.prepare(`
      UPDATE virtual_device_states
      SET status = ?, last_changed_at = ?, last_changed_by = ?, change_source = ?
      WHERE device_id = ?
    `);

    for (const dev of existing) {
      if (dev.isProtected) {
        if (dev.status !== 'ON') {
          updateStmt.run('ON', clockIso, 'Protected service lock', 'sensor_schedule', dev.deviceId);
        }
        continue;
      }
      if (preserveInjected && dev.changeSource === 'scenario_injection') {
        continue;
      }
      if (preserveInjected && dev.changeSource === 'simulated_automation' && dev.status === 'OFF') {
        const cfg = configByZone.get(dev.zoneId);
        if (!cfg || cfg.activeFault === 'none') continue;
      }

      const reading = latestByZone[dev.zoneId];
      const cfg = configByZone.get(dev.zoneId);
      const fault = cfg?.activeFault ?? 'none';
      const occ = reading?.occupancy ?? 0;
      const op = reading?.operatingStatus ?? 'closed';

      let nextState: 'ON' | 'OFF' = 'OFF';
      let reason = 'System schedule';

      if (dev.zoneId === 'classroom') {
        if (fault === 'empty_room_hvac' || fault === 'equipment_surge') {
          nextState = 'ON';
          reason = 'Simulated sensor fault';
        } else if (occ > 0 && op === 'operating') {
          nextState = 'ON';
        }
      } else if (dev.zoneId === 'lab') {
        if (fault === 'overnight_workstations' || fault === 'compute_spike' || (occ === 0 && (reading?.electricityKwh ?? 0) > 6.5)) {
          nextState = 'ON';
          reason = fault !== 'none' ? 'Simulated sensor fault' : 'Elevated off-hours load';
        } else if (occ > 0 && op === 'operating') {
          nextState = 'ON';
        }
      } else if (dev.zoneId === 'washroom') {
        const leakFault =
          fault === 'night_leak' ||
          fault === 'continuous_leak' ||
          fault === 'slow_drip_leak' ||
          fault === 'pipe_burst_leak' ||
          fault === 'shared_pipeline_leak' ||
          leakZones.has('washroom');
        if (leakFault) {
          nextState = 'ON';
          reason = 'Possible continuous flow';
        }
      } else if (dev.zoneId === 'seminar') {
        if (fault === 'unscheduled_event_load' || fault === 'equipment_surge' || (op !== 'event' && occ === 0 && (reading?.electricityKwh ?? 0) > 4.5)) {
          nextState = 'ON';
          reason = 'Elevated unscheduled load';
        } else if (op === 'event' || occ > 5) {
          nextState = 'ON';
        }
      } else if (dev.zoneId === 'canteen') {
        if (dev.resourceType === 'electricity') {
          if (fault === 'kitchen_equipment_left_on' || fault === 'exhaust_left_on' || fault === 'equipment_surge') {
            nextState = 'ON';
            reason = 'Simulated sensor fault';
          } else if (op === 'operating' && occ > 0) {
            nextState = 'ON';
          }
        } else {
          const leakFault =
            fault === 'continuous_leak' ||
            fault === 'shared_pipeline_leak' ||
            fault === 'pipe_burst_leak' ||
            leakZones.has('canteen');
          if (leakFault) {
            nextState = 'ON';
            reason = 'Possible continuous flow';
          }
        }
      }

      if (nextState !== dev.status) {
        updateStmt.run(nextState, clockIso, reason, 'sensor_schedule', dev.deviceId);
      }
    }
  }

  getSettings(): SmartAlertSettings {
    const base = defaultSettings();
    const stored = safeJsonParse<Partial<SmartAlertSettings>>(this.campusDb.getState('smart_alert_settings'), {});
    const push = getPushServiceStatus();
    return {
      ...base,
      ...stored,
      pushServiceConfigured: push.configured,
      pushServiceNote: push.note,
    };
  }

  updateSettings(patch: Partial<SmartAlertSettings>, viewerId: string, allowModeOnlyForNonAdmin = false): SmartAlertSettings {
    const viewer = this.resolveRawRecipient(viewerId);
    const keys = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
    const isPersonalOrModeOnly =
      keys.every((k) => k === 'browserNotificationsEnabled' || (allowModeOnlyForNonAdmin && k === 'actionCentreMode'));
    if (!isPersonalOrModeOnly && viewer.role !== 'administrator') {
      throw new SmartAlertError('Only an Administrator can modify global detection, cooldown, escalation, or queue settings.', 403);
    }

    const current = this.getSettings();
    const next: SmartAlertSettings = {
      ...current,
      detectionDurationMinutes:
        patch.detectionDurationMinutes !== undefined
          ? Math.round(clamp(Number(patch.detectionDurationMinutes), 15, 360))
          : current.detectionDurationMinutes,
      cooldownMinutes:
        patch.cooldownMinutes !== undefined
          ? Math.round(clamp(Number(patch.cooldownMinutes), 15, 720))
          : current.cooldownMinutes,
      escalationMinutes:
        patch.escalationMinutes !== undefined
          ? Math.round(clamp(Number(patch.escalationMinutes), 15, 720))
          : current.escalationMinutes,
      actionCentreMode:
        patch.actionCentreMode && VALID_ACTION_MODES.has(patch.actionCentreMode)
          ? (patch.actionCentreMode as ActionCentreMode)
          : current.actionCentreMode,
      browserNotificationsEnabled:
        patch.browserNotificationsEnabled !== undefined
          ? Boolean(patch.browserNotificationsEnabled)
          : current.browserNotificationsEnabled,
      simulateOfflineDelivery:
        patch.simulateOfflineDelivery !== undefined
          ? Boolean(patch.simulateOfflineDelivery)
          : current.simulateOfflineDelivery,
      electricityRatePerKwh:
        patch.electricityRatePerKwh !== undefined
          ? round2(clamp(Number(patch.electricityRatePerKwh), 0.02, 2.5))
          : current.electricityRatePerKwh,
      waterRatePerKl:
        patch.waterRatePerKl !== undefined
          ? round2(clamp(Number(patch.waterRatePerKl), 0.2, 20))
          : current.waterRatePerKl,
      emissionFactorKgPerKwh:
        patch.emissionFactorKgPerKwh !== undefined
          ? Math.round(clamp(Number(patch.emissionFactorKgPerKwh), 0.05, 1.5) * 100) / 100
          : current.emissionFactorKgPerKwh,
      assumedRemainingWasteHours:
        patch.assumedRemainingWasteHours !== undefined
          ? Math.round(clamp(Number(patch.assumedRemainingWasteHours), 0.5, 24) * 10) / 10
          : current.assumedRemainingWasteHours,
    };
    const push = getPushServiceStatus();
    next.pushServiceConfigured = push.configured;
    next.pushServiceNote = push.note;
    this.campusDb.setState('smart_alert_settings', JSON.stringify(next));
    return next;
  }

  private getAllRawRecipients(): RawRecipientRow[] {
    const rows = this.db
      .prepare('SELECT * FROM alert_recipients ORDER BY role ASC, id ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      fullName: String(r.full_name),
      role: String(r.role) as AlertRole,
      building: String(r.building),
      floor: String(r.floor),
      assignedZones: safeJsonParse<ZoneId[]>(String(r.assigned_zones_json), []),
      assignedRooms: safeJsonParse<string[]>(String(r.assigned_rooms_json), []),
      responsibility: String(r.responsibility),
      available: Number(r.available) === 1,
      nearbyZone: r.nearby_zone ? (String(r.nearby_zone) as ZoneId) : null,
      privateEmail: String(r.private_email ?? ''),
      privatePhone: String(r.private_phone ?? ''),
      studentCode: String(r.student_code ?? ''),
    }));
  }

  resolveRawRecipient(viewerId?: string | null): RawRecipientRow {
    const all = this.getAllRawRecipients();
    if (viewerId) {
      const found = all.find((r) => r.id === viewerId);
      if (found) return found;
    }
    return all.find((r) => r.role === 'administrator') ?? all[0];
  }

  private anonymizeStudentLabel(recipient: RawRecipientRow, studentIndex: number): string {
    return `Nearby Student #${studentIndex} (${recipient.building} · ${recipient.floor})`;
  }

  private buildStudentIndexMap(all: RawRecipientRow[]): Map<string, number> {
    const map = new Map<string, number>();
    let idx = 1;
    for (const r of all) {
      if (r.role === 'student') {
        map.set(r.id, idx++);
      }
    }
    return map;
  }

  projectRecipientForViewer(
    target: RawRecipientRow,
    viewer: RawRecipientRow,
    studentIdxMap: Map<string, number>,
  ): AlertRecipientView {
    const isSelf = target.id === viewer.id;
    const isStudent = target.role === 'student';
    const studentNum = studentIdxMap.get(target.id) ?? 1;

    if (isStudent && !isSelf) {
      const maskedContact =
        viewer.role === 'administrator'
          ? `${maskEmail(target.privateEmail)} · ${maskPhone(target.privatePhone)}`
          : null;
      return {
        id: target.id,
        displayName: this.anonymizeStudentLabel(target, studentNum),
        role: target.role,
        roleLabel: ROLE_LABELS[target.role],
        building: target.building,
        floor: target.floor,
        assignedZones: target.assignedZones,
        assignedRooms: viewer.role === 'administrator' ? target.assignedRooms : [],
        responsibility: 'Opted-in Nearby Student Volunteer (Identity Protected)',
        available: target.available,
        nearbyZone: target.nearbyZone,
        isSelf: false,
        isPrivateRedacted: true,
        contactSummary: maskedContact,
      };
    }

    return {
      id: target.id,
      displayName: target.fullName,
      role: target.role,
      roleLabel: ROLE_LABELS[target.role],
      building: target.building,
      floor: target.floor,
      assignedZones: target.assignedZones,
      assignedRooms: target.assignedRooms,
      responsibility: target.responsibility,
      available: target.available,
      nearbyZone: target.nearbyZone,
      isSelf,
      isPrivateRedacted: false,
      contactSummary: isStudent
        ? `${maskEmail(target.privateEmail)} · ${maskPhone(target.privatePhone)} (visible only to you)`
        : `${target.privateEmail} · ${target.privatePhone}`,
    };
  }

  private actorPublicLabel(actor: RawRecipientRow, studentIdxMap: Map<string, number>): string {
    if (actor.role === 'student') {
      // Never persist raw student PII inside shared alert history records
      return this.anonymizeStudentLabel(actor, studentIdxMap.get(actor.id) ?? 1);
    }
    return `${actor.fullName} (${ROLE_LABELS[actor.role]})`;
  }

  addRecipient(
    input: {
      fullName: string;
      role: AlertRole;
      building: string;
      floor: string;
      assignedZones: ZoneId[];
      assignedRooms?: string[];
      responsibility: string;
      available?: boolean;
      nearbyZone?: ZoneId | null;
      privateEmail?: string;
      privatePhone?: string;
    },
    viewerId: string,
  ): AlertRecipientView {
    const viewer = this.resolveRawRecipient(viewerId);
    if (viewer.role !== 'administrator') {
      throw new SmartAlertError('Only an Administrator can add alert recipients.', 403);
    }
    const name = String(input.fullName ?? '').trim().slice(0, 80);
    if (name.length < 2) {
      throw new SmartAlertError('Recipient name must be at least 2 characters.', 400);
    }
    if (!VALID_ALERT_ROLES.has(input.role)) {
      throw new SmartAlertError('Invalid recipient role.', 400);
    }
    const validZoneSet = new Set<string>(ZONE_ORDER);
    const assignedZones = Array.isArray(input.assignedZones)
      ? input.assignedZones.filter((z) => validZoneSet.has(z))
      : [];
    const building = String(input.building ?? 'West Academic Wing').trim().slice(0, 80) || 'West Academic Wing';
    const floor = String(input.floor ?? 'Floor 1').trim().slice(0, 40) || 'Floor 1';
    const responsibility = String(input.responsibility ?? ROLE_LABELS[input.role]).trim().slice(0, 140);
    const assignedRooms = Array.isArray(input.assignedRooms)
      ? input.assignedRooms.map((r) => String(r).trim().slice(0, 24)).filter(Boolean)
      : assignedZones.map((z) => ZONE_ROOM_MAP[z].roomId);
    const nearbyZone = input.nearbyZone && validZoneSet.has(input.nearbyZone) ? input.nearbyZone : assignedZones[0] ?? null;
    const id = `usr-${input.role.slice(0, 3)}-${crypto.randomBytes(3).toString('hex')}`;

    this.db
      .prepare(`
        INSERT INTO alert_recipients (
          id, full_name, role, building, floor, assigned_zones_json, assigned_rooms_json,
          responsibility, available, nearby_zone, private_email, private_phone, student_code
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        name,
        input.role,
        building,
        floor,
        JSON.stringify(assignedZones),
        JSON.stringify(assignedRooms),
        responsibility,
        input.available === false ? 0 : 1,
        nearbyZone,
        String(input.privateEmail ?? '').trim().slice(0, 100),
        String(input.privatePhone ?? '').trim().slice(0, 40),
        input.role === 'student' ? `STU-2026-${crypto.randomInt(1100, 9999)}` : '',
      );

    const all = this.getAllRawRecipients();
    const created = all.find((r) => r.id === id)!;
    return this.projectRecipientForViewer(created, viewer, this.buildStudentIndexMap(all));
  }

  updateRecipient(
    recipientId: string,
    patch: {
      available?: boolean;
      assignedZones?: ZoneId[];
      nearbyZone?: ZoneId | null;
      responsibility?: string;
    },
    viewerId: string,
  ): AlertRecipientView {
    const viewer = this.resolveRawRecipient(viewerId);
    const isSelfAvailability =
      viewer.id === recipientId &&
      patch.available !== undefined &&
      patch.assignedZones === undefined &&
      patch.responsibility === undefined;
    if (!isSelfAvailability && viewer.role !== 'administrator') {
      throw new SmartAlertError('Only an Administrator can update recipient zone assignments or availability.', 403);
    }

    const all = this.getAllRawRecipients();
    const target = all.find((r) => r.id === recipientId);
    if (!target) {
      throw new SmartAlertError('Recipient not found.', 404);
    }

    const validZoneSet = new Set<string>(ZONE_ORDER);
    const nextZones =
      patch.assignedZones !== undefined
        ? patch.assignedZones.filter((z) => validZoneSet.has(z))
        : target.assignedZones;
    const nextAvailable = patch.available !== undefined ? Boolean(patch.available) : target.available;
    const nextNearby =
      patch.nearbyZone !== undefined
        ? patch.nearbyZone && validZoneSet.has(patch.nearbyZone)
          ? patch.nearbyZone
          : null
        : target.nearbyZone;
    const nextResp =
      patch.responsibility !== undefined
        ? String(patch.responsibility).trim().slice(0, 140) || target.responsibility
        : target.responsibility;

    this.db
      .prepare(`
        UPDATE alert_recipients
        SET available = ?, assigned_zones_json = ?, assigned_rooms_json = ?, nearby_zone = ?, responsibility = ?
        WHERE id = ?
      `)
      .run(
        nextAvailable ? 1 : 0,
        JSON.stringify(nextZones),
        JSON.stringify(nextZones.map((z) => ZONE_ROOM_MAP[z].roomId)),
        nextNearby,
        nextResp,
        recipientId,
      );

    const refreshed = this.getAllRawRecipients();
    const updated = refreshed.find((r) => r.id === recipientId)!;
    return this.projectRecipientForViewer(updated, viewer, this.buildStudentIndexMap(refreshed));
  }

  getRoutingRules(): AlertRoutingRule[] {
    const rows = this.db
      .prepare('SELECT * FROM alert_routing_rules ORDER BY zone_id ASC, id ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => {
      const zoneId = String(r.zone_id) as ZoneId;
      return {
        id: String(r.id),
        zoneId,
        zoneName: ZONE_MAP[zoneId]?.name ?? zoneId,
        resourceType: String(r.resource_type) as ResourceType | 'both',
        alertCategory: String(r.alert_category) as SmartAlertCategory,
        label: String(r.label),
        targetRoles: safeJsonParse<AlertRole[]>(String(r.target_roles_json), []),
        escalationRoles: safeJsonParse<AlertRole[]>(String(r.escalation_roles_json), []),
        enabled: Number(r.enabled) === 1,
        updatedAt: String(r.updated_at),
      };
    });
  }

  updateRoutingRule(
    ruleId: string,
    patch: { enabled?: boolean; targetRoles?: AlertRole[]; escalationRoles?: AlertRole[] },
    viewerId: string,
  ): AlertRoutingRule {
    const viewer = this.resolveRawRecipient(viewerId);
    if (viewer.role !== 'administrator') {
      throw new SmartAlertError('Only an Administrator can configure alert routing rules.', 403);
    }
    const rules = this.getRoutingRules();
    const existing = rules.find((r) => r.id === ruleId);
    if (!existing) {
      throw new SmartAlertError('Routing rule not found.', 404);
    }
    const filterRoles = (arr: AlertRole[] | undefined, fallback: AlertRole[]): AlertRole[] => {
      if (!Array.isArray(arr)) return fallback;
      return Array.from(new Set(arr.filter((role) => VALID_ALERT_ROLES.has(role)))) as AlertRole[];
    };
    const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;
    const nextTargets = filterRoles(patch.targetRoles, existing.targetRoles);
    const nextEscalation = filterRoles(patch.escalationRoles, existing.escalationRoles);
    const nowIso = new Date().toISOString();

    this.db
      .prepare(`
        UPDATE alert_routing_rules
        SET enabled = ?, target_roles_json = ?, escalation_roles_json = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(nextEnabled ? 1 : 0, JSON.stringify(nextTargets), JSON.stringify(nextEscalation), nowIso, ruleId);

    return { ...existing, enabled: nextEnabled, targetRoles: nextTargets, escalationRoles: nextEscalation, updatedAt: nowIso };
  }

  getDevices(): VirtualDeviceState[] {
    const rows = this.db
      .prepare('SELECT * FROM virtual_device_states ORDER BY zone_id ASC, is_protected ASC, device_id ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => {
      const zoneId = String(r.zone_id) as ZoneId;
      return {
        deviceId: String(r.device_id),
        zoneId,
        zoneName: ZONE_MAP[zoneId]?.name ?? zoneId,
        roomId: String(r.room_id),
        roomLabel: String(r.room_label),
        sensorId: String(r.sensor_id),
        deviceType: String(r.device_type) as VirtualDeviceType,
        deviceName: String(r.device_name),
        resourceType: String(r.resource_type) as ResourceType,
        status: String(r.status) === 'ON' ? 'ON' : 'OFF',
        ratedLoadPerHour: Number(r.rated_load_per_hour),
        unit: String(r.unit) === 'L' ? 'L' : 'kWh',
        isProtected: Number(r.is_protected) === 1,
        protectionReason: r.protection_reason ? String(r.protection_reason) : null,
        lastChangedAt: String(r.last_changed_at),
        lastChangedBy: String(r.last_changed_by),
        changeSource: String(r.change_source) as VirtualDeviceState['changeSource'],
        dataSource: 'simulation',
        physicalControlEnabled: false,
      };
    });
  }

  setVirtualDeviceStateRaw(
    deviceId: string,
    status: 'ON' | 'OFF',
    clockIso: string,
    actorLabel: string,
    changeSource: VirtualDeviceState['changeSource'],
  ): VirtualDeviceState {
    const dev = this.getDevices().find((d) => d.deviceId === deviceId);
    if (!dev) throw new SmartAlertError('Virtual device not found.', 404);
    if (dev.isProtected && status === 'OFF') {
      throw new SmartAlertError(dev.protectionReason ?? 'This protected critical load cannot be turned OFF.', 400);
    }
    this.db
      .prepare(`
        UPDATE virtual_device_states
        SET status = ?, last_changed_at = ?, last_changed_by = ?, change_source = ?
        WHERE device_id = ?
      `)
      .run(status, clockIso, actorLabel, changeSource, deviceId);
    return { ...dev, status, lastChangedAt: clockIso, lastChangedBy: actorLabel, changeSource };
  }

  private computeSavings(
    hourlyReduction: number,
    unit: 'kWh' | 'L',
    dataSource: DataSource,
    isVerifiedOrSimulatedAction: boolean,
    isSimulatedAutomation: boolean,
    settings: SmartAlertSettings,
  ): SmartAlertSavings {
    const safeHourly = round2(Math.max(0.1, hourlyReduction));
    const hours = settings.assumedRemainingWasteHours;
    const amount = round2(safeHourly * hours);
    const costAmount =
      unit === 'kWh'
        ? round2(amount * settings.electricityRatePerKwh)
        : round2((amount / 1000) * settings.waterRatePerKl);
    const co2Kg = unit === 'kWh' ? round2(amount * settings.emissionFactorKgPerKwh) : 0;

    // Never classify simulated readings as measured savings!
    let classification: SavingsClassification = 'estimated';
    let classificationLabel: SmartAlertSavings['classificationLabel'] = 'ESTIMATED SAVINGS';
    let disclaimer =
      'Projected estimate assuming the abnormal load would otherwise continue for the configured window. Not a verified physical meter measurement.';

    if (dataSource === 'measured' && isVerifiedOrSimulatedAction && !isSimulatedAutomation) {
      classification = 'measured';
      classificationLabel = 'MEASURED SAVINGS';
      disclaimer =
        'Calculated from verified MEASURED meter data drop across post-action verification against tariff assumptions.';
    } else if (dataSource === 'simulation' && (isVerifiedOrSimulatedAction || isSimulatedAutomation)) {
      classification = 'simulated';
      classificationLabel = 'SIMULATED SAVINGS';
      disclaimer =
        'Derived from SIMULATED virtual sensor readings or a virtual OFF action. Does NOT represent measured physical energy or water savings.';
    }

    const rateNote =
      unit === 'kWh'
        ? `$${settings.electricityRatePerKwh.toFixed(2)}/kWh, ${settings.emissionFactorKgPerKwh.toFixed(2)} kg CO₂e/kWh`
        : `$${settings.waterRatePerKl.toFixed(2)}/1,000 L`;

    return {
      amount,
      unit,
      costAmount,
      co2Kg,
      classification,
      classificationLabel,
      assumedHours: hours,
      hourlyReduction: safeHourly,
      formula: `${safeHourly} ${unit}/h × ${hours} h = ${amount} ${unit} (${rateNote})`,
      disclaimer,
    };
  }

  private selectRecipientsForRule(
    zoneId: ZoneId,
    roles: AlertRole[],
    excludeIds = new Set<string>(),
  ): RawRecipientRow[] {
    const all = this.getAllRawRecipients();
    const roleSet = new Set<AlertRole>(roles);
    return all.filter(
      (r) =>
        r.available &&
        !excludeIds.has(r.id) &&
        roleSet.has(r.role) &&
        (r.assignedZones.includes(zoneId) || r.nearbyZone === zoneId),
    );
  }

  private computeStreakMinutes(
    zoneReadings: SensorReading[],
    predicate: (r: SensorReading) => boolean,
    samplingIntervalMinutes: number,
  ): number {
    let streak = 0;
    for (let i = zoneReadings.length - 1; i >= 0; i--) {
      if (predicate(zoneReadings[i])) streak += 1;
      else break;
    }
    return streak * Math.max(15, samplingIntervalMinutes);
  }

  private buildCandidates(
    readings: SensorReading[],
    anomalies: AnomalyEvent[],
    leakages: LeakageInvestigation[],
    devices: VirtualDeviceState[],
    settings: SmartAlertSettings,
    samplingIntervalMinutes: number,
    clockIso: string,
    overridePersistenceMinutes?: number,
  ): DetectionCandidate[] {
    const candidates: DetectionCandidate[] = [];
    const byZone = new Map<ZoneId, SensorReading[]>();
    for (const z of ZONE_ORDER) byZone.set(z, []);
    for (const r of readings) {
      if (!r.isDuplicate) byZone.get(r.zoneId)?.push(r);
    }

    const latestAnom = (zoneId: ZoneId, resourceType: ResourceType, latestTs: string): AnomalyEvent | null => {
      const latestMs = new Date(latestTs).getTime();
      return (
        anomalies.find(
          (a) =>
            a.zoneId === zoneId &&
            a.resourceType === resourceType &&
            a.disposition !== 'dismissed_expected' &&
            Math.abs(latestMs - new Date(a.timestamp).getTime()) <= 3 * 3600_000,
        ) ?? null
      );
    };

    const devById = new Map<string, VirtualDeviceState>(devices.map((d) => [d.deviceId, d]));
    const minPersist = settings.detectionDurationMinutes;

    // A. Classroom 204 — occupancy = 0 with fans, lights, or HVAC left ON
    {
      const zRows = byZone.get('classroom') ?? [];
      const latest = zRows[zRows.length - 1];
      if (latest && latest.occupancy === 0) {
        const fan = devById.get('dev-cls-fans');
        const lights = devById.get('dev-cls-lights');
        const hvac = devById.get('dev-cls-hvac');
        const anom = latestAnom('classroom', 'electricity', latest.timestamp);
        const fansOn = fan?.status === 'ON';
        const lightsOn = lights?.status === 'ON';
        const hvacOn = hvac?.status === 'ON';
        const onDevices = [fan, lights, hvac].filter((d): d is VirtualDeviceState => Boolean(d && d.status === 'ON'));
        const injected = onDevices.some((d) => d.changeSource === 'scenario_injection');
        const streak =
          overridePersistenceMinutes ??
          (injected
            ? Math.max(minPersist, samplingIntervalMinutes)
            : this.computeStreakMinutes(
                zRows,
                (r) => r.occupancy === 0 && (r.electricityKwh >= 1.6 || r.scenarioLabel.toLowerCase().includes('empty')),
                samplingIntervalMinutes,
              ));

        if ((onDevices.length > 0 || anom) && streak >= minPersist) {
          let deviceGroup = 'combined';
          let title = 'Empty Classroom Energy Waste – Classroom 204';
          let message =
            'ECONEX ALERT: Classroom 204 appears unoccupied, yet fans, lights, or HVAC remain running. Please check the room and switch unused devices OFF if it is vacant.';
          let recommendedAction = 'Inspect Classroom 204 (RM-204) and switch OFF running fans, overhead lights, and split HVAC if unoccupied.';

          if (fansOn && !lightsOn && !hvacOn) {
            deviceGroup = 'ceiling_fans';
            title = 'Empty Classroom Fan Left ON – Classroom 204';
            message =
              'ECONEX ALERT: Classroom 204 appears unoccupied, but the fan is still running. Please check the room and switch it OFF if it is vacant.';
            recommendedAction = 'Check Classroom 204 (RM-204) and turn OFF Ceiling Fans (Bank A & B) if the room is vacant.';
          } else if (lightsOn && !fansOn && !hvacOn) {
            deviceGroup = 'lighting';
            title = 'Empty Classroom Lights Left ON – Classroom 204';
            message =
              'ECONEX ALERT: Classroom 204 appears unoccupied, but the overhead lights are still switched ON. Please check the room and switch them OFF if it is vacant.';
            recommendedAction = 'Check Classroom 204 (RM-204) and switch OFF Overhead LED Lighting if the room is vacant.';
          } else if (fansOn && lightsOn && !hvacOn) {
            deviceGroup = 'fans_and_lights';
            title = 'Empty Classroom Fans & Lights ON – Classroom 204';
            message =
              'ECONEX ALERT: Classroom 204 appears unoccupied, but the ceiling fans and overhead lights are still ON. Please check the room and switch them OFF if it is vacant.';
            recommendedAction = 'Check Classroom 204 (RM-204) and turn OFF both fans and overhead lights if vacant.';
          }

          const ratedSum = onDevices.reduce((s, d) => s + d.ratedLoadPerHour, 0);
          const expected = anom ? anom.expectedValue : 0.65;
          const observed = Math.max(latest.electricityKwh, round2(expected + (injected ? ratedSum : 0)));
          const hourlyExcess = round2(Math.max(ratedSum, observed - expected, 0.9));
          const severity: SeverityLevel = hvacOn || (anom && anom.severity === 'critical') ? 'high' : 'moderate';

          candidates.push({
            zoneId: 'classroom',
            resourceType: 'electricity',
            alertCategory: 'empty_classroom_device',
            conditionKey: `classroom:RM-204:empty_classroom_device:${deviceGroup}`,
            deviceIds: onDevices.map((d) => d.deviceId),
            deviceSummary: onDevices.length > 0 ? onDevices.map((d) => d.deviceName).join(', ') : 'Classroom Electrical Load',
            title,
            message,
            detectionReason: anom
              ? `Occupancy = 0 for ${streak} min with ${onDevices.map((d) => d.deviceName).join(' + ') || 'electrical load'} ON; Isolation Forest flagged ${anom.wasteFingerprint} (score ${anom.anomalyScore.toFixed(3)}, observed ${observed} vs expected ${expected} kWh).`
              : `Occupancy = 0 persisted for ${streak} min (threshold ${minPersist} min) while ${onDevices.map((d) => d.deviceName).join(' + ')} remained ON during ${latest.operatingStatus} status.`,
            detectionSource: anom ? 'ml_and_context' : 'contextual_device_state',
            anomalyId: anom?.id ?? null,
            anomalyScore: anom?.anomalyScore ?? 0.61,
            observedValue: observed,
            expectedValue: expected,
            hourlyExcess,
            unit: 'kWh',
            occupancy: latest.occupancy,
            operatingStatus: latest.operatingStatus,
            eventScheduled: false,
            persistenceMinutes: streak,
            severity,
            recommendedAction,
            dataSource: latest.dataSource,
            timestamp: clockIso,
            sensorId: latest.sensorId,
          });
        }
      }
    }

    // B. Computer Laboratory B — unoccupied & outside operating hours with equipment/lights ON
    {
      const zRows = byZone.get('lab') ?? [];
      const latest = zRows[zRows.length - 1];
      const isOffHours = latest && (latest.operatingStatus === 'closed' || latest.operatingStatus === 'standby');
      if (latest && latest.occupancy === 0 && isOffHours) {
        const pcs = devById.get('dev-lab-workstations');
        const lights = devById.get('dev-lab-lights');
        const anom = latestAnom('lab', 'electricity', latest.timestamp);
        const onDevices = [pcs, lights].filter((d): d is VirtualDeviceState => Boolean(d && d.status === 'ON'));
        const injected = onDevices.some((d) => d.changeSource === 'scenario_injection');
        const streak =
          overridePersistenceMinutes ??
          (injected
            ? Math.max(minPersist, samplingIntervalMinutes)
            : this.computeStreakMinutes(
                zRows,
                (r) => r.occupancy === 0 && r.operatingStatus !== 'operating' && r.electricityKwh >= 6.0,
                samplingIntervalMinutes,
              ));
        if ((onDevices.length > 0 || anom) && streak >= minPersist) {
          const ratedSum = onDevices.reduce((s, d) => s + d.ratedLoadPerHour, 0);
          const expected = anom ? anom.expectedValue : 3.2; // preserves legitimate server rack baseline
          const observed = Math.max(latest.electricityKwh, round2(expected + (injected ? ratedSum : 0)));
          const hourlyExcess = round2(Math.max(observed - expected, ratedSum, 2.2));
          candidates.push({
            zoneId: 'lab',
            resourceType: 'electricity',
            alertCategory: 'lab_after_hours',
            conditionKey: 'lab:LAB-201:lab_after_hours',
            deviceIds: onDevices.length > 0 ? onDevices.map((d) => d.deviceId) : ['dev-lab-workstations'],
            deviceSummary: onDevices.length > 0 ? onDevices.map((d) => d.deviceName).join(', ') : 'Workstation Benches',
            title: 'After-Hours Lab Equipment Load – Computer Lab B',
            message:
              'ECONEX ENERGY ALERT: Computer laboratory equipment appears to be consuming electricity outside its scheduled operating hours. Please check Computer Lab B and power down idle workstations or lighting while leaving the server rack running.',
            detectionReason: anom
              ? `Zero occupancy during ${latest.operatingStatus} hours for ${streak} min; Isolation Forest score ${anom.anomalyScore.toFixed(3)} (${observed} kWh vs expected server-rack baseline ${expected} kWh, ${anom.wasteFingerprint}).`
              : `Zero occupancy outside operating hours for ${streak} min with ${onDevices.map((d) => d.deviceName).join(' + ')} ON above protected server-rack baseline (~${expected} kWh).`,
            detectionSource: anom ? 'ml_and_context' : 'contextual_device_state',
            anomalyId: anom?.id ?? null,
            anomalyScore: anom?.anomalyScore ?? 0.68,
            observedValue: observed,
            expectedValue: expected,
            hourlyExcess,
            unit: 'kWh',
            occupancy: latest.occupancy,
            operatingStatus: latest.operatingStatus,
            eventScheduled: false,
            persistenceMinutes: streak,
            severity: anom?.severity === 'critical' || hourlyExcess >= 5.5 ? 'critical' : 'high',
            recommendedAction:
              'Notify lab faculty/technician to shut down idle workstation banks and overhead lighting in LAB-201. Keep protected Local Server Rack & UPS energized.',
            dataSource: latest.dataSource,
            timestamp: clockIso,
            sensorId: latest.sensorId,
          });
        }
      }
    }

    // C. Washroom (and shared pipeline MAIN-W2) — unusual continuous water flow / possible leakage
    {
      const zRows = byZone.get('washroom') ?? [];
      const latest = zRows[zRows.length - 1];
      const valve = devById.get('dev-wsh-valve');
      const activeSharedLeak = leakages.find((l) => l.status !== 'resolved' && l.scope === 'shared_pipeline');
      const activeWashLeak = leakages.find(
        (l) => l.status !== 'resolved' && l.scope === 'zone' && l.affectedZones.includes('washroom'),
      );
      const anom = latest ? latestAnom('washroom', 'water', latest.timestamp) : null;
      const leak = activeSharedLeak ?? activeWashLeak;
      const injected = valve?.changeSource === 'scenario_injection' && valve.status === 'ON';
      const streak =
        overridePersistenceMinutes ??
        (leak ? leak.durationHours * 60 : injected ? Math.max(minPersist, 60) : 0);

      if (latest && (leak || anom || injected) && streak >= minPersist) {
        const isShared = Boolean(activeSharedLeak);
        const expected = anom ? anom.expectedValue : leak ? round2(leak.expectedTotalLitres / Math.max(1, leak.durationHours)) : 6;
        const observed = Math.max(
          latest.waterLitres,
          leak ? round2(leak.observedTotalLitres / Math.max(1, leak.durationHours)) : 0,
          injected ? round2(expected + (valve?.ratedLoadPerHour ?? 65)) : 0,
        );
        const hourlyExcess = round2(Math.max(observed - expected, 25));
        const provenanceTag = latest.dataSource === 'simulation' ? 'SIMULATED LEAKAGE SCENARIO' : 'POSSIBLE LEAKAGE';

        candidates.push({
          zoneId: 'washroom',
          resourceType: 'water',
          alertCategory: isShared ? 'shared_pipeline_leak' : 'washroom_water_leak',
          conditionKey: isShared ? 'washroom:WSH-G02:shared_pipeline_leak' : 'washroom:WSH-G02:washroom_water_leak',
          deviceIds: isShared ? ['dev-wsh-valve', 'dev-cnt-valve'] : ['dev-wsh-valve'],
          deviceSummary: isShared ? 'Shared Trunk MAIN-W2 (Washroom + Canteen)' : 'Washroom Water Branch (WSH-G02)',
          title: isShared
            ? `Shared-Pipeline Water Anomaly – MAIN-W2 (${provenanceTag})`
            : `Possible Washroom Water Leakage – WSH-G02 (${provenanceTag})`,
          message: isShared
            ? 'ECONEX WATER ALERT: Unusual simultaneous continuous water consumption detected across Washroom and Canteen on shared trunk MAIN-W2. Maintenance inspection and branch isolation check are recommended.'
            : 'ECONEX WATER ALERT: Unusual continuous water consumption detected in the washroom zone. Maintenance inspection is recommended.',
          detectionReason: leak
            ? `${provenanceTag}: ${leak.durationHours}h persistent excess flow (avg ${observed} L/h vs baseline ${expected} L/h; ${leak.zeroOccupancyHours}h at zero occupancy; confidence ${Math.round(leak.confidenceScore * 100)}%).${anom ? ` Isolation Forest score ${anom.anomalyScore.toFixed(3)}.` : ''} Virtual reading cannot confirm a physical pipe rupture.`
            : `${provenanceTag}: Continuous unusual water flow (${observed} L/h vs contextual baseline ${expected} L/h) persisted for ${streak} min. Physical inspection required to verify.`,
          detectionSource: leak ? 'leakage_engine_and_context' : anom ? 'ml_and_context' : 'contextual_device_state',
          anomalyId: anom?.id ?? null,
          anomalyScore: anom?.anomalyScore ?? leak?.confidenceScore ?? 0.74,
          observedValue: observed,
          expectedValue: expected,
          hourlyExcess,
          unit: 'L',
          occupancy: latest.occupancy,
          operatingStatus: latest.operatingStatus,
          eventScheduled: false,
          persistenceMinutes: streak,
          severity: isShared || hourlyExcess >= 75 || leak?.confidenceLevel === 'high' ? 'critical' : 'high',
          recommendedAction:
            'Dispatch maintenance staff to visually inspect washroom flush valves, tap cartridges, and supply manifold WSH-G02 (perform isolation valve check during low demand).',
          dataSource: latest.dataSource,
          timestamp: clockIso,
          sensorId: latest.sensorId,
        });
      }
    }

    // D. Seminar Hall — no event scheduled, zero occupants, unusually high electricity
    {
      const zRows = byZone.get('seminar') ?? [];
      const latest = zRows[zRows.length - 1];
      if (latest && latest.operatingStatus !== 'event' && latest.occupancy === 0) {
        const av = devById.get('dev-sem-av');
        const hvac = devById.get('dev-sem-hvac');
        const anom = latestAnom('seminar', 'electricity', latest.timestamp);
        const onDevices = [av, hvac].filter((d): d is VirtualDeviceState => Boolean(d && d.status === 'ON'));
        const injected = onDevices.some((d) => d.changeSource === 'scenario_injection');
        const streak =
          overridePersistenceMinutes ??
          (injected
            ? Math.max(minPersist, samplingIntervalMinutes)
            : this.computeStreakMinutes(
                zRows,
                (r) => r.operatingStatus !== 'event' && r.occupancy === 0 && r.electricityKwh >= 4.0,
                samplingIntervalMinutes,
              ));

        if ((onDevices.length > 0 || anom) && streak >= minPersist) {
          const ratedSum = onDevices.reduce((s, d) => s + d.ratedLoadPerHour, 0);
          const expected = anom ? anom.expectedValue : 1.15;
          const observed = Math.max(latest.electricityKwh, round2(expected + (injected ? ratedSum : 0)));
          const hourlyExcess = round2(Math.max(observed - expected, ratedSum, 3.0));
          candidates.push({
            zoneId: 'seminar',
            resourceType: 'electricity',
            alertCategory: 'seminar_unscheduled_load',
            conditionKey: 'seminar:SEM-205:seminar_unscheduled_load',
            deviceIds: onDevices.length > 0 ? onDevices.map((d) => d.deviceId) : ['dev-sem-av', 'dev-sem-hvac'],
            deviceSummary: onDevices.length > 0 ? onDevices.map((d) => d.deviceName).join(', ') : 'Stage AV & Auditorium HVAC',
            title: 'Unscheduled Seminar Hall Electricity Usage – SEM-205',
            message:
              'ECONEX ENERGY ALERT: Main Seminar Hall (SEM-205) has no scheduled event and zero occupants detected, but electricity consumption remains unusually high. Please inspect and switch OFF stage AV or auditorium HVAC.',
            detectionReason: anom
              ? `No event scheduled (status: ${latest.operatingStatus}), occupancy = 0 for ${streak} min; Isolation Forest score ${anom.anomalyScore.toFixed(3)} (${observed} vs expected ${expected} kWh).`
              : `No event scheduled and occupancy = 0 for ${streak} min while ${onDevices.map((d) => d.deviceName).join(' + ')} remained energized.`,
            detectionSource: anom ? 'ml_and_context' : 'contextual_device_state',
            anomalyId: anom?.id ?? null,
            anomalyScore: anom?.anomalyScore ?? 0.71,
            observedValue: observed,
            expectedValue: expected,
            hourlyExcess,
            unit: 'kWh',
            occupancy: latest.occupancy,
            operatingStatus: latest.operatingStatus,
            eventScheduled: false,
            persistenceMinutes: streak,
            severity: hourlyExcess >= 7 ? 'critical' : 'high',
            recommendedAction:
              'Confirm with the events desk that no rehearsal is booked in SEM-205, then power down Stage AV rack and Auditorium Chiller Air Handler.',
            dataSource: latest.dataSource,
            timestamp: clockIso,
            sensorId: latest.sensorId,
          });
        }
      }
    }

    // E. Canteen — unusual electricity or water outside operating periods
    {
      const zRows = byZone.get('canteen') ?? [];
      const latest = zRows[zRows.length - 1];
      const isOffHours = latest && (latest.operatingStatus === 'closed' || latest.operatingStatus === 'standby');
      if (latest && isOffHours) {
        const kitchen = devById.get('dev-cnt-kitchen');
        const valve = devById.get('dev-cnt-valve');
        const eAnom = latestAnom('canteen', 'electricity', latest.timestamp);
        const wAnom = latestAnom('canteen', 'water', latest.timestamp);
        const cLeak = leakages.find(
          (l) => l.status !== 'resolved' && l.scope === 'zone' && l.affectedZones.includes('canteen'),
        );

        const kitchenInjected = kitchen?.changeSource === 'scenario_injection' && kitchen.status === 'ON';
        const valveInjected = valve?.changeSource === 'scenario_injection' && valve.status === 'ON';

        if (kitchen?.status === 'ON' || eAnom) {
          const streak = overridePersistenceMinutes ?? (kitchenInjected ? Math.max(minPersist, 60) : this.computeStreakMinutes(zRows, (r) => r.operatingStatus !== 'operating' && r.electricityKwh >= 5.5, samplingIntervalMinutes));
          if (streak >= minPersist) {
            const expected = eAnom ? eAnom.expectedValue : 3.4;
            const observed = Math.max(latest.electricityKwh, round2(expected + (kitchenInjected ? kitchen.ratedLoadPerHour : 0)));
            const hourlyExcess = round2(Math.max(observed - expected, kitchen?.ratedLoadPerHour ?? 3.5));
            candidates.push({
              zoneId: 'canteen',
              resourceType: 'electricity',
              alertCategory: 'canteen_off_hours',
              conditionKey: 'canteen:CNT-G01:canteen_off_hours:electricity',
              deviceIds: ['dev-cnt-kitchen'],
              deviceSummary: 'Kitchen Warmers & Exhaust Hood',
              title: 'Off-Hours Canteen Electricity Usage – CNT-G01',
              message:
                'ECONEX ENERGY ALERT: Unusual electricity consumption detected in Campus Canteen (CNT-G01) outside normal operating periods. Please inspect kitchen warmers and exhaust fans (keep cold-chain refrigeration ON).',
              detectionReason: eAnom
                ? `Outside operating period (${latest.operatingStatus}) for ${streak} min; Isolation Forest score ${eAnom.anomalyScore.toFixed(3)} (${observed} vs expected cold-chain baseline ${expected} kWh).`
                : `Kitchen equipment remained ON outside operating period (${latest.operatingStatus}) for ${streak} min above cold-chain baseline.`,
              detectionSource: eAnom ? 'ml_and_context' : 'contextual_device_state',
              anomalyId: eAnom?.id ?? null,
              anomalyScore: eAnom?.anomalyScore ?? 0.66,
              observedValue: observed,
              expectedValue: expected,
              hourlyExcess,
              unit: 'kWh',
              occupancy: latest.occupancy,
              operatingStatus: latest.operatingStatus,
              eventScheduled: false,
              persistenceMinutes: streak,
              severity: hourlyExcess >= 5 ? 'high' : 'moderate',
              recommendedAction:
                'Check Campus Canteen (CNT-G01) warmers, ovens, and exhaust hood after service hours. Do not disconnect protected cold-chain refrigeration.',
              dataSource: latest.dataSource,
              timestamp: clockIso,
              sensorId: latest.sensorId,
            });
          }
        }

        if (cLeak || wAnom || valveInjected) {
          const streak = overridePersistenceMinutes ?? (cLeak ? cLeak.durationHours * 60 : valveInjected ? Math.max(minPersist, 60) : samplingIntervalMinutes);
          if (streak >= minPersist) {
            const expected = wAnom ? wAnom.expectedValue : 8;
            const observed = Math.max(latest.waterLitres, valveInjected ? expected + 52 : 0);
            const hourlyExcess = round2(Math.max(observed - expected, 24));
            candidates.push({
              zoneId: 'canteen',
              resourceType: 'water',
              alertCategory: 'canteen_off_hours',
              conditionKey: 'canteen:CNT-G01:canteen_off_hours:water',
              deviceIds: ['dev-cnt-valve'],
              deviceSummary: 'Kitchen Prep Supply Line (CNT-G01)',
              title: 'Off-Hours Canteen Water Flow – CNT-G01',
              message:
                'ECONEX WATER ALERT: Unusual water consumption detected in Campus Canteen (CNT-G01) outside operating periods. Canteen supervisor or maintenance inspection is recommended.',
              detectionReason: cLeak
                ? `${cLeak.label}: ${cLeak.durationHours}h excess off-hours water consumption (${observed} vs expected ${expected} L/h).`
                : `Elevated off-hours water draw (${observed} vs expected ${expected} L/h) persisted for ${streak} min.`,
              detectionSource: cLeak ? 'leakage_engine_and_context' : wAnom ? 'ml_and_context' : 'contextual_device_state',
              anomalyId: wAnom?.id ?? null,
              anomalyScore: wAnom?.anomalyScore ?? cLeak?.confidenceScore ?? 0.69,
              observedValue: observed,
              expectedValue: expected,
              hourlyExcess,
              unit: 'L',
              occupancy: latest.occupancy,
              operatingStatus: latest.operatingStatus,
              eventScheduled: false,
              persistenceMinutes: streak,
              severity: hourlyExcess >= 60 ? 'critical' : 'high',
              recommendedAction:
                'Inspect canteen dishwashing taps, pre-rinse sprayers, and prep-line isolation valve in CNT-G01.',
              dataSource: latest.dataSource,
              timestamp: clockIso,
              sensorId: latest.sensorId,
            });
          }
        }
      }
    }

    return candidates;
  }

  evaluateConditions(params: {
    readings: SensorReading[];
    anomalies: AnomalyEvent[];
    leakages: LeakageInvestigation[];
    configs: SensorConfig[];
    samplingIntervalMinutes: number;
    clockIso: string;
    overridePersistenceMinutes?: number;
    skipDeviceSync?: boolean;
  }): {
    createdAlertIds: string[];
    duplicateSuppressedIds: string[];
    cooldownSuppressedKeys: string[];
    escalatedAlertIds: string[];
    autoVerifiedAlertIds: string[];
  } {
    const settings = this.getSettings();
    const latestByZone = {} as Record<ZoneId, SensorReading | null>;
    for (const z of ZONE_ORDER) {
      const zList = params.readings.filter((r) => r.zoneId === z && !r.isDuplicate);
      latestByZone[z] = zList[zList.length - 1] ?? null;
    }

    if (!params.skipDeviceSync) {
      this.syncDevicesWithSensors(latestByZone, params.configs, params.leakages, params.clockIso, true);
    }

    const devices = this.getDevices();
    const autoVerifiedAlertIds = this.autoVerifyReportedAlerts(latestByZone, devices, params.clockIso, settings);
    const candidates = this.buildCandidates(
      params.readings,
      params.anomalies,
      params.leakages,
      devices,
      settings,
      params.samplingIntervalMinutes,
      params.clockIso,
      params.overridePersistenceMinutes,
    );

    const rules = this.getRoutingRules();
    const ruleByCat = new Map<SmartAlertCategory, AlertRoutingRule>(rules.map((r) => [r.alertCategory, r]));
    const allRaw = this.getAllRawRecipients();
    const studentIdxMap = this.buildStudentIndexMap(allRaw);

    const createdAlertIds: string[] = [];
    const duplicateSuppressedIds: string[] = [];
    const cooldownSuppressedKeys: string[] = [];
    const clockMs = new Date(params.clockIso).getTime();

    for (const c of candidates) {
      const rule = ruleByCat.get(c.alertCategory);
      if (rule && !rule.enabled) continue;

      // 1. Prevent duplicate active alerts for the same ongoing condition
      const existingActive = this.db
        .prepare(`SELECT alert_id, duplicate_suppressed_count, history_json FROM smart_alerts WHERE condition_key = ? AND status != 'resolved' LIMIT 1`)
        .get(c.conditionKey) as { alert_id: string; duplicate_suppressed_count: number; history_json: string } | undefined;

      if (existingActive) {
        const nextCount = Number(existingActive.duplicate_suppressed_count) + 1;
        this.db
          .prepare(`
            UPDATE smart_alerts
            SET duplicate_suppressed_count = ?, observed_value = ?, anomaly_score = ?,
                persistence_minutes = MAX(persistence_minutes, ?), last_seen_at = ?, updated_at = ?
            WHERE alert_id = ?
          `)
          .run(nextCount, c.observedValue, c.anomalyScore, c.persistenceMinutes, params.clockIso, new Date().toISOString(), existingActive.alert_id);
        duplicateSuppressedIds.push(existingActive.alert_id);
        continue;
      }

      // 2. Enforce cooldown window after most recent resolved alert with same condition_key
      const lastResolved = this.db
        .prepare(`SELECT resolved_at FROM smart_alerts WHERE condition_key = ? AND status = 'resolved' ORDER BY resolved_at DESC LIMIT 1`)
        .get(c.conditionKey) as { resolved_at: string | null } | undefined;
      if (lastResolved?.resolved_at) {
        const elapsedMin = (clockMs - new Date(lastResolved.resolved_at).getTime()) / 60_000;
        if (elapsedMin >= 0 && elapsedMin < settings.cooldownMinutes) {
          const prev = Number(this.campusDb.getState('smart_alert_cooldown_suppressed') ?? '0') || 0;
          this.campusDb.setState('smart_alert_cooldown_suppressed', String(prev + 1));
          cooldownSuppressedKeys.push(c.conditionKey);
          continue;
        }
      }

      // 3. Recipient selection
      const targetRoles = rule ? rule.targetRoles : (['maintenance'] as AlertRole[]);
      const matched = this.selectRecipientsForRule(c.zoneId, targetRoles);
      const noRecipient = matched.length === 0;
      const status: SmartAlertStatus = noRecipient ? 'escalated' : 'new';
      const room = ZONE_ROOM_MAP[c.zoneId];
      const alertId = `alt_${c.zoneId}_${params.clockIso.replace(/[^0-9]/g, '').slice(0, 12)}_${crypto.randomBytes(2).toString('hex')}`;
      const savings = this.computeSavings(c.hourlyExcess, c.unit, c.dataSource, false, false, settings);
      const storedRecipients: StoredAssignedRecipient[] = matched.map((m) => ({ recipientId: m.id, role: m.role }));
      const noRecipientWarning = noRecipient
        ? `No available recipient matched routing roles (${targetRoles.map((r) => ROLE_LABELS[r]).join(', ') || 'none configured'}) for ${room.roomLabel}. Alert retained locally and flagged Escalated for Administrator review.`
        : null;

      const history: SmartAlertTimelineEntry[] = [
        {
          timestamp: params.clockIso,
          stage: '1–3. Detection & ML Context',
          actorLabel: 'ECONEX Detection Engine',
          actorRole: 'system',
          summary: c.detectionReason,
        },
        {
          timestamp: params.clockIso,
          stage: '4. Alert Generated',
          actorLabel: 'ECONEX Alert Engine',
          actorRole: 'system',
          summary: `Created ${c.severity.toUpperCase()} alert (${alertId}) tagged ${c.dataSource.toUpperCase()}.`,
        },
        {
          timestamp: params.clockIso,
          stage: '5. Recipient Selection',
          actorLabel: 'Role Routing Engine',
          actorRole: 'system',
          summary: noRecipient
            ? noRecipientWarning!
            : `Matched ${matched.length} available recipient(s): ${matched.map((m) => this.actorPublicLabel(m, studentIdxMap)).join(', ')}.`,
        },
        {
          timestamp: params.clockIso,
          stage: '6. Notification Delivery',
          actorLabel: 'Delivery Dispatcher',
          actorRole: 'system',
          summary: noRecipient
            ? 'No user deliveries dispatched because no eligible recipient is marked available. Escalated for Admin oversight.'
            : settings.simulateOfflineDelivery
              ? `Connectivity marked offline — queued ${matched.length} notification(s) locally (NOT yet delivered).`
              : `Dispatched ${matched.length} in-app notification(s) locally.${settings.pushServiceConfigured ? ' Push relay active.' : ' External push gateway not configured.'}`,
        },
      ];

      const nowIso = new Date().toISOString();
      this.db
        .prepare(`
          INSERT INTO smart_alerts (
            alert_id, timestamp, zone_id, zone_name, room_id, room_label, sensor_id,
            resource_type, alert_category, device_ids_json, device_summary, condition_key,
            title, message, detection_reason, detection_source, anomaly_id, anomaly_score,
            observed_value, expected_value, unit, occupancy, operating_status, event_scheduled,
            persistence_minutes, severity, status, recommended_action, recipient_role, recipient_id,
            assigned_recipients_json, no_recipient_warning, acknowledgement_status, action_status,
            verification_status, escalated_at, escalation_reason, data_source, estimated_savings,
            workflow_step, history_json, duplicate_suppressed_count, last_seen_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, 'unacknowledged', 'pending', 'pending', ?, ?, ?, ?, ?, ?, 0, ?, ?
          )
        `)
        .run(
          alertId,
          params.clockIso,
          c.zoneId,
          ZONE_MAP[c.zoneId].name,
          room.roomId,
          room.roomLabel,
          c.sensorId,
          c.resourceType,
          c.alertCategory,
          JSON.stringify(c.deviceIds),
          c.deviceSummary,
          c.conditionKey,
          c.title,
          c.message,
          c.detectionReason,
          c.detectionSource,
          c.anomalyId,
          round2(c.anomalyScore * 10) / 10 === 0 ? c.anomalyScore : Number(c.anomalyScore.toFixed(3)),
          round2(c.observedValue),
          round2(c.expectedValue),
          c.unit,
          c.occupancy,
          c.operatingStatus,
          c.eventScheduled ? 1 : 0,
          c.persistenceMinutes,
          c.severity,
          status,
          c.recommendedAction,
          matched[0]?.role ?? 'unassigned',
          matched[0]?.id ?? null,
          JSON.stringify(storedRecipients),
          noRecipientWarning,
          noRecipient ? params.clockIso : null,
          noRecipient ? 'No available recipient matched active routing rule.' : null,
          c.dataSource,
          JSON.stringify(savings),
          noRecipient ? 5 : 6,
          JSON.stringify(history),
          params.clockIso,
          nowIso,
        );

      if (matched.length > 0) {
        this.dispatchDeliveries(alertId, matched, c.message, c.dataSource, settings, params.clockIso, studentIdxMap);
      }

      // Queue alert record for optional Supabase backup without requiring network connectivity
      this.campusDb.enqueueSyncRecords('smart_alerts', [
        {
          id: alertId,
          payload: {
            alert_id: alertId,
            timestamp: params.clockIso,
            zone_id: c.zoneId,
            room_id: room.roomId,
            sensor_id: c.sensorId,
            resource_type: c.resourceType,
            severity: c.severity,
            status,
            data_source: c.dataSource,
          },
        },
      ]);

      createdAlertIds.push(alertId);
    }

    const escalatedAlertIds = this.checkEscalations(params.clockIso, false);

    return {
      createdAlertIds,
      duplicateSuppressedIds,
      cooldownSuppressedKeys,
      escalatedAlertIds,
      autoVerifiedAlertIds,
    };
  }

  private dispatchDeliveries(
    alertId: string,
    recipients: RawRecipientRow[],
    message: string,
    dataSource: DataSource,
    settings: SmartAlertSettings,
    clockIso: string,
    studentIdxMap: Map<string, number>,
    noteOverride?: string,
  ): number {
    const stmt = this.db.prepare(`
      INSERT INTO alert_deliveries (
        id, alert_id, recipient_id, recipient_role, recipient_label, channel, status,
        message, read_at, created_at, delivered_at, attempts, note, data_source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
    `);
    let count = 0;
    const isOffline = settings.simulateOfflineDelivery;
    for (const r of recipients) {
      const exists = this.db
        .prepare(`SELECT id FROM alert_deliveries WHERE alert_id = ? AND recipient_id = ? AND channel = 'in_app' LIMIT 1`)
        .get(alertId, r.id);
      if (exists) continue;
      const delId = `del_${crypto.randomBytes(5).toString('hex')}`;
      const status: DeliveryStatus = isOffline ? 'queued_offline' : 'delivered_in_app';
      const deliveredAt = isOffline ? null : clockIso;
      const note =
        noteOverride ??
        (isOffline
          ? 'Queued offline awaiting local delivery flush — not yet delivered to recipient.'
          : 'Delivered to ECONEX in-app notification inbox.');
      stmt.run(
        delId,
        alertId,
        r.id,
        r.role,
        this.actorPublicLabel(r, studentIdxMap),
        'in_app',
        status,
        message,
        clockIso,
        deliveredAt,
        isOffline ? 0 : 1,
        note,
        dataSource,
      );
      count++;
    }
    return count;
  }

  recordBrowserDelivery(alertId: string, viewerId: string, grantedAndShown: boolean): { ok: boolean } {
    const viewer = this.resolveRawRecipient(viewerId);
    const alert = this.db
      .prepare('SELECT alert_id, message, data_source FROM smart_alerts WHERE alert_id = ?')
      .get(alertId) as { alert_id: string; message: string; data_source: DataSource } | undefined;
    if (!alert) throw new SmartAlertError('Alert not found.', 404);
    const exists = this.db
      .prepare(`SELECT id FROM alert_deliveries WHERE alert_id = ? AND recipient_id = ? AND channel = 'browser' LIMIT 1`)
      .get(alertId, viewer.id);
    if (exists) return { ok: true };

    const allRaw = this.getAllRawRecipients();
    const nowIso = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO alert_deliveries (
          id, alert_id, recipient_id, recipient_role, recipient_label, channel, status,
          message, read_at, created_at, delivered_at, attempts, note, data_source
        ) VALUES (?, ?, ?, ?, ?, 'browser', ?, ?, NULL, ?, ?, ?, ?, ?)
      `)
      .run(
        `del_brw_${crypto.randomBytes(4).toString('hex')}`,
        alert.alert_id,
        viewer.id,
        viewer.role,
        this.actorPublicLabel(viewer, this.buildStudentIndexMap(allRaw)),
        grantedAndShown ? 'delivered_browser' : 'generated_local',
        alert.message,
        nowIso,
        grantedAndShown ? nowIso : null,
        grantedAndShown ? 1 : 0,
        grantedAndShown
          ? 'Browser Notification API confirmed display on this device.'
          : 'Generated locally; browser notification permission not granted.',
        alert.data_source,
      );
    return { ok: true };
  }

  flushOfflineQueue(clockIso: string, disableOfflineMode = false): { deliveredCount: number; remainingCount: number } {
    const current = this.getSettings();
    if (disableOfflineMode && current.simulateOfflineDelivery) {
      current.simulateOfflineDelivery = false;
      this.campusDb.setState('smart_alert_settings', JSON.stringify(current));
    }
    if (current.simulateOfflineDelivery && !disableOfflineMode) {
      const rem = (this.db.prepare(`SELECT COUNT(*) as c FROM alert_deliveries WHERE status = 'queued_offline'`).get() as { c: number }).c;
      return { deliveredCount: 0, remainingCount: rem };
    }

    const queued = this.db
      .prepare(`SELECT id, alert_id FROM alert_deliveries WHERE status = 'queued_offline'`)
      .all() as Array<{ id: string; alert_id: string }>;

    if (queued.length === 0) return { deliveredCount: 0, remainingCount: 0 };

    const updateStmt = this.db.prepare(`
      UPDATE alert_deliveries
      SET status = 'delivered_in_app', delivered_at = ?, attempts = attempts + 1,
          note = 'Flushed from offline queue and delivered to in-app inbox.'
      WHERE id = ?
    `);
    const touchedAlerts = new Set<string>();
    for (const q of queued) {
      updateStmt.run(clockIso, q.id);
      touchedAlerts.add(q.alert_id);
    }

    for (const alertId of touchedAlerts) {
      this.appendHistory(alertId, {
        timestamp: clockIso,
        stage: '6. Queue Delivered',
        actorLabel: 'Delivery Dispatcher',
        actorRole: 'system',
        summary: 'Queued offline notification(s) flushed and delivered to in-app inbox.',
      });
    }

    const rem = (this.db.prepare(`SELECT COUNT(*) as c FROM alert_deliveries WHERE status = 'queued_offline'`).get() as { c: number }).c;
    return { deliveredCount: queued.length, remainingCount: rem };
  }

  markDeliveryRead(deliveryId: string, viewerId: string): void {
    const viewer = this.resolveRawRecipient(viewerId);
    const nowIso = new Date().toISOString();
    this.db
      .prepare('UPDATE alert_deliveries SET read_at = ? WHERE id = ? AND recipient_id = ?')
      .run(nowIso, deliveryId, viewer.id);
  }

  markAllDeliveriesRead(viewerId: string): number {
    const viewer = this.resolveRawRecipient(viewerId);
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(`UPDATE alert_deliveries SET read_at = ? WHERE recipient_id = ? AND read_at IS NULL AND status IN ('delivered_in_app', 'delivered_browser')`)
      .run(nowIso, viewer.id);
    return Number(res.changes ?? 0);
  }

  private autoVerifyReportedAlerts(
    latestByZone: Record<ZoneId, SensorReading | null>,
    devices: VirtualDeviceState[],
    clockIso: string,
    settings: SmartAlertSettings,
  ): string[] {
    const reported = this.db
      .prepare(`SELECT * FROM smart_alerts WHERE status = 'action_reported'`)
      .all() as Array<Record<string, unknown>>;
    const verifiedIds: string[] = [];
    const devMap = new Map<string, VirtualDeviceState>(devices.map((d) => [d.deviceId, d]));

    for (const row of reported) {
      const zoneId = String(row.zone_id) as ZoneId;
      const reading = latestByZone[zoneId];
      if (!reading) continue;
      const resourceType = String(row.resource_type) as ResourceType;
      const expected = Number(row.expected_value);
      const observed = resourceType === 'electricity' ? reading.electricityKwh : reading.waterLitres;
      const deviceIds = safeJsonParse<string[]>(String(row.device_ids_json), []);
      const allOff = deviceIds.every((id) => devMap.get(id)?.status !== 'ON');
      const withinBaseline =
        resourceType === 'electricity'
          ? observed <= expected * 1.25 + 0.65
          : observed <= expected * 1.25 + 12;

      if (allOff && withinBaseline) {
        const alertId = String(row.alert_id);
        const dataSource = String(row.data_source) as DataSource;
        const prevSavings = safeJsonParse<SmartAlertSavings>(String(row.estimated_savings), this.computeSavings(1, resourceType === 'electricity' ? 'kWh' : 'L', dataSource, true, false, settings));
        const reduction = round2(Math.max(prevSavings.hourlyReduction, Number(row.observed_value) - observed, 0.5));
        const savings = this.computeSavings(
          reduction,
          resourceType === 'electricity' ? 'kWh' : 'L',
          dataSource,
          true,
          String(row.action_status) === 'simulated_off',
          settings,
        );
        const history = safeJsonParse<SmartAlertTimelineEntry[]>(String(row.history_json), []);
        history.push(
          {
            timestamp: clockIso,
            stage: '9. Sensor Verification',
            actorLabel: 'ECONEX Verification Engine',
            actorRole: 'system',
            summary: `Subsequent ${dataSource.toUpperCase()} reading dropped to ${observed} ${savings.unit} (baseline ${expected} ${savings.unit}) with target virtual devices OFF.`,
          },
          {
            timestamp: clockIso,
            stage: '10–11. Resolved & Savings',
            actorLabel: 'ECONEX Savings Estimator',
            actorRole: 'system',
            summary: `Alert resolved. Recorded ${savings.classificationLabel}: ${savings.amount} ${savings.unit} ($${savings.costAmount.toFixed(2)}).`,
          },
        );
        this.db
          .prepare(`
            UPDATE smart_alerts
            SET status = 'resolved', action_status = 'verified_complete',
                verification_status = 'auto_sensor_verified', verified_by = 'ECONEX Sensor Verifier',
                verified_at = ?, verification_method = 'sensor_reading',
                verification_note = ?, resolved_at = ?, estimated_savings = ?,
                workflow_step = 11, history_json = ?, updated_at = ?
            WHERE alert_id = ?
          `)
          .run(
            clockIso,
            `Verified automatically by subsequent ${dataSource.toUpperCase()} reading (${observed} ${savings.unit} vs baseline ${expected} ${savings.unit}).`,
            clockIso,
            JSON.stringify(savings),
            JSON.stringify(history),
            new Date().toISOString(),
            alertId,
          );
        verifiedIds.push(alertId);
      }
    }
    return verifiedIds;
  }

  checkEscalations(clockIso: string, forceImmediate = false): string[] {
    const settings = this.getSettings();
    const candidates = this.db
      .prepare(`SELECT * FROM smart_alerts WHERE status IN ('new', 'acknowledged')`)
      .all() as Array<Record<string, unknown>>;
    const rules = new Map(this.getRoutingRules().map((r) => [r.alertCategory, r]));
    const allRaw = this.getAllRawRecipients();
    const studentIdxMap = this.buildStudentIndexMap(allRaw);
    const clockMs = new Date(clockIso).getTime();
    const escalated: string[] = [];

    for (const row of candidates) {
      const refIso = String(row.acknowledged_at ?? row.timestamp);
      const elapsedMin = (clockMs - new Date(refIso).getTime()) / 60_000;
      if (!forceImmediate && elapsedMin < settings.escalationMinutes) continue;

      const alertId = String(row.alert_id);
      const zoneId = String(row.zone_id) as ZoneId;
      const cat = String(row.alert_category) as SmartAlertCategory;
      const rule = rules.get(cat);
      const existingAssigned = safeJsonParse<StoredAssignedRecipient[]>(String(row.assigned_recipients_json), []);
      const exclude = new Set(existingAssigned.map((a) => a.recipientId));
      const escRoles = rule?.escalationRoles ?? (['administrator'] as AlertRole[]);
      const escRecipients = this.selectRecipientsForRule(zoneId, escRoles, exclude);
      const merged = [
        ...existingAssigned,
        ...escRecipients.map((r) => ({ recipientId: r.id, role: r.role })),
      ];
      const reason = forceImmediate
        ? `Manual escalation check triggered; escalated to ${escRoles.map((r) => ROLE_LABELS[r]).join(', ')}.`
        : `Unresolved for ${Math.round(elapsedMin)} min (escalation threshold ${settings.escalationMinutes} min).`;

      if (escRecipients.length > 0) {
        this.dispatchDeliveries(
          alertId,
          escRecipients,
          `[ESCALATED] ${String(row.message)}`,
          String(row.data_source) as DataSource,
          settings,
          clockIso,
          studentIdxMap,
          settings.simulateOfflineDelivery
            ? 'Escalation queued offline awaiting local delivery flush.'
            : 'Escalated notification delivered to in-app inbox.',
        );
      }

      const history = safeJsonParse<SmartAlertTimelineEntry[]>(String(row.history_json), []);
      history.push({
        timestamp: clockIso,
        stage: 'Escalated',
        actorLabel: 'Escalation Timer',
        actorRole: 'system',
        summary: `${reason} ${escRecipients.length > 0 ? `Added ${escRecipients.length} escalation recipient(s).` : 'No additional escalation recipients available.'}`,
      });

      this.db
        .prepare(`
          UPDATE smart_alerts
          SET status = 'escalated', assigned_recipients_json = ?, escalated_at = ?,
              escalation_reason = ?, history_json = ?, updated_at = ?
          WHERE alert_id = ?
        `)
        .run(
          JSON.stringify(merged),
          clockIso,
          reason,
          JSON.stringify(history),
          new Date().toISOString(),
          alertId,
        );
      escalated.push(alertId);
    }

    return escalated;
  }

  private appendHistory(alertId: string, entry: SmartAlertTimelineEntry): void {
    const row = this.db.prepare('SELECT history_json FROM smart_alerts WHERE alert_id = ?').get(alertId) as { history_json: string } | undefined;
    if (!row) return;
    const history = safeJsonParse<SmartAlertTimelineEntry[]>(row.history_json, []);
    history.push(entry);
    this.db.prepare('UPDATE smart_alerts SET history_json = ?, updated_at = ? WHERE alert_id = ?').run(JSON.stringify(history), new Date().toISOString(), alertId);
  }

  acknowledgeAlert(alertId: string, viewerId: string, note: string, clockIso: string): SmartAlertRecord {
    const viewer = this.resolveRawRecipient(viewerId);
    const row = this.db.prepare('SELECT * FROM smart_alerts WHERE alert_id = ?').get(alertId) as Record<string, unknown> | undefined;
    if (!row) throw new SmartAlertError('Alert not found.', 404);
    if (String(row.status) === 'resolved') throw new SmartAlertError('Alert is already resolved.', 400);

    const allRaw = this.getAllRawRecipients();
    const actorLabel = this.actorPublicLabel(viewer, this.buildStudentIndexMap(allRaw));
    const safeNote = String(note ?? '').trim().slice(0, 400) || 'Heading to inspect the zone.';
    const history = safeJsonParse<SmartAlertTimelineEntry[]>(String(row.history_json), []);
    history.push({
      timestamp: clockIso,
      stage: '7. Acknowledged',
      actorLabel,
      actorRole: viewer.role,
      summary: safeNote,
    });

    this.db
      .prepare(`
        UPDATE smart_alerts
        SET status = CASE WHEN status IN ('new', 'escalated') THEN 'acknowledged' ELSE status END,
            acknowledgement_status = 'acknowledged',
            acknowledged_by = ?, acknowledged_at = ?, acknowledgement_note = ?,
            workflow_step = MAX(workflow_step, 7), history_json = ?, updated_at = ?
        WHERE alert_id = ?
      `)
      .run(actorLabel, clockIso, safeNote, JSON.stringify(history), new Date().toISOString(), alertId);

    // Mark viewer's own delivery as read on acknowledge
    this.db
      .prepare('UPDATE alert_deliveries SET read_at = COALESCE(read_at, ?) WHERE alert_id = ? AND recipient_id = ?')
      .run(clockIso, alertId, viewer.id);

    return this.getAlertById(alertId, viewer.id)!;
  }

  reportAction(alertId: string, viewerId: string, note: string, clockIso: string, markDevicesOff = false): SmartAlertRecord {
    const viewer = this.resolveRawRecipient(viewerId);
    const row = this.db.prepare('SELECT * FROM smart_alerts WHERE alert_id = ?').get(alertId) as Record<string, unknown> | undefined;
    if (!row) throw new SmartAlertError('Alert not found.', 404);
    if (String(row.status) === 'resolved') throw new SmartAlertError('Alert is already resolved.', 400);

    const allRaw = this.getAllRawRecipients();
    const actorLabel = this.actorPublicLabel(viewer, this.buildStudentIndexMap(allRaw));
    const safeNote = String(note ?? '').trim().slice(0, 400) || 'Checked location and reported corrective action completed.';
    const history = safeJsonParse<SmartAlertTimelineEntry[]>(String(row.history_json), []);
    if (String(row.acknowledgement_status) !== 'acknowledged') {
      history.push({
        timestamp: clockIso,
        stage: '7. Acknowledged',
        actorLabel,
        actorRole: viewer.role,
        summary: 'Acknowledged upon reporting action.',
      });
    }
    history.push({
      timestamp: clockIso,
      stage: '8. Action Reported',
      actorLabel,
      actorRole: viewer.role,
      summary: `${safeNote} (Awaiting sensor or authorized staff verification.)`,
    });

    if (markDevicesOff) {
      const deviceIds = safeJsonParse<string[]>(String(row.device_ids_json), []);
      for (const devId of deviceIds) {
        const dev = this.getDevices().find((d) => d.deviceId === devId);
        if (dev && !dev.isProtected && dev.status === 'ON') {
          this.setVirtualDeviceStateRaw(devId, 'OFF', clockIso, `${actorLabel} (reported)`, 'reported_action');
        }
      }
    }

    this.db
      .prepare(`
        UPDATE smart_alerts
        SET status = 'action_reported',
            acknowledgement_status = 'acknowledged',
            acknowledged_by = COALESCE(acknowledged_by, ?),
            acknowledged_at = COALESCE(acknowledged_at, ?),
            action_status = 'reported',
            action_reported_by = ?, action_reported_at = ?, action_note = ?,
            workflow_step = MAX(workflow_step, 8), history_json = ?, updated_at = ?
        WHERE alert_id = ?
      `)
      .run(actorLabel, clockIso, actorLabel, clockIso, safeNote, JSON.stringify(history), new Date().toISOString(), alertId);

    return this.getAlertById(alertId, viewer.id)!;
  }

  verifyAlert(
    alertId: string,
    viewerId: string,
    mode: 'sensor' | 'manual',
    note: string,
    latestReading: SensorReading | null,
    clockIso: string,
    autoResolve = false,
  ): { alert: SmartAlertRecord; verified: boolean; message: string } {
    const viewer = this.resolveRawRecipient(viewerId);
    if (mode === 'manual' && !AUTHORIZED_VERIFIER_ROLES.has(viewer.role)) {
      throw new SmartAlertError(
        'Manual verification requires Faculty, Maintenance Staff, Zone Representative, or Administrator authorization. Students may trigger automatic sensor verification instead.',
        403,
      );
    }

    const row = this.db.prepare('SELECT * FROM smart_alerts WHERE alert_id = ?').get(alertId) as Record<string, unknown> | undefined;
    if (!row) throw new SmartAlertError('Alert not found.', 404);

    const allRaw = this.getAllRawRecipients();
    const actorLabel = this.actorPublicLabel(viewer, this.buildStudentIndexMap(allRaw));
    const settings = this.getSettings();
    const dataSource = String(row.data_source) as DataSource;
    const resourceType = String(row.resource_type) as ResourceType;
    const unit: 'kWh' | 'L' = resourceType === 'electricity' ? 'kWh' : 'L';
    const expected = Number(row.expected_value);
    const prevObserved = Number(row.observed_value);
    const deviceIds = safeJsonParse<string[]>(String(row.device_ids_json), []);
    const devMap = new Map(this.getDevices().map((d) => [d.deviceId, d]));
    const allOff = deviceIds.every((id) => devMap.get(id)?.status !== 'ON');
    const currentObserved = latestReading
      ? resourceType === 'electricity'
        ? latestReading.electricityKwh
        : latestReading.waterLitres
      : prevObserved;
    const withinBaseline =
      resourceType === 'electricity'
        ? currentObserved <= expected * 1.25 + 0.65
        : currentObserved <= expected * 1.25 + 12;

    const history = safeJsonParse<SmartAlertTimelineEntry[]>(String(row.history_json), []);

    if (mode === 'sensor' && (!allOff || !withinBaseline)) {
      const stillOn = deviceIds.filter((id) => devMap.get(id)?.status === 'ON').map((id) => devMap.get(id)?.deviceName ?? id);
      const failNote =
        stillOn.length > 0
          ? `Sensor verification found virtual device(s) still ON: ${stillOn.join(', ')} (latest reading ${currentObserved} ${unit} vs expected ${expected} ${unit}).`
          : `Latest ${dataSource.toUpperCase()} reading (${currentObserved} ${unit}) remains above expected contextual baseline (${expected} ${unit}).`;
      history.push({
        timestamp: clockIso,
        stage: '9. Verification Check',
        actorLabel: 'ECONEX Sensor Verifier',
        actorRole: 'system',
        summary: `Condition persists — ${failNote}`,
      });
      this.db
        .prepare(`UPDATE smart_alerts SET verification_status = 'condition_persists', verification_note = ?, history_json = ?, updated_at = ? WHERE alert_id = ?`)
        .run(failNote, JSON.stringify(history), new Date().toISOString(), alertId);
      return { alert: this.getAlertById(alertId, viewer.id)!, verified: false, message: failNote };
    }

    const prevSavings = safeJsonParse<SmartAlertSavings>(
      String(row.estimated_savings),
      this.computeSavings(1, unit, dataSource, true, false, settings),
    );
    const drop = Math.max(0, prevObserved - currentObserved);
    const hourlyReduction = round2(Math.max(drop, prevSavings.hourlyReduction, 0.5));
    const isSimulatedOff = String(row.action_status) === 'simulated_off';
    const nextSavings = this.computeSavings(hourlyReduction, unit, dataSource, true, isSimulatedOff, settings);

    const verStatus: VerificationStatus = mode === 'sensor' ? 'auto_sensor_verified' : 'manual_verified';
    const safeNote =
      String(note ?? '').trim().slice(0, 400) ||
      (mode === 'sensor'
        ? `Confirmed by subsequent ${dataSource.toUpperCase()} reading (${currentObserved} ${unit} vs baseline ${expected} ${unit}).`
        : `Manually verified by ${actorLabel}.`);

    history.push({
      timestamp: clockIso,
      stage: mode === 'sensor' ? '9. Sensor Verified' : '9. Manually Verified',
      actorLabel: mode === 'sensor' ? 'ECONEX Sensor Verifier' : actorLabel,
      actorRole: mode === 'sensor' ? 'system' : viewer.role,
      summary: safeNote,
    });

    if (autoResolve) {
      history.push({
        timestamp: clockIso,
        stage: '10–11. Resolved & Savings',
        actorLabel,
        actorRole: viewer.role,
        summary: `Alert closed as Resolved. ${nextSavings.classificationLabel}: ${nextSavings.amount} ${nextSavings.unit} ($${nextSavings.costAmount.toFixed(2)}).`,
      });
    }

    this.db
      .prepare(`
        UPDATE smart_alerts
        SET status = ?, action_status = 'verified_complete',
            verification_status = ?, verified_by = ?, verified_at = ?,
            verification_method = ?, verification_note = ?,
            resolved_at = ?, estimated_savings = ?,
            workflow_step = ?, history_json = ?, updated_at = ?
        WHERE alert_id = ?
      `)
      .run(
        autoResolve ? 'resolved' : 'verified',
        verStatus,
        actorLabel,
        clockIso,
        mode === 'sensor' ? 'sensor_reading' : 'manual_authorized',
        safeNote,
        autoResolve ? clockIso : null,
        JSON.stringify(nextSavings),
        autoResolve ? 11 : 9,
        JSON.stringify(history),
        new Date().toISOString(),
        alertId,
      );

    return {
      alert: this.getAlertById(alertId, viewer.id)!,
      verified: true,
      message: autoResolve ? 'Verified and resolved alert with updated savings classification.' : 'Alert verified. Ready to mark Resolved.',
    };
  }

  resolveAlert(alertId: string, viewerId: string, note: string, clockIso: string): SmartAlertRecord {
    const viewer = this.resolveRawRecipient(viewerId);
    if (!AUTHORIZED_VERIFIER_ROLES.has(viewer.role)) {
      throw new SmartAlertError('Only Faculty, Maintenance Staff, Zone Representative, or Administrator can resolve an alert.', 403);
    }
    const row = this.db.prepare('SELECT * FROM smart_alerts WHERE alert_id = ?').get(alertId) as Record<string, unknown> | undefined;
    if (!row) throw new SmartAlertError('Alert not found.', 404);

    const allRaw = this.getAllRawRecipients();
    const actorLabel = this.actorPublicLabel(viewer, this.buildStudentIndexMap(allRaw));
    const settings = this.getSettings();
    const dataSource = String(row.data_source) as DataSource;
    const unit: 'kWh' | 'L' = String(row.resource_type) === 'electricity' ? 'kWh' : 'L';
    const prevSavings = safeJsonParse<SmartAlertSavings>(
      String(row.estimated_savings),
      this.computeSavings(1, unit, dataSource, true, false, settings),
    );
    const verified = String(row.verification_status) === 'auto_sensor_verified' || String(row.verification_status) === 'manual_verified';
    const finalSavings = this.computeSavings(
      prevSavings.hourlyReduction,
      unit,
      dataSource,
      verified,
      String(row.action_status) === 'simulated_off',
      settings,
    );
    const safeNote = String(note ?? '').trim().slice(0, 400) || 'Condition verified resolved and incident closed.';
    const history = safeJsonParse<SmartAlertTimelineEntry[]>(String(row.history_json), []);
    history.push({
      timestamp: clockIso,
      stage: '10–11. Resolved & Savings',
      actorLabel,
      actorRole: viewer.role,
      summary: `${safeNote} Recorded ${finalSavings.classificationLabel}: ${finalSavings.amount} ${finalSavings.unit} ($${finalSavings.costAmount.toFixed(2)}).`,
    });

    this.db
      .prepare(`
        UPDATE smart_alerts
        SET status = 'resolved',
            verification_status = CASE WHEN verification_status = 'pending' THEN 'manual_verified' ELSE verification_status END,
            verified_by = COALESCE(verified_by, ?),
            verified_at = COALESCE(verified_at, ?),
            resolved_at = ?, estimated_savings = ?,
            workflow_step = 11, history_json = ?, updated_at = ?
        WHERE alert_id = ?
      `)
      .run(actorLabel, clockIso, clockIso, JSON.stringify(finalSavings), JSON.stringify(history), new Date().toISOString(), alertId);

    return this.getAlertById(alertId, viewer.id)!;
  }

  simulateDeviceToggle(params: {
    deviceId: string;
    targetState: 'ON' | 'OFF';
    viewerId: string;
    linkedAlertId?: string | null;
    targetHardware?: string;
    note?: string;
    clockIso: string;
    onClearZoneFault?: (zoneId: ZoneId) => void;
  }): { event: AutomationSimulationEvent; device: VirtualDeviceState; updatedAlertId: string | null } {
    if (params.targetHardware === 'physical') {
      throw new SmartAlertError(
        'Physical hardware control is disabled. Approved real actuators and safety-reviewed relay integration are not installed.',
        403,
      );
    }
    const viewer = this.resolveRawRecipient(params.viewerId);
    const dev = this.getDevices().find((d) => d.deviceId === params.deviceId);
    if (!dev) throw new SmartAlertError('Virtual device not found.', 404);
    if (dev.isProtected && params.targetState === 'OFF') {
      throw new SmartAlertError(dev.protectionReason ?? 'Protected critical load cannot be switched OFF.', 400);
    }
    const allRaw = this.getAllRawRecipients();
    const actorLabel = this.actorPublicLabel(viewer, this.buildStudentIndexMap(allRaw));
    const settings = this.getSettings();
    const previousState = dev.status;

    const updatedDevice = this.setVirtualDeviceStateRaw(
      dev.deviceId,
      params.targetState,
      params.clockIso,
      `${actorLabel} (Automation Simulation)`,
      'simulated_automation',
    );

    // Clear active fault on the underlying virtual sensor if switching OFF leaves no remaining non-protected zone devices ON
    if (params.targetState === 'OFF' && params.onClearZoneFault) {
      const stillOnInZone = this.getDevices().some(
        (d) => d.zoneId === dev.zoneId && !d.isProtected && d.resourceType === dev.resourceType && d.status === 'ON',
      );
      if (!stillOnInZone) {
        params.onClearZoneFault(dev.zoneId);
      }
    }

    const simAmount = params.targetState === 'OFF' && previousState === 'ON' ? round2(dev.ratedLoadPerHour * settings.assumedRemainingWasteHours) : 0;
    const simCost =
      dev.unit === 'kWh'
        ? round2(simAmount * settings.electricityRatePerKwh)
        : round2((simAmount / 1000) * settings.waterRatePerKl);

    const safeNote =
      String(params.note ?? '').trim().slice(0, 320) ||
      (params.targetState === 'OFF'
        ? `SIMULATED OFF executed on virtual device "${dev.deviceName}" in ${dev.roomLabel}. No physical switch or valve was actuated.`
        : `SIMULATED ON executed on virtual device "${dev.deviceName}" in ${dev.roomLabel} for testing.`);

    const event: AutomationSimulationEvent = {
      id: `simact_${crypto.randomBytes(5).toString('hex')}`,
      timestamp: params.clockIso,
      zoneId: dev.zoneId,
      roomId: dev.roomId,
      roomLabel: dev.roomLabel,
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      resourceType: dev.resourceType,
      previousState,
      newState: params.targetState,
      mode: 'automation_simulation',
      triggeredBy: actorLabel,
      triggeredByRole: viewer.role,
      linkedAlertId: params.linkedAlertId ?? null,
      estimatedHourlyReduction: params.targetState === 'OFF' ? dev.ratedLoadPerHour : 0,
      unit: dev.unit,
      simulatedSavingsAmount: simAmount,
      simulatedCostSavings: simCost,
      dataSource: 'simulation',
      physicalActuationOccurred: false,
      note: safeNote,
    };

    this.db
      .prepare(`
        INSERT INTO automation_simulation_logs (
          id, timestamp, zone_id, room_id, room_label, device_id, device_name, resource_type,
          previous_state, new_state, triggered_by, triggered_by_role, linked_alert_id,
          estimated_hourly_reduction, unit, simulated_savings_amount, simulated_cost_savings,
          data_source, physical_actuation_occurred, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'simulation', 0, ?)
      `)
      .run(
        event.id,
        event.timestamp,
        event.zoneId,
        event.roomId,
        event.roomLabel,
        event.deviceId,
        event.deviceName,
        event.resourceType,
        event.previousState,
        event.newState,
        event.triggeredBy,
        event.triggeredByRole,
        event.linkedAlertId,
        event.estimatedHourlyReduction,
        event.unit,
        event.simulatedSavingsAmount,
        event.simulatedCostSavings,
        event.note,
      );

    let updatedAlertId: string | null = null;
    if (params.targetState === 'OFF') {
      const candidateAlerts = this.db
        .prepare(`SELECT * FROM smart_alerts WHERE status != 'resolved' AND zone_id = ?`)
        .all(dev.zoneId) as Array<Record<string, unknown>>;
      for (const row of candidateAlerts) {
        const aId = String(row.alert_id);
        const devIds = safeJsonParse<string[]>(String(row.device_ids_json), []);
        const matches = params.linkedAlertId === aId || devIds.includes(dev.deviceId);
        if (!matches) continue;

        const devMap = new Map(this.getDevices().map((d) => [d.deviceId, d]));
        const allOffNow = devIds.length === 0 || devIds.every((id) => devMap.get(id)?.status !== 'ON');
        const history = safeJsonParse<SmartAlertTimelineEntry[]>(String(row.history_json), []);
        const unit: 'kWh' | 'L' = String(row.resource_type) === 'electricity' ? 'kWh' : 'L';
        const savings = this.computeSavings(
          Math.max(dev.ratedLoadPerHour, Number(row.observed_value) - Number(row.expected_value)),
          unit,
          'simulation',
          true,
          true,
          settings,
        );

        history.push({
          timestamp: params.clockIso,
          stage: '8. Simulated OFF Action',
          actorLabel,
          actorRole: viewer.role,
          summary: `Virtual device "${dev.deviceName}" toggled OFF in Automation Simulation Mode (no physical hardware actuated).`,
        });
        if (allOffNow) {
          history.push(
            {
              timestamp: params.clockIso,
              stage: '9. Virtual State Verified',
              actorLabel: 'Simulation Verifier',
              actorRole: 'system',
              summary: 'All targeted virtual devices for this alert are now OFF (SIMULATED).',
            },
            {
              timestamp: params.clockIso,
              stage: '10–11. Resolved (Simulated)',
              actorLabel: 'ECONEX Savings Estimator',
              actorRole: 'system',
              summary: `Recorded ${savings.classificationLabel}: ${savings.amount} ${savings.unit} ($${savings.costAmount.toFixed(2)}) — virtual simulation only.`,
            },
          );
        }

        this.db
          .prepare(`
            UPDATE smart_alerts
            SET status = ?, acknowledgement_status = 'acknowledged',
                acknowledged_by = COALESCE(acknowledged_by, ?),
                acknowledged_at = COALESCE(acknowledged_at, ?),
                action_status = 'simulated_off',
                action_reported_by = ?, action_reported_at = ?,
                action_note = ?,
                verification_status = ?,
                verified_by = ?, verified_at = ?,
                verification_method = ?, verification_note = ?,
                resolved_at = ?, estimated_savings = ?,
                workflow_step = ?, history_json = ?, updated_at = ?
            WHERE alert_id = ?
          `)
          .run(
            allOffNow ? 'resolved' : 'action_reported',
            actorLabel,
            params.clockIso,
            actorLabel,
            params.clockIso,
            `Simulated OFF on virtual device ${dev.deviceName} (physical control disabled).`,
            allOffNow ? 'auto_sensor_verified' : 'pending',
            allOffNow ? 'Simulation Verifier' : null,
            allOffNow ? params.clockIso : null,
            allOffNow ? 'simulated_device_off' : null,
            allOffNow ? 'Virtual device switched OFF in Automation Simulation Mode (not a physical hardware verification).' : '',
            allOffNow ? params.clockIso : null,
            JSON.stringify(savings),
            allOffNow ? 11 : 8,
            JSON.stringify(history),
            new Date().toISOString(),
            aId,
          );
        updatedAlertId = aId;
      }
    }

    return { event, device: updatedDevice, updatedAlertId };
  }

  clearCooldownForCondition(conditionKeyPrefix: string): void {
    this.db
      .prepare(`UPDATE smart_alerts SET resolved_at = '2026-01-01T00:00:00.000Z' WHERE condition_key LIKE ? AND status = 'resolved'`)
      .run(`${conditionKeyPrefix}%`);
  }

  restoreAllRecipientsAvailable(): void {
    this.db.prepare('UPDATE alert_recipients SET available = 1').run();
  }

  private mapAlertForViewer(
    r: Record<string, unknown>,
    viewer: RawRecipientRow,
    rawById: Map<string, RawRecipientRow>,
    studentIdxMap: Map<string, number>,
  ): SmartAlertRecord {
    const storedAssigned = safeJsonParse<StoredAssignedRecipient[]>(String(r.assigned_recipients_json), []);
    const assignedRecipients: AlertAssignedRecipient[] = storedAssigned.map((sa) => {
      const target = rawById.get(sa.recipientId);
      if (!target) {
        return {
          recipientId: sa.recipientId,
          role: sa.role,
          roleLabel: ROLE_LABELS[sa.role] ?? sa.role,
          label: sa.role === 'student' ? 'Nearby Student (Identity Protected)' : ROLE_LABELS[sa.role] ?? sa.role,
          isPrivateRedacted: sa.role === 'student',
        };
      }
      const proj = this.projectRecipientForViewer(target, viewer, studentIdxMap);
      return {
        recipientId: target.id,
        role: target.role,
        roleLabel: ROLE_LABELS[target.role],
        label: proj.displayName,
        isPrivateRedacted: proj.isPrivateRedacted,
      };
    });

    const primaryRole = String(r.recipient_role) as AlertRole | 'unassigned';
    const rawPrimaryId = r.recipient_id ? String(r.recipient_id) : null;
    const hidePrimaryId =
      primaryRole === 'student' && rawPrimaryId !== viewer.id && viewer.role !== 'administrator';

    return {
      alertId: String(r.alert_id),
      timestamp: String(r.timestamp),
      zoneId: String(r.zone_id) as ZoneId,
      zoneName: String(r.zone_name),
      roomId: String(r.room_id),
      roomLabel: String(r.room_label),
      sensorId: String(r.sensor_id),
      resourceType: String(r.resource_type) as ResourceType,
      alertCategory: String(r.alert_category) as SmartAlertCategory,
      deviceIds: safeJsonParse<string[]>(String(r.device_ids_json), []),
      deviceSummary: String(r.device_summary),
      conditionKey: String(r.condition_key),
      title: String(r.title),
      message: String(r.message),
      detectionReason: String(r.detection_reason),
      detectionSource: String(r.detection_source) as SmartAlertRecord['detectionSource'],
      anomalyId: r.anomaly_id ? String(r.anomaly_id) : null,
      anomalyScore: Number(r.anomaly_score),
      observedValue: Number(r.observed_value),
      expectedValue: Number(r.expected_value),
      unit: String(r.unit) === 'L' ? 'L' : 'kWh',
      occupancy: Number(r.occupancy),
      operatingStatus: String(r.operating_status) as OperatingStatus,
      eventScheduled: Number(r.event_scheduled) === 1,
      persistenceMinutes: Number(r.persistence_minutes),
      severity: String(r.severity) as SeverityLevel,
      status: String(r.status) as SmartAlertStatus,
      recommendedAction: String(r.recommended_action),
      recipientRole: primaryRole,
      recipientId: hidePrimaryId ? 'student-redacted' : rawPrimaryId,
      assignedRecipients,
      noRecipientWarning: r.no_recipient_warning ? String(r.no_recipient_warning) : null,
      acknowledgementStatus: String(r.acknowledgement_status) as AcknowledgementStatus,
      acknowledgedBy: r.acknowledged_by ? String(r.acknowledged_by) : null,
      acknowledgedAt: r.acknowledged_at ? String(r.acknowledged_at) : null,
      acknowledgementNote: String(r.acknowledgement_note ?? ''),
      actionStatus: String(r.action_status) as ActionStatus,
      actionReportedBy: r.action_reported_by ? String(r.action_reported_by) : null,
      actionReportedAt: r.action_reported_at ? String(r.action_reported_at) : null,
      actionNote: String(r.action_note ?? ''),
      verificationStatus: String(r.verification_status) as VerificationStatus,
      verifiedBy: r.verified_by ? String(r.verified_by) : null,
      verifiedAt: r.verified_at ? String(r.verified_at) : null,
      verificationMethod: r.verification_method ? (String(r.verification_method) as SmartAlertRecord['verificationMethod']) : null,
      verificationNote: String(r.verification_note ?? ''),
      escalatedAt: r.escalated_at ? String(r.escalated_at) : null,
      escalationReason: r.escalation_reason ? String(r.escalation_reason) : null,
      resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
      dataSource: String(r.data_source) as DataSource,
      estimatedSavings: safeJsonParse<SmartAlertSavings>(String(r.estimated_savings), this.computeSavings(1, 'kWh', 'simulation', false, false, this.getSettings())),
      workflowStep: Number(r.workflow_step),
      history: safeJsonParse<SmartAlertTimelineEntry[]>(String(r.history_json), []),
      duplicateSuppressedCount: Number(r.duplicate_suppressed_count),
      lastSeenAt: String(r.last_seen_at),
      updatedAt: String(r.updated_at),
    };
  }

  getAlertById(alertId: string, viewerId?: string | null): SmartAlertRecord | null {
    const row = this.db.prepare('SELECT * FROM smart_alerts WHERE alert_id = ?').get(alertId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const allRaw = this.getAllRawRecipients();
    const viewer = this.resolveRawRecipient(viewerId);
    const rawById = new Map(allRaw.map((u) => [u.id, u]));
    return this.mapAlertForViewer(row, viewer, rawById, this.buildStudentIndexMap(allRaw));
  }

  getActiveAlertCount(): number {
    const row = this.db.prepare(`SELECT COUNT(*) as c FROM smart_alerts WHERE status != 'resolved'`).get() as { c: number };
    return Number(row.c);
  }

  getAutomationEvents(limit = 60): AutomationSimulationEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM automation_simulation_logs ORDER BY timestamp DESC, id DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      timestamp: String(r.timestamp),
      zoneId: String(r.zone_id) as ZoneId,
      roomId: String(r.room_id),
      roomLabel: String(r.room_label),
      deviceId: String(r.device_id),
      deviceName: String(r.device_name),
      resourceType: String(r.resource_type) as ResourceType,
      previousState: String(r.previous_state) === 'ON' ? 'ON' : 'OFF',
      newState: String(r.new_state) === 'ON' ? 'ON' : 'OFF',
      mode: 'automation_simulation',
      triggeredBy: String(r.triggered_by),
      triggeredByRole: String(r.triggered_by_role) as AlertRole,
      linkedAlertId: r.linked_alert_id ? String(r.linked_alert_id) : null,
      estimatedHourlyReduction: Number(r.estimated_hourly_reduction),
      unit: String(r.unit) === 'L' ? 'L' : 'kWh',
      simulatedSavingsAmount: Number(r.simulated_savings_amount),
      simulatedCostSavings: Number(r.simulated_cost_savings),
      dataSource: 'simulation',
      physicalActuationOccurred: false,
      note: String(r.note),
    }));
  }

  getAllAlertsForExport(viewerId?: string | null): SmartAlertRecord[] {
    const allRaw = this.getAllRawRecipients();
    const viewer = this.resolveRawRecipient(viewerId);
    const rawById = new Map(allRaw.map((u) => [u.id, u]));
    const studentIdxMap = this.buildStudentIndexMap(allRaw);
    const rows = this.db.prepare('SELECT * FROM smart_alerts ORDER BY timestamp DESC LIMIT 500').all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAlertForViewer(r, viewer, rawById, studentIdxMap));
  }

  getDashboardPayload(params: {
    viewerId?: string | null;
    latestByZone: Record<ZoneId, SensorReading | null>;
    simulationClock: string;
    operatingMode: 'OFFLINE LOCAL MODE' | 'ONLINE SYNC AVAILABLE';
  }): SmartAlertDashboardPayload {
    const allRaw = this.getAllRawRecipients();
    const viewerRaw = this.resolveRawRecipient(params.viewerId);
    const rawById = new Map(allRaw.map((u) => [u.id, u]));
    const studentIdxMap = this.buildStudentIndexMap(allRaw);
    const viewer = this.projectRecipientForViewer(viewerRaw, viewerRaw, studentIdxMap);
    const settings = this.getSettings();
    const routingRules = this.getRoutingRules();
    const devices = this.getDevices();

    const alertRows = this.db
      .prepare('SELECT * FROM smart_alerts ORDER BY updated_at DESC, timestamp DESC LIMIT 200')
      .all() as Array<Record<string, unknown>>;
    const allAlerts = alertRows.map((r) => this.mapAlertForViewer(r, viewerRaw, rawById, studentIdxMap));
    const activeAlerts = allAlerts.filter((a) => a.status !== 'resolved');
    const historyAlerts = allAlerts;

    const mapDeliveries = (rows: Array<Record<string, unknown>>): AlertDeliveryRecord[] =>
      rows.map((d) => {
        const recRole = String(d.recipient_role) as AlertRole;
        const recId = String(d.recipient_id);
        const target = rawById.get(recId);
        const label =
          recRole === 'student' && recId !== viewerRaw.id
            ? target
              ? this.anonymizeStudentLabel(target, studentIdxMap.get(target.id) ?? 1)
              : 'Nearby Student (Identity Protected)'
            : target
              ? target.fullName
              : String(d.recipient_label);
        return {
          id: String(d.id),
          alertId: String(d.alert_id),
          alertTitle: String(d.alert_title ?? 'ECONEX Alert'),
          alertSeverity: (String(d.alert_severity ?? 'moderate') as SeverityLevel),
          alertStatus: (String(d.alert_status ?? 'new') as SmartAlertStatus),
          zoneId: String(d.zone_id ?? 'classroom') as ZoneId,
          roomLabel: String(d.room_label ?? ''),
          recipientId: recRole === 'student' && recId !== viewerRaw.id && viewerRaw.role !== 'administrator' ? 'student-redacted' : recId,
          recipientRole: recRole,
          recipientLabel: label,
          channel: String(d.channel) as DeliveryChannel,
          status: String(d.status) as DeliveryStatus,
          message: String(d.message),
          readAt: d.read_at ? String(d.read_at) : null,
          createdAt: String(d.created_at),
          deliveredAt: d.delivered_at ? String(d.delivered_at) : null,
          attempts: Number(d.attempts),
          note: d.note ? String(d.note) : null,
          dataSource: String(d.data_source ?? 'simulation') as DataSource,
        };
      });

    const myDeliveryRows = this.db
      .prepare(`
        SELECT d.*, a.title as alert_title, a.severity as alert_severity, a.status as alert_status,
               a.zone_id as zone_id, a.room_label as room_label
        FROM alert_deliveries d
        JOIN smart_alerts a ON a.alert_id = d.alert_id
        WHERE d.recipient_id = ?
        ORDER BY d.created_at DESC, d.id DESC
        LIMIT 80
      `)
      .all(viewerRaw.id) as Array<Record<string, unknown>>;
    const myNotifications = mapDeliveries(myDeliveryRows);

    const queuedRows = this.db
      .prepare(`
        SELECT d.*, a.title as alert_title, a.severity as alert_severity, a.status as alert_status,
               a.zone_id as zone_id, a.room_label as room_label
        FROM alert_deliveries d
        JOIN smart_alerts a ON a.alert_id = d.alert_id
        WHERE d.status = 'queued_offline'
        ORDER BY d.created_at DESC
        LIMIT 100
      `)
      .all() as Array<Record<string, unknown>>;
    const allQueuedDeliveries = mapDeliveries(queuedRows);
    const unreadCount = myNotifications.filter(
      (n) => !n.readAt && (n.status === 'delivered_in_app' || n.status === 'delivered_browser'),
    ).length;

    // Build role-based switcher options (students shown generically as self-test profiles without leaking peer contacts)
    const profiles = allRaw.map((r) => ({
      id: r.id,
      switcherLabel:
        r.role === 'student'
          ? `Student Demo #${studentIdxMap.get(r.id)} (${r.floor})`
          : r.fullName,
      role: r.role,
      roleLabel: ROLE_LABELS[r.role],
      scopeHint:
        r.assignedZones.length === 5
          ? 'All 5 zones'
          : r.assignedZones.map((z) => ZONE_ROOM_MAP[z].roomId).join(', ') || 'Unassigned',
    }));

    // Build recipients view: students never receive peer student PII
    const recipients = allRaw
      .filter((r) => {
        if (viewerRaw.role === 'administrator') return true;
        if (r.role !== 'student') return true;
        return r.id === viewerRaw.id;
      })
      .map((r) => this.projectRecipientForViewer(r, viewerRaw, studentIdxMap));

    // Assigned zones summary
    const assignedZones: SmartAlertZoneAssignment[] = CAMPUS_ZONES.map((z) => {
      const room = ZONE_ROOM_MAP[z.zoneId];
      const zoneRules = routingRules.filter((rl) => rl.zoneId === z.zoneId && rl.enabled);
      const roleSet = new Set<AlertRole>();
      for (const rl of zoneRules) {
        for (const t of rl.targetRoles) roleSet.add(t);
      }
      const zoneRecipients: AlertAssignedRecipient[] = allRaw
        .filter((u) => u.assignedZones.includes(z.zoneId) || u.nearbyZone === z.zoneId)
        .map((u) => {
          const proj = this.projectRecipientForViewer(u, viewerRaw, studentIdxMap);
          return {
            recipientId: u.role === 'student' && u.id !== viewerRaw.id && viewerRaw.role !== 'administrator' ? 'student-redacted' : u.id,
            role: u.role,
            roleLabel: ROLE_LABELS[u.role],
            label: `${proj.displayName}${u.available ? '' : ' [Unavailable]'}`,
            isPrivateRedacted: proj.isPrivateRedacted,
          };
        });
      return {
        zoneId: z.zoneId,
        zoneCode: z.code,
        zoneName: z.name,
        roomId: room.roomId,
        roomLabel: room.roomLabel,
        wing: z.wing,
        sensorId: z.sensorId,
        viewerAssigned: viewerRaw.assignedZones.includes(z.zoneId),
        viewerNearby: viewerRaw.nearbyZone === z.zoneId,
        activeAlertCount: activeAlerts.filter((a) => a.zoneId === z.zoneId).length,
        activeDevicesOnCount: devices.filter((d) => d.zoneId === z.zoneId && d.status === 'ON').length,
        latestReading: params.latestByZone[z.zoneId],
        recipients: zoneRecipients,
        routingRoles: Array.from(roleSet),
      };
    });

    // Build Recommendation Mode items from active alerts + ON controllable devices during occupancy = 0
    const devMap = new Map(devices.map((d) => [d.deviceId, d]));
    const recommendations: ActionRecommendationItem[] = activeAlerts.map((a) => {
      const firstControllable = a.deviceIds
        .map((id) => devMap.get(id))
        .find((d): d is VirtualDeviceState => Boolean(d && !d.isProtected && d.status === 'ON'));
      return {
        id: `rec_${a.alertId}`,
        zoneId: a.zoneId,
        zoneName: a.zoneName,
        roomId: a.roomId,
        roomLabel: a.roomLabel,
        resourceType: a.resourceType,
        severity: a.severity,
        title: a.title,
        reason: a.detectionReason,
        recommendedAction: a.recommendedAction,
        anomalyScore: a.anomalyScore,
        linkedAlertId: a.alertId,
        targetDeviceId: firstControllable?.deviceId ?? null,
        targetDeviceName: firstControllable?.deviceName ?? null,
        canSimulateOff: Boolean(firstControllable),
        estimatedHourlySaving: a.estimatedSavings.hourlyReduction,
        unit: a.unit,
        dataSource: a.dataSource,
      };
    });

    // Separate savings totals strictly into estimated, simulated, and measured
    const emptyBucket = (): SavingsBucketTotals => ({ electricityKwh: 0, waterLitres: 0, costAmount: 0, co2Kg: 0, alertCount: 0 });
    const savingsSummary = { estimated: emptyBucket(), simulated: emptyBucket(), measured: emptyBucket() };
    for (const a of allAlerts) {
      const s = a.estimatedSavings;
      const bucket = savingsSummary[s.classification];
      if (s.unit === 'kWh') bucket.electricityKwh = round2(bucket.electricityKwh + s.amount);
      else bucket.waterLitres = round2(bucket.waterLitres + s.amount);
      bucket.costAmount = round2(bucket.costAmount + s.costAmount);
      bucket.co2Kg = round2(bucket.co2Kg + s.co2Kg);
      bucket.alertCount += 1;
    }

    const duplicatesSuppressed = allAlerts.reduce((sum, a) => sum + a.duplicateSuppressedCount, 0);
    const cooldownSuppressed = Number(this.campusDb.getState('smart_alert_cooldown_suppressed') ?? '0') || 0;

    return {
      viewer,
      profiles,
      activeAlerts,
      historyAlerts,
      myNotifications,
      allQueuedDeliveries,
      unreadCount,
      queuedDeliveryCount: allQueuedDeliveries.length,
      assignedZones,
      devices,
      recommendations,
      automationEvents: this.getAutomationEvents(60),
      recipients,
      routingRules,
      settings,
      savingsSummary,
      workflowMetrics: {
        totalGenerated: allAlerts.length,
        activeCount: activeAlerts.length,
        escalatedCount: activeAlerts.filter((a) => a.status === 'escalated').length,
        resolvedCount: allAlerts.filter((a) => a.status === 'resolved').length,
        duplicatesSuppressed,
        cooldownSuppressed,
        noRecipientCount: allAlerts.filter((a) => Boolean(a.noRecipientWarning)).length,
      },
      simulationClock: params.simulationClock,
      operatingMode: params.operatingMode,
      privacyNotice:
        'Student privacy is enforced server-side: personal student names, emails, phone numbers, and ID codes are redacted from peer, faculty, maintenance, and broadcast views.',
    };
  }
}
