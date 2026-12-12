export type ZoneId = 'classroom' | 'lab' | 'washroom' | 'seminar' | 'canteen';

export type DayType = 'weekday' | 'weekend' | 'holiday';

export type ResourceType = 'electricity' | 'water';

export type DataSource = 'simulation' | 'imported' | 'measured';

export type SensorStatus = 'running' | 'paused';

export type OperatingStatus = 'operating' | 'standby' | 'closed' | 'event';

export type SeverityLevel = 'moderate' | 'high' | 'critical';

export type AnomalyDisposition = 'open' | 'reviewed' | 'inspection_flagged' | 'dismissed_expected';

export type LeakageStatus = 'open' | 'inspection_scheduled' | 'resolved';

export type ScenarioFaultType =
  | 'none'
  | 'empty_room_hvac'
  | 'equipment_surge'
  | 'overnight_workstations'
  | 'compute_spike'
  | 'slow_drip_leak'
  | 'night_leak'
  | 'continuous_leak'
  | 'pipe_burst_leak'
  | 'shared_pipeline_leak'
  | 'valve_drip_leak'
  | 'exhaust_left_on'
  | 'kitchen_equipment_left_on'
  | 'unscheduled_event_load';

export type WasteFingerprint =
  | 'Empty-Room Electricity Waste'
  | 'Off-Hours Phantom Load'
  | 'Night-Time Water Waste'
  | 'Possible Pipe Leakage'
  | 'Shared-Pipeline Water Anomaly'
  | 'Repeated High Consumption'
  | 'Elevated Peak Demand'
  | 'Unusual Operating-Hours Draw';

export interface CampusZoneMeta {
  zoneId: ZoneId;
  code: string;
  name: string;
  wing: string;
  sensorId: string;
  waterBranch: string;
  electricalFeeder: string;
  sharedWaterGroup: string | null;
  floorAreaSqm: number;
  maxCapacity: number;
  minElectricityPerOccupant: number;
  minWaterPerOccupant: number;
  description: string;
}

export interface SensorConfig {
  sensorId: string;
  zoneId: ZoneId;
  zoneName: string;
  zoneCode: string;
  status: SensorStatus;
  operatingStartHour: number;
  operatingEndHour: number;
  samplingIntervalMinutes: number;
  dayTypeOverride: DayType | 'auto';
  peakOccupancy: number;
  baseElectricityKwh: number;
  baseWaterLitres: number;
  activeFault: ScenarioFaultType;
  faultStartedAt: string | null;
  seed: number;
  scheduleSummary: string;
  updatedAt: string;
}

export interface SensorReading {
  id: string;
  sensorId: string;
  zoneId: ZoneId;
  timestamp: string;
  occupancy: number;
  electricityKwh: number;
  waterLitres: number;
  operatingStatus: OperatingStatus;
  dayType: DayType;
  operatingHours: string;
  sensorStatus: SensorStatus;
  dataSource: DataSource;
  scenarioLabel: string;
  isDuplicate: boolean;
  isOutlierFlag: boolean;
  qualityNote: string | null;
}

export interface AnomalyEvent {
  id: string;
  readingId: string;
  sensorId: string;
  zoneId: ZoneId;
  zoneName: string;
  resourceType: ResourceType;
  timestamp: string;
  observedValue: number;
  expectedValue: number;
  expectedStd: number;
  deviationPercent: number;
  anomalyScore: number;
  isAnomaly: boolean;
  severity: SeverityLevel;
  detectionMethod: 'isolation_forest' | 'preliminary_statistical_fallback';
  modelVersion: string;
  wasteFingerprint: WasteFingerprint;
  occupancy: number;
  operatingStatus: OperatingStatus;
  dayType: DayType;
  dataSource: DataSource;
  summary: string;
  evidence: string[];
  hypotheses: string[];
  recommendedAction: string;
  estimatedExcessValue: number;
  unit: 'kWh' | 'L';
  disposition: AnomalyDisposition;
  analystNote: string;
  detectedAt: string;
}

export interface PredictionPoint {
  id: string;
  zoneId: ZoneId;
  resourceType: ResourceType;
  timestamp: string;
  hourLabel: string;
  horizonStep: number;
  predictedValue: number;
  lowerBound: number;
  upperBound: number;
  actualValue: number | null;
  residual: number | null;
  dataKind: 'historical' | 'predicted';
  dataSource: DataSource | 'predicted';
  earlyWarning: boolean;
  warningReason: string | null;
  modelType: string;
}

