import type {
  CampusZoneMeta,
  DayType,
  OperatingStatus,
  ScenarioFaultType,
  SensorConfig,
  SensorReading,
  ZoneId,
} from '../../shared/types.ts';
import { deriveStepSeed, round2, SeededRandom } from './prng.ts';

export const CAMPUS_ZONES: CampusZoneMeta[] = [
  {
    zoneId: 'classroom',
    code: 'Z-01',
    name: 'Classroom',
    wing: 'West Academic Wing · Floor 1',
    sensorId: 'SEN-CLS-01',
    waterBranch: 'BRANCH-W1A',
    electricalFeeder: 'FEEDER-E1',
    sharedWaterGroup: null,
    floorAreaSqm: 110,
    maxCapacity: 60,
    minElectricityPerOccupant: 0.045,
    minWaterPerOccupant: 0.05,
    description: 'Scheduled lecture hall with projector array, overhead LED lighting, and split HVAC.',
  },
  {
    zoneId: 'lab',
    code: 'Z-02',
    name: 'Computer Laboratory',
    wing: 'West Academic Wing · Floor 2',
    sensorId: 'SEN-LAB-02',
    waterBranch: 'BRANCH-W1B',
    electricalFeeder: 'FEEDER-E2',
    sharedWaterGroup: null,
    floorAreaSqm: 145,
    maxCapacity: 48,
    minElectricityPerOccupant: 0.14,
    minWaterPerOccupant: 0.06,
    description: '48 workstation benches plus persistent local server rack, UPS, and cooling load.',
  },
  {
    zoneId: 'washroom',
    code: 'Z-03',
    name: 'Washroom',
    wing: 'Central Utility Core · Ground',
    sensorId: 'SEN-WSH-03',
    waterBranch: 'MAIN-W2 (Shared Trunk)',
    electricalFeeder: 'FEEDER-E3',
    sharedWaterGroup: 'MAIN-W2',
    floorAreaSqm: 58,
    maxCapacity: 24,
    minElectricityPerOccupant: 0.03,
    minWaterPerOccupant: 4.0,
    description: 'High-frequency sanitary core sharing supply trunk MAIN-W2 with the campus canteen.',
  },
  {
    zoneId: 'seminar',
    code: 'Z-04',
    name: 'Seminar Hall',
    wing: 'East Common Wing · Floor 2',
    sensorId: 'SEN-SEM-04',
    waterBranch: 'BRANCH-W3',
    electricalFeeder: 'FEEDER-E4',
    sharedWaterGroup: null,
    floorAreaSqm: 290,
    maxCapacity: 160,
    minElectricityPerOccupant: 0.075,
    minWaterPerOccupant: 0.35,
    description: 'Event-driven auditorium with stage AV, high-capacity chiller unit, and refreshment pantry.',
  },
  {
    zoneId: 'canteen',
    code: 'Z-05',
    name: 'Canteen',
    wing: 'East Common Wing · Ground',
    sensorId: 'SEN-CNT-05',
    waterBranch: 'MAIN-W2 (Shared Trunk)',
    electricalFeeder: 'FEEDER-E5',
    sharedWaterGroup: 'MAIN-W2',
    floorAreaSqm: 260,
    maxCapacity: 220,
    minElectricityPerOccupant: 0.07,
    minWaterPerOccupant: 0.85,
    description: 'Campus dining kitchen with triple meal peaks, cold-chain refrigeration, and shared water trunk MAIN-W2.',
  },
];

export const ZONE_MAP: Record<ZoneId, CampusZoneMeta> = {
  classroom: CAMPUS_ZONES[0],
  lab: CAMPUS_ZONES[1],
  washroom: CAMPUS_ZONES[2],
  seminar: CAMPUS_ZONES[3],
  canteen: CAMPUS_ZONES[4],
};

