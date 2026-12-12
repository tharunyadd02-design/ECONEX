import type {
  ActuatorCommandRecord,
  ActuatorCommandValue,
  ActuatorKind,
  ActionCentreMode,
  AlertRole,
  AnomalyDisposition,
  AnomalyEvent,
  AutomationSimulationEvent,
  CampusStateSnapshot,
  ConservationAnalyticsSummary,
  ControlOperatingMode,
  CsvImportPreviewResponse,
  DataMiningResponse,
  DataSource,
  DayType,
  EarlyWarning,
  LeakageInvestigation,
  LeakageStatus,
  ModelEvaluationReport,
  ModelMetadataRecord,
  PredictionPoint,
  RedistributionPlan,
  ResourceControlAuthStatus,
  ResourceControlSnapshot,
  ResourceControlZoneState,
  ResourceType,
  RestorePolicy,
  SavedDecisionScenario,
  SensorConfig,
  SmartAlertDashboardPayload,
  SmartAlertRecord,
  SmartAlertScenarioResult,
  SmartAlertSettings,
  SustainabilityResponse,
  SyncStatusResponse,
  VirtualDeviceState,
  WhatIfInput,
  WhatIfResult,
  ZoneId,
} from '../../shared/types.ts';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(message);
  }
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new Error('Backend API unavailable (received non-JSON response).');
  }
  return (await res.json()) as T;
}

export interface TimelinePoint {
  timestamp: string;
  label: string;
  electricityKwh: number;
  expectedElectricityKwh: number;
  waterLitres: number;
  expectedWaterLitres: number;
  occupancy: number;
  hasElectricityAnomaly: boolean;
  hasWaterAnomaly: boolean;
  dataSource: string;
}

export interface ForecastPayload {
  forecast: {
    zoneId: ZoneId;
    zoneName: string;
    resourceType: ResourceType;
    unit: 'kWh' | 'L';
    horizonHours: 1 | 6 | 24;
    modelType: string;
    trainingSamples: number;
    holdoutMae: number | null;
    holdoutRmse: number | null;
    points: PredictionPoint[];
    earlyWarnings: EarlyWarning[];
  };
  campusWarnings: EarlyWarning[];
}

export interface ReportSummaryPayload {
  generatedAt: string;
  period: 'daily' | 'weekly' | 'monthly' | 'all';
  windowStart: string;
  windowEnd: string;
  provenance: {
    simulated: number;
    imported: number;
    measured: number;
  };
  totals: {
    readings: number;
    electricityKwh: number;
    waterLitres: number;
    anomalies: number;
    leakageCases: number;
    estimatedExcessKwh: number;
    estimatedExcessWaterLitres: number;
  };
  zoneSummary: Array<{
    zoneId: ZoneId;
    zoneCode: string;
    zoneName: string;
    readingCount: number;
    totalElectricityKwh: number;
    totalWaterLitres: number;
    kwhPerOccupant: number | null;
    litresPerOccupant: number | null;
    anomalyCount: number;
    greenScore: number;
  }>;
  topAnomalies: AnomalyEvent[];
  leakages: LeakageInvestigation[];
  models: ModelMetadataRecord[];
  evaluation: ModelEvaluationReport;
  sustainability: SustainabilityResponse;
  earlyWarnings: EarlyWarning[];
  conservationAnalytics?: ConservationAnalyticsSummary;
  provenanceNotice: string;
}