export interface EarlyWarning {
  id: string;
  zoneId: ZoneId;
  zoneName: string;
  resourceType: ResourceType;
  timestamp: string;
  observedOrProjected: number;
  expectedPredicted: number;
  upperBound: number;
  zScore: number;
  unit: 'kWh' | 'L';
  classification: 'EARLY WARNING — NOT A CONFIRMED ANOMALY';
  reason: string;
  preventativeCheck: string;
}

export interface LeakageInvestigation {
  id: string;
  label: 'POSSIBLE LEAKAGE' | 'SIMULATED LEAKAGE SCENARIO';
  scope: 'zone' | 'shared_pipeline';
  waterBranch: string;
  affectedZones: ZoneId[];
  affectedZoneNames: string[];
  affectedSensors: string[];
  startTimestamp: string;
  endTimestamp: string;
  durationHours: number;
  observedTotalLitres: number;
  expectedTotalLitres: number;
  estimatedWastedLitres: number;
  peakFlowLitresPerHour: number;
  zeroOccupancyHours: number;
  offHoursCount: number;
  continuousStreakHours: number;
  confidenceLevel: 'low' | 'moderate' | 'high';
  confidenceScore: number;
  indicators: string[];
  evidence: string[];
  hypotheses: string[];
  recommendation: string;
  dataSource: DataSource;
  status: LeakageStatus;
  analystNote: string;
  updatedAt: string;
}

export interface ModelMetadataRecord {
  modelKey: string;
  resourceType: ResourceType;
  algorithm: 'isolation_forest' | 'preliminary_statistical_fallback';
  version: string;
  trainingSampleCount: number;
  anomalyCount: number;
  numTrees: number;
  subsampleSize: number;
  thresholdScore: number;
  contamination: number;
  features: string[];
  artifactPath: string;
  trainedAt: string;
  notes: string;
}

export interface EvaluationSampleResult {
  zoneId: ZoneId;
  timestamp: string;
  scenario: string;
  observedValue: number;
  expectedBaseline: number;
  anomalyScore: number;
  actualLabel: 'anomaly' | 'normal';
  predictedLabel: 'anomaly' | 'normal';
  outcome: 'FP' | 'FN';
}

export interface ResourceEvaluationMetrics {
  resourceType: ResourceType;
  modelVersion: string;
  algorithm: 'isolation_forest' | 'preliminary_statistical_fallback';
  trainingSampleCount: number;
  evaluationSampleCount: number;
  seed: number;
  truePositives: number;
  falsePositives: number;
  trueNegatives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1Score: number;
  thresholdScore: number;
  misclassifiedSamples: EvaluationSampleResult[];
}

export interface ModelEvaluationReport {
  evaluatedAt: string;
  seed: number;
  electricity: ResourceEvaluationMetrics;
  water: ResourceEvaluationMetrics;
  limitations: string[];
}

export interface MiningQualitySummary {
  totalRawRows: number;
  validRows: number;
  invalidOrMissingRejected: number;
  duplicatesFlagged: number;
  outliersFlaggedPreserved: number;
  simulatedRows: number;
  importedRows: number;
  measuredRows: number;
  lastRunAt: string;
}

export interface ZoneAggregateRow {
  zoneId: ZoneId;
  zoneName: string;
  readingCount: number;
  totalElectricityKwh: number;
  meanElectricityKwh: number;
  peakElectricityKwh: number;
  totalWaterLitres: number;
  meanWaterLitres: number;
  peakWaterLitres: number;
  meanOccupancy: number;
  occupiedReadings: number;
  kwhPerOccupant: number | null;
  litresPerOccupant: number | null;
  offHoursElectricitySharePct: number;
  offHoursWaterSharePct: number;
}

export interface TimeBucketAggregate {
  bucket: string;
  label: string;
  zoneId: ZoneId | 'all';
  electricityKwh: number;
  waterLitres: number;
  avgOccupancy: number;
  readingCount: number;
}

export interface DayTypeProfilePoint {
  hour: number;
  hourLabel: string;
  weekday: number | null;
  weekend: number | null;
  holiday: number | null;
}

export interface HeatmapCell {
  dayIndex: number;
  dayName: string;
  hour: number;
  value: number;
  count: number;
}

export interface RepeatedPattern {
  id: string;
  zoneId: ZoneId;
  zoneName: string;
  resourceType: ResourceType;
  dayType: DayType;
  hourWindow: string;
  occurrences: number;
  meanObserved: number;
  meanExpected: number;
  meanExcessPct: number;
  unit: 'kWh' | 'L';
  dominantFingerprint: WasteFingerprint;
}