export const FAULT_LABELS: Record<ScenarioFaultType, string> = {
  none: 'Nominal baseline',
  empty_room_hvac: 'Simulated empty-room HVAC/lighting waste',
  equipment_surge: 'Simulated equipment power surge',
  overnight_workstations: 'Simulated overnight workstations left on',
  compute_spike: 'Simulated unscheduled compute load',
  slow_drip_leak: 'SIMULATED LEAKAGE SCENARIO (slow drip)',
  night_leak: 'SIMULATED LEAKAGE SCENARIO (night-time flow)',
  continuous_leak: 'SIMULATED LEAKAGE SCENARIO (continuous flow)',
  pipe_burst_leak: 'SIMULATED LEAKAGE SCENARIO (high-flow burst)',
  shared_pipeline_leak: 'SIMULATED LEAKAGE SCENARIO (shared trunk MAIN-W2)',
  valve_drip_leak: 'SIMULATED LEAKAGE SCENARIO (stuck valve drip)',
  exhaust_left_on: 'Simulated exhaust fan left running',
  kitchen_equipment_left_on: 'Simulated kitchen ovens left energized',
  unscheduled_event_load: 'Simulated unscheduled hall load',
};

export function resolveDayType(date: Date, override: DayType | 'auto'): DayType {
  if (override !== 'auto') {
    return override;
  }
  const day = date.getUTCDay();
  if (day === 0 || day === 6) {
    return 'weekend';
  }
  return 'weekday';
}

export function formatOperatingHours(startHour: number, endHour: number): string {
  const s = String(startHour).padStart(2, '0');
  const e = String(endHour).padStart(2, '0');
  return `${s}:00-${e}:00`;
}

export function buildReadingId(sensorId: string, isoTimestamp: string): string {
  const compact = isoTimestamp.replace(/[^0-9]/g, '').slice(0, 14);
  return `sim_${sensorId.toLowerCase()}_${compact}`;
}

export interface ZoneSampleComputation {
  occupancy: number;
  electricityKwh: number;
  waterLitres: number;
  operatingStatus: OperatingStatus;
  scenarioLabel: string;
}

export abstract class BaseVirtualSensor {
  readonly zoneSalt: number;
  config: SensorConfig;

  constructor(config: SensorConfig, zoneSalt: number) {
    this.config = { ...config };
    this.zoneSalt = zoneSalt;
  }

  abstract defaultConfig(seed: number): SensorConfig;

  protected abstract computeNominalSample(
    timestamp: Date,
    dayType: DayType,
    isWithinHours: boolean,
    rng: SeededRandom,
  ): Omit<ZoneSampleComputation, 'scenarioLabel'>;

  protected abstract applyFaultInjection(
    nominal: Omit<ZoneSampleComputation, 'scenarioLabel'>,
    fault: ScenarioFaultType,
    isWithinHours: boolean,
    hour: number,
    rng: SeededRandom,
  ): ZoneSampleComputation;

  generate(
    timestamp: Date,
    globalDayTypeOverride: DayType | 'auto' = 'auto',
    faultOverride?: ScenarioFaultType,
  ): SensorReading {
    const effectiveOverride =
      this.config.dayTypeOverride !== 'auto' ? this.config.dayTypeOverride : globalDayTypeOverride;
    const dayType = resolveDayType(timestamp, effectiveOverride);
    const hour = timestamp.getUTCHours();
    const isWithinHours =
      dayType !== 'holiday' &&
      hour >= this.config.operatingStartHour &&
      hour < this.config.operatingEndHour;

    const stepSeed = deriveStepSeed(this.config.seed, timestamp.getTime(), this.zoneSalt);
    const rng = new SeededRandom(stepSeed);
    const intervalScale = this.config.samplingIntervalMinutes / 60;

    const nominal = this.computeNominalSample(timestamp, dayType, isWithinHours, rng);
    const activeFault = faultOverride ?? this.config.activeFault;
    const adjusted = this.applyFaultInjection(nominal, activeFault, isWithinHours, hour, rng);

    const iso = timestamp.toISOString();
    return {
      id: buildReadingId(this.config.sensorId, iso),
      sensorId: this.config.sensorId,
      zoneId: this.config.zoneId,
      timestamp: iso,
      occupancy: Math.max(0, Math.round(adjusted.occupancy)),
      electricityKwh: round2(Math.max(0.05, adjusted.electricityKwh * intervalScale)),
      waterLitres: round2(Math.max(0, adjusted.waterLitres * intervalScale)),
      operatingStatus: adjusted.operatingStatus,
      dayType,
      operatingHours: formatOperatingHours(this.config.operatingStartHour, this.config.operatingEndHour),
      sensorStatus: this.config.status,
      dataSource: 'simulation',
      scenarioLabel: adjusted.scenarioLabel,
      isDuplicate: false,
      isOutlierFlag: false,
      qualityNote: null,
    };
  }
}