export const api = {
  getState: () => requestJson<CampusStateSnapshot>('/api/state'),

  getTimeline: (zoneId: ZoneId | 'all', limit = 48) =>
    requestJson<{ zoneId: ZoneId | 'all'; timeline: TimelinePoint[] }>(
      `/api/readings?zoneId=${encodeURIComponent(zoneId)}&withBaseline=true&limit=${limit}`,
    ),

  stepSimulation: (steps = 1) =>
    requestJson<{ addedCount: number; snapshot: CampusStateSnapshot }>('/api/simulation/step', {
      method: 'POST',
      body: JSON.stringify({ steps }),
    }),

  updateSimulationConfig: (payload: {
    autoRunning?: boolean;
    speedMultiplier?: number;
    samplingIntervalMinutes?: number;
    dayTypeOverride?: DayType | 'auto';
  }) =>
    requestJson<CampusStateSnapshot>('/api/simulation/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  triggerScenario: (preset: string, advanceHours = 3) =>
    requestJson<{ message: string; readingsAdded: number; snapshot: CampusStateSnapshot }>(
      '/api/simulation/scenario',
      {
        method: 'POST',
        body: JSON.stringify({ preset, advanceHours }),
      },
    ),

  reseed: (seed: number, hours = 168, includeDemoFaults = true) =>
    requestJson<{ seed: number; hours: number; snapshot: CampusStateSnapshot }>('/api/simulation/reseed', {
      method: 'POST',
      body: JSON.stringify({ seed, hours, includeDemoFaults }),
    }),

  bulkSensors: (action: 'start_all' | 'pause_all' | 'reset_all' | 'clear_faults') =>
    requestJson<{ sensors: SensorConfig[]; snapshot: CampusStateSnapshot }>('/api/sensors/bulk', {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  updateSensor: (zoneId: ZoneId, patch: Partial<SensorConfig>) =>
    requestJson<{ sensor: SensorConfig; snapshot: CampusStateSnapshot }>(`/api/sensors/${zoneId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  resetSensor: (zoneId: ZoneId) =>
    requestJson<{ sensor: SensorConfig; snapshot: CampusStateSnapshot }>(`/api/sensors/${zoneId}/reset`, {
      method: 'POST',
    }),

  emitSingleSensor: (zoneId: ZoneId) =>
    requestJson<{ snapshot: CampusStateSnapshot }>(`/api/sensors/${zoneId}/emit`, {
      method: 'POST',
    }),

  getAnomalies: (params: {
    zoneId?: string;
    resourceType?: string;
    severity?: string;
    fingerprint?: string;
    disposition?: string;
  }) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v && v !== 'all') q.set(k, v);
    }
    return requestJson<{ count: number; models: ModelMetadataRecord[]; anomalies: AnomalyEvent[] }>(
      `/api/anomalies?${q.toString()}`,
    );
  },

  updateAnomaly: (id: string, disposition: AnomalyDisposition, analystNote: string) =>
    requestJson<{ ok: boolean }>(`/api/anomalies/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ disposition, analystNote }),
    }),

  retrainModels: () =>
    requestJson<{ models: ModelMetadataRecord[]; anomalyCount: number; snapshot: CampusStateSnapshot }>(
      '/api/ml/retrain',
      { method: 'POST' },
    ),

  getModels: () =>
    requestJson<{ models: ModelMetadataRecord[]; artifacts: string[]; lastEvaluation: ModelEvaluationReport | null }>(
      '/api/ml/models',
    ),

  evaluateModels: (seed = 9091) =>
    requestJson<ModelEvaluationReport>('/api/ml/evaluate', {
      method: 'POST',
      body: JSON.stringify({ seed }),
    }),

  getPredictions: (zoneId: ZoneId, resourceType: ResourceType, horizon: 1 | 6 | 24) =>
    requestJson<ForecastPayload>(
      `/api/predictions?zoneId=${encodeURIComponent(zoneId)}&resourceType=${encodeURIComponent(resourceType)}&horizon=${horizon}`,
    ),

  getLeakages: () =>
    requestJson<{
      investigations: LeakageInvestigation[];
      latestWaterByZone: Record<ZoneId, number>;
      sharedTrunkTotalLph: number;
    }>('/api/leakages'),

  scanLeakages: () =>
    requestJson<{ scannedReadings: number; investigations: LeakageInvestigation[] }>('/api/leakages/scan', {
      method: 'POST',
    }),

  updateLeakage: (id: string, status: LeakageStatus, analystNote: string) =>
    requestJson<{ ok: boolean }>(`/api/leakages/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, analystNote }),
    }),

  getMining: (params: {
    granularity: 'hourly' | 'daily' | 'weekly';
    zoneId: ZoneId | 'all';
    dayType: DayType | 'all';
    dataSource: DataSource | 'all';
    resourceType: ResourceType;
  }) => {
    const q = new URLSearchParams(params);
    return requestJson<DataMiningResponse>(`/api/mining?${q.toString()}`);
  },

  runMiningAudit: () => requestJson<{ quality: DataMiningResponse['quality'] }>('/api/mining/run', { method: 'POST' }),

  runWhatIf: (input: WhatIfInput) =>
    requestJson<WhatIfResult>('/api/decision/what-if', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getSavedScenarios: () => requestJson<{ scenarios: SavedDecisionScenario[] }>('/api/decision/scenarios'),

  saveScenario: (input: WhatIfInput) =>
    requestJson<{ saved: SavedDecisionScenario; scenarios: SavedDecisionScenario[] }>('/api/decision/scenarios', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getRedistribution: (electricityRate = 0.14) =>
    requestJson<RedistributionPlan>(`/api/decision/redistribution?electricityRate=${electricityRate}`),

  getSustainability: () => requestJson<SustainabilityResponse>('/api/sustainability'),

  previewCsvImport: (csvText: string, dataSource: 'imported' | 'measured') =>
    requestJson<CsvImportPreviewResponse>('/api/import/preview', {
      method: 'POST',
      body: JSON.stringify({ csvText, dataSource }),
    }),

  commitCsvImport: (csvText: string, dataSource: 'imported' | 'measured', retrainAfter: boolean) =>
    requestJson<{
      inserted: number;
      duplicatesSkipped: number;
      invalidRejected: number;
      retrained: boolean;
      snapshot: CampusStateSnapshot;
    }>('/api/import/commit', {
      method: 'POST',
      body: JSON.stringify({ csvText, dataSource, retrainAfter }),
    }),

  getReportSummary: (period: 'daily' | 'weekly' | 'monthly' | 'all') =>
    requestJson<ReportSummaryPayload>(`/api/reports/summary?period=${period}`),

  getSyncStatus: () => requestJson<SyncStatusResponse>('/api/sync/status'),

  checkSync: () => requestJson<{ status: SyncStatusResponse }>('/api/sync/check', { method: 'POST' }),

  queueSync: () => requestJson<{ queued: number; status: SyncStatusResponse }>('/api/sync/queue', { method: 'POST' }),

  runSync: () =>
    requestJson<{ result: { synced: number; failed: number; message: string }; status: SyncStatusResponse }>(
      '/api/sync/run',
      { method: 'POST' },
    ),

  fetchTextFile: async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch ${url}`);
    return res.text();
  },

  // ECONEX Smart Alert & Action Network
  getAlertDashboard: (viewerId: string) =>
    requestJson<SmartAlertDashboardPayload>('/api/alerts/dashboard', {
      headers: { 'X-Econex-Viewer-Id': viewerId },
    }),

  evaluateAlerts: (viewerId: string) =>
    requestJson<{
      outcome: {
        createdAlertIds: string[];
        duplicateSuppressedIds: string[];
        cooldownSuppressedKeys: string[];
        escalatedAlertIds: string[];
        autoVerifiedAlertIds: string[];
      };
      dashboard: SmartAlertDashboardPayload;
      snapshot: CampusStateSnapshot;
    }>('/api/alerts/evaluate', {
      method: 'POST',
      headers: { 'X-Econex-Viewer-Id': viewerId },
    }),

  escalateAlerts: (viewerId: string, forceImmediate = false) =>
    requestJson<{
      escalatedAlertIds: string[];
      dashboard: SmartAlertDashboardPayload;
      snapshot: CampusStateSnapshot;
    }>('/api/alerts/escalate', {
      method: 'POST',
      headers: { 'X-Econex-Viewer-Id': viewerId },
      body: JSON.stringify({ forceImmediate }),
    }),

  acknowledgeAlert: (viewerId: string, alertId: string, note: string) =>
    requestJson<{ alert: SmartAlertRecord; dashboard: SmartAlertDashboardPayload; snapshot: CampusStateSnapshot }>(
      `/api/alerts/${encodeURIComponent(alertId)}/acknowledge`,
      {
        method: 'POST',
        headers: { 'X-Econex-Viewer-Id': viewerId },
        body: JSON.stringify({ note }),
      },
    ),

  reportAlertAction: (viewerId: string, alertId: string, note: string, markDevicesOff: boolean) =>
    requestJson<{ alert: SmartAlertRecord; dashboard: SmartAlertDashboardPayload; snapshot: CampusStateSnapshot }>(
      `/api/alerts/${encodeURIComponent(alertId)}/action`,
      {
        method: 'POST',
        headers: { 'X-Econex-Viewer-Id': viewerId },
        body: JSON.stringify({ note, markDevicesOff }),
      },
    ),

  verifyAlert: (viewerId: string, alertId: string, mode: 'sensor' | 'manual', note: string, autoResolve: boolean) =>
    requestJson<{
      alert: SmartAlertRecord;
      verified: boolean;
      message: string;
      dashboard: SmartAlertDashboardPayload;
      snapshot: CampusStateSnapshot;
    }>(`/api/alerts/${encodeURIComponent(alertId)}/verify`, {
      method: 'POST',
      headers: { 'X-Econex-Viewer-Id': viewerId },
      body: JSON.stringify({ mode, note, autoResolve }),
    }),

  resolveAlert: (viewerId: string, alertId: string, note: string) =>
    requestJson<{ alert: SmartAlertRecord; dashboard: SmartAlertDashboardPayload; snapshot: CampusStateSnapshot }>(
      `/api/alerts/${encodeURIComponent(alertId)}/resolve`,
      {
        method: 'POST',
        headers: { 'X-Econex-Viewer-Id': viewerId },
        body: JSON.stringify({ note }),
      },
    ),

  recordBrowserDelivery: (viewerId: string, alertId: string, shown: boolean) =>
    requestJson<{ ok: boolean }>(`/api/alerts/${encodeURIComponent(alertId)}/browser-delivery`, {
      method: 'POST',
      headers: { 'X-Econex-Viewer-Id': viewerId },
      body: JSON.stringify({ shown }),
    }),

  markNotificationRead: (viewerId: string, deliveryId: string) =>
    requestJson<{ dashboard: SmartAlertDashboardPayload }>(
      `/api/notifications/${encodeURIComponent(deliveryId)}/read`,
      {
        method: 'POST',
        headers: { 'X-Econex-Viewer-Id': viewerId },
      },
    ),

  markAllNotificationsRead: (viewerId: string) =>
    requestJson<{ updated: number; dashboard: SmartAlertDashboardPayload }>('/api/notifications/read-all', {
      method: 'POST',
      headers: { 'X-Econex-Viewer-Id': viewerId },
    }),

  flushNotificationQueue: (viewerId: string, disableOfflineMode = false) =>
    requestJson<{ deliveredCount: number; remainingCount: number; dashboard: SmartAlertDashboardPayload }>(
      '/api/notifications/flush-queue',
      {
        method: 'POST',
        headers: { 'X-Econex-Viewer-Id': viewerId },
        body: JSON.stringify({ disableOfflineMode }),
      },
    ),

  updateAlertSettings: (viewerId: string, patch: Partial<SmartAlertSettings>) =>
    requestJson<{ settings: SmartAlertSettings; dashboard: SmartAlertDashboardPayload }>('/api/alerts/settings', {
      method: 'PATCH',
      headers: { 'X-Econex-Viewer-Id': viewerId },
      body: JSON.stringify(patch),
    }),

  updateRoutingRule: (
    viewerId: string,
    ruleId: string,
    patch: { enabled?: boolean; targetRoles?: AlertRole[]; escalationRoles?: AlertRole[] },
  ) =>
    requestJson<{ dashboard: SmartAlertDashboardPayload }>(`/api/alerts/routing-rules/${encodeURIComponent(ruleId)}`, {
      method: 'PATCH',
      headers: { 'X-Econex-Viewer-Id': viewerId },
      body: JSON.stringify(patch),
    }),

  addAlertRecipient: (
    viewerId: string,
    payload: {
      fullName: string;
      role: AlertRole;
      building: string;
      floor: string;
      assignedZones: ZoneId[];
      responsibility: string;
      privateEmail: string;
      privatePhone: string;
    },
  ) =>
    requestJson<{ dashboard: SmartAlertDashboardPayload }>('/api/alerts/recipients', {
      method: 'POST',
      headers: { 'X-Econex-Viewer-Id': viewerId },
      body: JSON.stringify(payload),
    }),

  updateAlertRecipient: (
    viewerId: string,
    recipientId: string,
    patch: { available?: boolean; assignedZones?: ZoneId[]; nearbyZone?: ZoneId | null },
  ) =>
    requestJson<{ dashboard: SmartAlertDashboardPayload }>(`/api/alerts/recipients/${encodeURIComponent(recipientId)}`, {
      method: 'PATCH',
      headers: { 'X-Econex-Viewer-Id': viewerId },
      body: JSON.stringify(patch),
    }),

  restoreAllRecipients: (viewerId: string) =>
    requestJson<{ dashboard: SmartAlertDashboardPayload }>('/api/alerts/recipients/restore-all', {
      method: 'POST',
      headers: { 'X-Econex-Viewer-Id': viewerId },
    }),

  setActionCentreMode: (viewerId: string, mode: ActionCentreMode) =>
    requestJson<{ settings: SmartAlertSettings; dashboard: SmartAlertDashboardPayload }>('/api/action-centre/mode', {
      method: 'POST',
      headers: { 'X-Econex-Viewer-Id': viewerId },
      body: JSON.stringify({ mode }),
    }),

  simulateVirtualDevice: (
    viewerId: string,
    deviceId: string,
    targetState: 'ON' | 'OFF',
    linkedAlertId?: string | null,
    note?: string,
  ) =>
    requestJson<{
      event: AutomationSimulationEvent;
      device: VirtualDeviceState;
      updatedAlertId: string | null;
      dashboard: SmartAlertDashboardPayload;
      snapshot: CampusStateSnapshot;
    }>(`/api/action-centre/devices/${encodeURIComponent(deviceId)}/simulate`, {
      method: 'POST',
      headers: { 'X-Econex-Viewer-Id': viewerId },
      body: JSON.stringify({ targetState, linkedAlertId, targetHardware: 'virtual', note }),
    }),

  runAlertScenario: (viewerId: string, scenarioId: string) =>
    requestJson<SmartAlertScenarioResult>('/api/alerts/scenarios/run', {
      method: 'POST',
      headers: { 'X-Econex-Viewer-Id': viewerId },
      body: JSON.stringify({ scenarioId }),
    }),

  // ── Intelligent Resource Control (in-memory Bearer token only) ─────────────

  getResourceControlState: (token: string | null, period: 'daily' | 'weekly' | 'monthly' | 'all' = 'all') =>
    requestJson<ResourceControlSnapshot>(`/api/resource-control/state?period=${encodeURIComponent(period)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }),

  getConservationAnalytics: (period: 'daily' | 'weekly' | 'monthly' | 'all' = 'all') =>
    requestJson<ConservationAnalyticsSummary>(`/api/resource-control/analytics?period=${encodeURIComponent(period)}`),

  setupResourceControlAdmin: (passcode: string, actorLabel = 'Campus Administrator') =>
    requestJson<{ token: string; expiresAt: string; actorLabel: string; status: ResourceControlAuthStatus }>(
      '/api/resource-control/auth/setup',
      {
        method: 'POST',
        body: JSON.stringify({ passcode, actorLabel }),
      },
    ),

  loginResourceControlAdmin: (passcode: string, actorLabel = 'Campus Administrator') =>
    requestJson<{ token: string; expiresAt: string; actorLabel: string; status: ResourceControlAuthStatus }>(
      '/api/resource-control/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ passcode, actorLabel }),
      },
    ),

  logoutResourceControlAdmin: (token: string | null) =>
    requestJson<{ status: ResourceControlAuthStatus }>('/api/resource-control/auth/logout', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }),

  setResourceControlMaster: (
    token: string,
    payload: { masterAutomationEnabled?: boolean; operatingMode?: ControlOperatingMode; emergency?: boolean },
  ) =>
    requestJson<{ warning: string | null; snapshot: ResourceControlSnapshot }>('/api/resource-control/master', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    }),

  updateResourceZoneConfig: (
    token: string,
    zoneId: ZoneId,
    patch: Partial<{
      autoElectricityEnabled: boolean;
      autoWaterEnabled: boolean;
      authorizedElecOverride: boolean;
      authorizedWaterUse: boolean;
      elecMinThresholdKwh: number;
      elecGraceSeconds: number;
      restorePolicy: RestorePolicy;
      waterLeakThresholdLpm: number;
      waterGraceSeconds: number;
      safeLightState: 'ON' | 'OFF';
      safeFanState: 'ON' | 'OFF';
      safeValveState: 'OPEN' | 'CLOSED';
    }>,
  ) =>
    requestJson<{ zone: ResourceControlZoneState; snapshot: ResourceControlSnapshot }>(
      `/api/resource-control/zones/${encodeURIComponent(zoneId)}/config`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify(patch),
      },
    ),

  sendActuatorCommand: async (
    token: string,
    zoneId: ZoneId,
    payload: { actuator: ActuatorKind; command: ActuatorCommandValue; initiatedBy?: 'MANUAL' | 'EMERGENCY'; reason?: string },
  ): Promise<{
    ok: boolean;
    message?: string;
    error?: string;
    command?: ActuatorCommandRecord;
    snapshot?: ResourceControlSnapshot;
  }> => {
    const res = await fetch(`/api/resource-control/zones/${encodeURIComponent(zoneId)}/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      error?: string;
      command?: ActuatorCommandRecord;
      snapshot?: ResourceControlSnapshot;
    };
    if (!res.ok) {
      return {
        ok: false,
        error: data.error || `Command rejected (${res.status}). Confirmed actuator state was not changed.`,
        command: data.command,
        snapshot: data.snapshot,
      };
    }
    return {
      ok: true,
      message: data.message,
      command: data.command,
      snapshot: data.snapshot,
    };
  },

  releaseActuatorOverride: (token: string, zoneId: ZoneId, actuator: ActuatorKind | 'all') =>
    requestJson<{ zone: ResourceControlZoneState; snapshot: ResourceControlSnapshot }>(
      `/api/resource-control/zones/${encodeURIComponent(zoneId)}/release-override`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ actuator }),
      },
    ),

  evaluateResourceControl: (
    token: string,
    zones?: Array<{
      zoneId: ZoneId;
      occupancy: number | null;
      electricityKwh: number | null;
      waterFlowLpm: number | null;
      sourceLabel?: string | null;
      recordedAt?: string | null;
    }>,
  ) =>
    requestJson<{ evaluatedZones: number; warning: string | null; snapshot: ResourceControlSnapshot }>(
      '/api/resource-control/evaluate',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify(zones ? { zones } : {}),
      },
    ),

  resolveResourceControlAlert: (token: string, alertId: string) =>
    requestJson<{ snapshot: ResourceControlSnapshot }>(
      `/api/resource-control/alerts/${encodeURIComponent(alertId)}/resolve`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      },
    ),
};