export interface BaselineProfileRow {
  zoneId: ZoneId;
  zoneName: string;
  dayType: DayType;
  period: 'operating' | 'off_hours';
  meanElectricityKwh: number;
  stdElectricityKwh: number;
  meanWaterLitres: number;
  stdWaterLitres: number;
  meanOccupancy: number;
  sampleCount: number;
}

export interface DataMiningResponse {
  quality: MiningQualitySummary;
  granularity: 'hourly' | 'daily' | 'weekly';
  zoneAggregates: ZoneAggregateRow[];
  timeBuckets: TimeBucketAggregate[];
  dayTypeProfiles: DayTypeProfilePoint[];
  heatmap: {
    resourceType: ResourceType;
    min: number;
    mid: number;
    max: number;
    unit: 'kWh' | 'L';
    cells: HeatmapCell[];
  };
  repeatedPatterns: RepeatedPattern[];
  baselineProfiles: BaselineProfileRow[];
}

export interface WhatIfInput {
  name: string;
  zoneId: ZoneId | 'all';
  operatingStartHour: number;
  operatingEndHour: number;
  occupancyScalePct: number;
  idleHvacLightingReductionPct: number;
  overnightLabSleepPct: number;
  waterFlowRestrictorPct: number;
  electricityRatePerKwh: number;
  waterRatePerKl: number;
  emissionFactorKgPerKwh: number;
  horizonDays: 1 | 7 | 30;
}

export interface WhatIfHourlyPoint {
  hour: number;
  hourLabel: string;
  baselineElectricityKwh: number;
  proposedElectricityKwh: number;
  baselineWaterLitres: number;
  proposedWaterLitres: number;
}

export interface WhatIfResult {
  input: WhatIfInput;
  horizonDays: number;
  baselineElectricityKwh: number;
  proposedElectricityKwh: number;
  savedElectricityKwh: number;
  electricitySavingsPct: number;
  baselineWaterLitres: number;
  proposedWaterLitres: number;
  savedWaterLitres: number;
  waterSavingsPct: number;
  baselineCost: number;
  proposedCost: number;
  estimatedCostSavings: number;
  estimatedCo2AvoidedKg: number;
  hourlyComparison: WhatIfHourlyPoint[];
  essentialServiceCheck: string;
  tradeOffNotes: string[];
  label: 'ESTIMATED SIMULATION SCENARIO';
}

export interface SavedDecisionScenario {
  id: string;
  name: string;
  zoneId: ZoneId | 'all';
  horizonDays: number;
  savedElectricityKwh: number;
  savedWaterLitres: number;
  estimatedCostSavings: number;
  estimatedCo2AvoidedKg: number;
  createdAt: string;
  inputJson: string;
}

export interface RedistributionZonePlan {
  zoneId: ZoneId;
  zoneName: string;
  currentActiveHours: number[];
  recommendedActiveHours: number[];
  lowUtilizationHours: number[];
  hoursTrimmedPerDay: number;
  avgUtilizationPct: number;
  estimatedDailyKwhSaved: number;
  estimatedDailyLitresSaved: number;
  rationale: string;
  protectedServiceNote: string;
}

export interface RedistributionPlan {
  generatedAt: string;
  totalDailyHoursSaved: number;
  totalDailyKwhSaved: number;
  totalDailyLitresSaved: number;
  totalMonthlyCostSaved: number;
  zones: RedistributionZonePlan[];
  disclaimer: string;
}

export interface ZoneGreenScore {
  zoneId: ZoneId;
  zoneName: string;
  zoneCode: string;
  totalScore: number;
  efficiencySubScore: number;
  offHoursRestraintSubScore: number;
  anomalyControlSubScore: number;
  essentialServiceSubScore: number;
  essentialServiceCompliant: boolean;
  essentialServiceNote: string;
  recentWasteChangePct: number;
  improvementRank: number;
  meanKwhPerOccupant: number | null;
  meanLitresPerOccupant: number | null;
  openAnomalyCount: number;
  formulaSummary: string;
}

export interface SdgAlignmentItem {
  goalNumber: 6 | 7 | 11 | 12;
  title: string;
  metricLabel: string;
  metricValue: string;
  metricSource: string;
  detectedProblem: string;
  recommendedAction: string;
  estimatedImprovement: string;
}

export interface SustainabilityResponse {
  calculatedAt: string;
  campusMeanScore: number;
  zoneScores: ZoneGreenScore[];
  sdgs: SdgAlignmentItem[];
  recommendations: Array<{
    id: string;
    zoneId: ZoneId | 'campus';
    zoneName: string;
    priority: 'high' | 'medium' | 'low';
    resource: ResourceType | 'both';
    title: string;
    evidence: string;
    action: string;
    estimatedImpact: string;
  }>;
  disclaimer: string;
}

export interface SyncQueueItem {
  id: string;
  tableName: string;
  recordId: string;
  status: 'pending' | 'synced' | 'failed';
  attempts: number;
  lastError: string | null;
  queuedAt: string;
  syncedAt: string | null;
}

export interface SyncStatusResponse {
  operatingMode: 'OFFLINE LOCAL MODE' | 'ONLINE SYNC AVAILABLE';
  supabaseConfigured: boolean;
  reachable: boolean;
  lastCheckedAt: string;
  lastSyncAt: string | null;
  pendingCount: number;
  syncedCount: number;
  failedCount: number;
  message: string;
  databasePath: string;
  tableCounts: Record<string, number>;
  modelArtifacts: string[];
  recentQueue: SyncQueueItem[];
}

export interface CsvImportPreviewRow {
  lineNumber: number;
  zoneId: string;
  sensorId: string;
  timestamp: string;
  occupancy: number | null;
  electricityKwh: number | null;
  waterLitres: number | null;
  dayType: string;
  operatingStatus: string;
  status: 'valid' | 'duplicate' | 'invalid';
  outlierWarning: boolean;
  reason: string | null;
}

export interface CsvImportPreviewResponse {
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  invalidCount: number;
  outlierWarningCount: number;
  dataSource: 'imported' | 'measured';
  rows: CsvImportPreviewRow[];
}

export interface CampusStateSnapshot {
  simulationClock: string;
  globalSeed: number;
  speedMultiplier: number;
  samplingIntervalMinutes: number;
  autoRunning: boolean;
  dayTypeOverride: DayType | 'auto';
  operatingMode: 'OFFLINE LOCAL MODE' | 'ONLINE SYNC AVAILABLE';
  pendingSyncCount: number;
  totalReadings: number;
  zones: CampusZoneMeta[];
  sensors: SensorConfig[];
  latestByZone: Record<ZoneId, SensorReading | null>;
  models: ModelMetadataRecord[];
  activeAnomaliesCount: number;
  activeLeakagesCount: number;
  activeSmartAlertsCount: number;
  recentAnomalies: AnomalyEvent[];
  activeLeakages: LeakageInvestigation[];
  provenanceCounts: {
    simulation: number;
    imported: number;
    measured: number;
  };
}

// ============================================================================
// ECONEX Smart Alert & Action Network Contracts
// ============================================================================

export type AlertRole = 'student' | 'faculty' | 'maintenance' | 'zone_rep' | 'administrator';

export type SmartAlertStatus =
  | 'new'
  | 'acknowledged'
  | 'action_reported'
  | 'verified'
  | 'escalated'
  | 'resolved';

export type AcknowledgementStatus = 'unacknowledged' | 'acknowledged';

export type ActionStatus = 'pending' | 'reported' | 'simulated_off' | 'verified_complete';

export type VerificationStatus =
  | 'pending'
  | 'auto_sensor_verified'
  | 'manual_verified'
  | 'condition_persists';

export type DeliveryChannel = 'in_app' | 'browser' | 'push_service';

export type DeliveryStatus =
  | 'generated_local'
  | 'delivered_in_app'
  | 'delivered_browser'
  | 'queued_offline'
  | 'push_not_configured'
  | 'failed';

export type SavingsClassification = 'estimated' | 'simulated' | 'measured';

export type ActionCentreMode = 'monitoring' | 'recommendation' | 'automation_simulation';

export type VirtualDeviceType =
  | 'ceiling_fans'
  | 'lighting'
  | 'hvac'
  | 'workstations'
  | 'server_rack'
  | 'water_valve'
  | 'stage_av'
  | 'kitchen_equipment'
  | 'cold_chain';

export type SmartAlertCategory =
  | 'empty_classroom_device'
  | 'lab_after_hours'
  | 'washroom_water_leak'
  | 'seminar_unscheduled_load'
  | 'canteen_off_hours'
  | 'shared_pipeline_leak';

export interface VirtualDeviceState {
  deviceId: string;
  zoneId: ZoneId;
  zoneName: string;
  roomId: string;
  roomLabel: string;
  sensorId: string;
  deviceType: VirtualDeviceType;
  deviceName: string;
  resourceType: ResourceType;
  status: 'ON' | 'OFF';
  ratedLoadPerHour: number;
  unit: 'kWh' | 'L';
  isProtected: boolean;
  protectionReason: string | null;
  lastChangedAt: string;
  lastChangedBy: string;
  changeSource: 'sensor_schedule' | 'scenario_injection' | 'simulated_automation' | 'reported_action';
  dataSource: 'simulation';
  physicalControlEnabled: false;
}

export interface AlertRecipientView {
  id: string;
  displayName: string;
  role: AlertRole;
  roleLabel: string;
  building: string;
  floor: string;
  assignedZones: ZoneId[];
  assignedRooms: string[];
  responsibility: string;
  available: boolean;
  nearbyZone: ZoneId | null;
  isSelf: boolean;
  isPrivateRedacted: boolean;
  contactSummary: string | null;
}

export interface AlertAssignedRecipient {
  recipientId: string;
  role: AlertRole;
  roleLabel: string;
  label: string;
  isPrivateRedacted: boolean;
}

export interface AlertRoutingRule {
  id: string;
  zoneId: ZoneId;
  zoneName: string;
  resourceType: ResourceType | 'both';
  alertCategory: SmartAlertCategory;
  label: string;
  targetRoles: AlertRole[];
  escalationRoles: AlertRole[];
  enabled: boolean;
  updatedAt: string;
}

export interface SmartAlertSettings {
  detectionDurationMinutes: number;
  cooldownMinutes: number;
  escalationMinutes: number;
  actionCentreMode: ActionCentreMode;
  browserNotificationsEnabled: boolean;
  simulateOfflineDelivery: boolean;
  electricityRatePerKwh: number;
  waterRatePerKl: number;
  emissionFactorKgPerKwh: number;
  assumedRemainingWasteHours: number;
  pushServiceConfigured: boolean;
  pushServiceNote: string;
}

export interface SmartAlertTimelineEntry {
  timestamp: string;
  stage: string;
  actorLabel: string;
  actorRole: AlertRole | 'system';
  summary: string;
}

export interface SmartAlertSavings {
  amount: number;
  unit: 'kWh' | 'L';
  costAmount: number;
  co2Kg: number;
  classification: SavingsClassification;
  classificationLabel: 'ESTIMATED SAVINGS' | 'SIMULATED SAVINGS' | 'MEASURED SAVINGS';
  assumedHours: number;
  hourlyReduction: number;
  formula: string;
  disclaimer: string;
}

export interface SmartAlertRecord {
  alertId: string;
  timestamp: string;
  zoneId: ZoneId;
  zoneName: string;
  roomId: string;
  roomLabel: string;
  sensorId: string;
  resourceType: ResourceType;
  alertCategory: SmartAlertCategory;
  deviceIds: string[];
  deviceSummary: string;
  conditionKey: string;
  title: string;
  message: string;
  detectionReason: string;
  detectionSource: 'ml_and_context' | 'leakage_engine_and_context' | 'contextual_device_state';
  anomalyId: string | null;
  anomalyScore: number;
  observedValue: number;
  expectedValue: number;
  unit: 'kWh' | 'L';
  occupancy: number;
  operatingStatus: OperatingStatus;
  eventScheduled: boolean;
  persistenceMinutes: number;
  severity: SeverityLevel;
  status: SmartAlertStatus;
  recommendedAction: string;
  recipientRole: AlertRole | 'unassigned';
  recipientId: string | null;
  assignedRecipients: AlertAssignedRecipient[];
  noRecipientWarning: string | null;
  acknowledgementStatus: AcknowledgementStatus;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  acknowledgementNote: string;
  actionStatus: ActionStatus;
  actionReportedBy: string | null;
  actionReportedAt: string | null;
  actionNote: string;
  verificationStatus: VerificationStatus;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verificationMethod: 'sensor_reading' | 'manual_authorized' | 'simulated_device_off' | null;
  verificationNote: string;
  escalatedAt: string | null;
  escalationReason: string | null;
  resolvedAt: string | null;
  dataSource: DataSource;
  estimatedSavings: SmartAlertSavings;
  workflowStep: number;
  history: SmartAlertTimelineEntry[];
  duplicateSuppressedCount: number;
  lastSeenAt: string;
  updatedAt: string;
}

export interface AlertDeliveryRecord {
  id: string;
  alertId: string;
  alertTitle: string;
  alertSeverity: SeverityLevel;
  alertStatus: SmartAlertStatus;
  zoneId: ZoneId;
  roomLabel: string;
  recipientId: string;
  recipientRole: AlertRole;
  recipientLabel: string;
  channel: DeliveryChannel;
  status: DeliveryStatus;
  message: string;
  readAt: string | null;
  createdAt: string;
  deliveredAt: string | null;
  attempts: number;
  note: string | null;
  dataSource: DataSource;
}

export interface AutomationSimulationEvent {
  id: string;
  timestamp: string;
  zoneId: ZoneId;
  roomId: string;
  roomLabel: string;
  deviceId: string;
  deviceName: string;
  resourceType: ResourceType;
  previousState: 'ON' | 'OFF';
  newState: 'ON' | 'OFF';
  mode: 'automation_simulation';
  triggeredBy: string;
  triggeredByRole: AlertRole;
  linkedAlertId: string | null;
  estimatedHourlyReduction: number;
  unit: 'kWh' | 'L';
  simulatedSavingsAmount: number;
  simulatedCostSavings: number;
  dataSource: 'simulation';
  physicalActuationOccurred: false;
  note: string;
}

export interface ActionRecommendationItem {
  id: string;
  zoneId: ZoneId;
  zoneName: string;
  roomId: string;
  roomLabel: string;
  resourceType: ResourceType;
  severity: SeverityLevel;
  title: string;
  reason: string;
  recommendedAction: string;
  anomalyScore: number;
  linkedAlertId: string | null;
  targetDeviceId: string | null;
  targetDeviceName: string | null;
  canSimulateOff: boolean;
  estimatedHourlySaving: number;
  unit: 'kWh' | 'L';
  dataSource: DataSource;
}

export interface SavingsBucketTotals {
  electricityKwh: number;
  waterLitres: number;
  costAmount: number;
  co2Kg: number;
  alertCount: number;
}

export interface SmartAlertZoneAssignment {
  zoneId: ZoneId;
  zoneCode: string;
  zoneName: string;
  roomId: string;
  roomLabel: string;
  wing: string;
  sensorId: string;
  viewerAssigned: boolean;
  viewerNearby: boolean;
  activeAlertCount: number;
  activeDevicesOnCount: number;
  latestReading: SensorReading | null;
  recipients: AlertAssignedRecipient[];
  routingRoles: AlertRole[];
}

export interface SmartAlertDashboardPayload {
  viewer: AlertRecipientView;
  profiles: Array<{
    id: string;
    switcherLabel: string;
    role: AlertRole;
    roleLabel: string;
    scopeHint: string;
  }>;
  activeAlerts: SmartAlertRecord[];
  historyAlerts: SmartAlertRecord[];
  myNotifications: AlertDeliveryRecord[];
  allQueuedDeliveries: AlertDeliveryRecord[];
  unreadCount: number;
  queuedDeliveryCount: number;
  assignedZones: SmartAlertZoneAssignment[];
  devices: VirtualDeviceState[];
  recommendations: ActionRecommendationItem[];
  automationEvents: AutomationSimulationEvent[];
  recipients: AlertRecipientView[];
  routingRules: AlertRoutingRule[];
  settings: SmartAlertSettings;
  savingsSummary: {
    estimated: SavingsBucketTotals;
    simulated: SavingsBucketTotals;
    measured: SavingsBucketTotals;
  };
  workflowMetrics: {
    totalGenerated: number;
    activeCount: number;
    escalatedCount: number;
    resolvedCount: number;
    duplicatesSuppressed: number;
    cooldownSuppressed: number;
    noRecipientCount: number;
  };
  simulationClock: string;
  operatingMode: 'OFFLINE LOCAL MODE' | 'ONLINE SYNC AVAILABLE';
  privacyNotice: string;
}

export interface SmartAlertScenarioResult {
  scenarioId: string;
  title: string;
  passed: boolean;
  summary: string;
  details: string[];
  alertId: string | null;
  dataSourceLabel: 'SIMULATED';
  dashboard: SmartAlertDashboardPayload;
  snapshot: CampusStateSnapshot;
}

// ── Intelligent Resource Control & Wokwi MQTT Actuator Contracts ─────────────

export type ControlOperatingMode = 'MANUAL' | 'AUTOMATIC' | 'SAFE';

export type CommandInitiator = 'MANUAL' | 'AUTOMATIC' | 'EMERGENCY' | 'SYSTEM';

export type ActuatorKind = 'light' | 'fan' | 'valve';

export type BinaryActuatorState = 'ON' | 'OFF' | 'UNKNOWN';

export type ValveActuatorState = 'OPEN' | 'CLOSED' | 'UNKNOWN';

export type ConfirmedActuatorState = BinaryActuatorState | ValveActuatorState;

export type ActuatorCommandValue = 'ON' | 'OFF' | 'OPEN' | 'CLOSE';

export type ActuatorCommandStatus = 'pending_ack' | 'acknowledged' | 'rejected' | 'failed' | 'timeout';

export type RestorePolicy = 'previous_auto' | 'lights_only' | 'none';

export type ElectricityLoadClassification =
  | 'occupied_load'
  | 'unoccupied_waste_candidate'
  | 'appliances_off_standby'
  | 'idle_below_threshold'
  | 'awaiting_telemetry';

export type LeakageControlStatus =
  | 'normal'
  | 'authorized_use'
  | 'grace_monitoring'
  | 'possible_leak_valve_pending'
  | 'isolated_confirmed'
  | 'awaiting_telemetry';

export type MqttConnectionState =
  | 'not_configured'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error';

export type ResourceControlAlertCategory =
  | 'elec_unoccupied_waste'
  | 'elec_appliances_on_empty'
  | 'water_continuous_unauthorized'
  | 'water_possible_leak'
  | 'command_failed'
  | 'esp32_offline'
  | 'sensor_failure';

export interface MqttCommandEnvelope {
  command_id: string;
  zone_id: 1 | 2 | 3 | 4 | 5;
  zone_key: ZoneId;
  device_id: string;
  actuator: ActuatorKind;
  command: ActuatorCommandValue;
  operating_mode: ControlOperatingMode;
  initiated_by: CommandInitiator;
  timestamp: string;
  source_type: 'SIMULATED';
}

export interface MqttAckMessage {
  command_id: string;
  zone_id: 1 | 2 | 3 | 4 | 5;
  device_id?: string;
  actuator?: ActuatorKind;
  status: 'acknowledged' | 'rejected' | 'failed';
  confirmed_state?: 'ON' | 'OFF' | 'OPEN' | 'CLOSED';
  error_message?: string;
  timestamp?: string;
}

export interface MqttStatusMessage {
  zone_id?: 1 | 2 | 3 | 4 | 5;
  online?: boolean;
  boot?: boolean;
  light?: 'ON' | 'OFF';
  fan?: 'ON' | 'OFF';
  valve?: 'OPEN' | 'CLOSED';
  operating_mode?: ControlOperatingMode;
  sensor_error?: boolean;
  sensor_error_message?: string;
  timestamp?: string;
}

export interface MqttBridgeStatus {
  state: MqttConnectionState;
  configured: boolean;
  brokerHost: string | null;
  protocol: string | null;
  topicsConfigured: {
    commandTemplate: boolean;
    ackTopic: boolean;
    statusTopic: boolean;
    heartbeatTopic: boolean;
  };
  ackTimeoutMs: number;
  missingRequirements: string[];
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  lastMessageAt: string | null;
  lastError: string | null;
}

export interface ResourceControlAuthStatus {
  authMode: 'env_secret' | 'first_run_hash' | 'setup_required';
  authenticated: boolean;
  actorLabel: string | null;
  expiresAt: string | null;
}

export interface ResourceControlZoneTelemetry {
  occupancy: number | null;
  electricityKwh: number | null;
  waterFlowLpm: number | null;
  sourceLabel: string | null;
  recordedAt: string | null;
  sensorError?: boolean;
  sensorErrorMessage?: string | null;
}

export interface ResourceControlZoneState {
  zoneId: ZoneId;
  numericZoneId: 1 | 2 | 3 | 4 | 5;
  zoneCode: string;
  zoneName: string;
  lightDeviceId: string;
  fanDeviceId: string;
  valveDeviceId: string;
  autoElectricityEnabled: boolean;
  autoWaterEnabled: boolean;
  lightConfirmedState: BinaryActuatorState;
  fanConfirmedState: BinaryActuatorState;
  valveConfirmedState: ValveActuatorState;
  lightPendingCommand: 'ON' | 'OFF' | null;
  fanPendingCommand: 'ON' | 'OFF' | null;
  valvePendingCommand: 'OPEN' | 'CLOSE' | null;
  lightPendingCommandId: string | null;
  fanPendingCommandId: string | null;
  valvePendingCommandId: string | null;
  lightManualOverride: boolean;
  fanManualOverride: boolean;
  valveManualOverride: boolean;
  autoShutoffLight: boolean;
  autoShutoffFan: boolean;
  authorizedElecOverride: boolean;
  authorizedWaterUse: boolean;
  elecMinThresholdKwh: number;
  elecGraceSeconds: number;
  elecGraceStartedAt: string | null;
  elecGraceRemainingSeconds: number | null;
  restorePolicy: RestorePolicy;
  waterLeakThresholdLpm: number;
  waterGraceSeconds: number;
  waterGraceStartedAt: string | null;
  waterGraceRemainingSeconds: number | null;
  safeLightState: 'ON' | 'OFF';
  safeFanState: 'ON' | 'OFF';
  safeValveState: 'OPEN' | 'CLOSED';
  electricityClassification: ElectricityLoadClassification;
  leakageStatus: LeakageControlStatus;
  latestTelemetry: ResourceControlZoneTelemetry;
  estimatedUnoccupiedWasteKwh: number;
  estimatedElectricitySavedKwh: number;
  measuredElectricitySavedKwh: number;
  estimatedWaterSavedLitres: number;
  measuredWaterSavedLitres: number;
  lastInitiatedBy: CommandInitiator;
  lastActionAt: string | null;
  lastValveOpAt: string | null;
  lastValveOpSummary: string | null;
  esp32Online: boolean;
  lastHeartbeatAt: string | null;
  configSyncedToEsp32: boolean;
  updatedAt: string;
}

export interface ActuatorCommandRecord {
  commandId: string;
  numericZoneId: 1 | 2 | 3 | 4 | 5;
  zoneId: ZoneId;
  zoneName: string;
  deviceId: string;
  actuator: ActuatorKind;
  command: ActuatorCommandValue;
  previousConfirmedState: ConfirmedActuatorState;
  confirmedState: ConfirmedActuatorState | null;
  operatingMode: ControlOperatingMode;
  initiatedBy: CommandInitiator;
  actorLabel: string;
  status: ActuatorCommandStatus;
  reason: string;
  errorMessage: string | null;
  sourceType: 'SIMULATED';
  createdAt: string;
  acknowledgedAt: string | null;
}

export interface ConservationEventRecord {
  id: string;
  numericZoneId: 1 | 2 | 3 | 4 | 5;
  zoneId: ZoneId;
  zoneName: string;
  resourceType: ResourceType;
  eventType: 'auto_shutdown' | 'occupancy_restore' | 'leak_valve_close' | 'manual_override' | 'safe_mode' | 'esp32_restart_recovery';
  initiatedBy: CommandInitiator;
  beforeRate: number;
  afterRate: number;
  unit: 'kWh' | 'L/min';
  electricitySavedKwh: number;
  waterSavedLitres: number;
  savingsBasis: 'ESTIMATED' | 'MEASURED';
  note: string;
  sourceType: 'SIMULATED';
  createdAt: string;
}

export interface ResourceControlAlertRecord {
  id: string;
  dedupeKey: string;
  numericZoneId: 1 | 2 | 3 | 4 | 5 | null;
  zoneId: ZoneId | null;
  zoneName: string;
  category: ResourceControlAlertCategory;
  severity: 'low' | 'medium' | 'high' | 'critical';
  status: 'active' | 'resolved';
  title: string;
  message: string;
  occurrenceCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  sourceType: 'SIMULATED';
}

export interface ConservationZonePerformance {
  zoneId: ZoneId;
  numericZoneId: 1 | 2 | 3 | 4 | 5;
  zoneName: string;
  estimatedElectricitySavedKwh: number;
  measuredElectricitySavedKwh: number;
  estimatedWaterSavedLitres: number;
  measuredWaterSavedLitres: number;
  autoShutdowns: number;
  possibleLeakIncidents: number;
  avgElecBeforeKwh: number | null;
  avgElecAfterKwh: number | null;
  avgWaterBeforeLpm: number | null;
  avgWaterAfterLpm: number | null;
}

export interface ConservationAnalyticsSummary {
  period: 'daily' | 'weekly' | 'monthly' | 'all';
  estimatedElectricitySavedKwh: number;
  measuredElectricitySavedKwh: number;
  estimatedWaterSavedLitres: number;
  measuredWaterSavedLitres: number;
  autoShutdownCount: number;
  occupancyRestoreCount: number;
  possibleLeakageCount: number;
  avgElectricityBeforeKwh: number | null;
  avgElectricityAfterKwh: number | null;
  avgWaterBeforeLpm: number | null;
  avgWaterAfterLpm: number | null;
  zonePerformance: ConservationZonePerformance[];
  recentEvents: ConservationEventRecord[];
  methodologyNote: string;
}

export interface ResourceControlSnapshot {
  masterAutomationEnabled: boolean;
  operatingMode: ControlOperatingMode;
  lastModeChangedBy: CommandInitiator;
  lastModeChangedAt: string | null;
  mqtt: MqttBridgeStatus;
  auth: ResourceControlAuthStatus;
  zones: ResourceControlZoneState[];
  recentCommands: ActuatorCommandRecord[];
  activeAlerts: ResourceControlAlertRecord[];
  analytics: ConservationAnalyticsSummary;
  hardwareStatusNote: string;
  supabaseMigrationNote: string;
  serverTime: string;
}


