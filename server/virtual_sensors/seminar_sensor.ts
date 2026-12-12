import type { DayType, OperatingStatus, ScenarioFaultType, SensorConfig } from '../../shared/types.ts';
import { BaseVirtualSensor, FAULT_LABELS } from './base_sensor.ts';
import type { ZoneSampleComputation } from './base_sensor.ts';
import type { SeededRandom } from './prng.ts';

export function createDefaultSeminarConfig(seed = 202604): SensorConfig {
  return {
    sensorId: 'SEN-SEM-04',
    zoneId: 'seminar',
    zoneName: 'Seminar Hall',
    zoneCode: 'Z-04',
    status: 'running',
    operatingStartHour: 9,
    operatingEndHour: 18,
    samplingIntervalMinutes: 60,
    dayTypeOverride: 'auto',
    peakOccupancy: 148,
    baseElectricityKwh: 0.85,
    baseWaterLitres: 1.1,
    activeFault: 'none',
    faultStartedAt: null,
    seed: seed + 404,
    scheduleSummary: 'Scheduled events (Mon/Wed/Fri 10–12 & 14–16; Tue/Thu 14–16); standby otherwise.',
    updatedAt: new Date().toISOString(),
  };
}

export class SeminarVirtualSensor extends BaseVirtualSensor {
  constructor(config?: SensorConfig) {
    super(config ?? createDefaultSeminarConfig(), 0x4d17a1);
  }

  defaultConfig(seed: number): SensorConfig {
    return createDefaultSeminarConfig(seed);
  }

  private hasScheduledEvent(dayOfWeek: number, hour: number, dayType: DayType): boolean {
    if (dayType === 'holiday') return false;
    if (dayType === 'weekday') {
      if ((dayOfWeek === 1 || dayOfWeek === 3 || dayOfWeek === 5) && ((hour >= 10 && hour < 12) || (hour >= 14 && hour < 16))) {
        return true;
      }
      if ((dayOfWeek === 2 || dayOfWeek === 4) && hour >= 14 && hour < 16) {
        return true;
      }
      return false;
    }
    return dayOfWeek === 6 && hour >= 11 && hour < 13;
  }

  protected computeNominalSample(
    timestamp: Date,
    dayType: DayType,
    isWithinHours: boolean,
    rng: SeededRandom,
  ): Omit<ZoneSampleComputation, 'scenarioLabel'> {
    const hour = timestamp.getUTCHours();
    const dow = timestamp.getUTCDay();
    const isEvent = isWithinHours && this.hasScheduledEvent(dow, hour, dayType);
    const isPrepHour =
      isWithinHours && !isEvent && (this.hasScheduledEvent(dow, hour + 1, dayType) || this.hasScheduledEvent(dow, hour - 1, dayType));

    let occupancy = 0;
    let operatingStatus: OperatingStatus = 'closed';

    if (isEvent) {
      const ratio = dayType === 'weekend' ? 0.58 : 0.78;
      occupancy = Math.max(20, Math.min(this.config.peakOccupancy, rng.normal(this.config.peakOccupancy * ratio, 12)));
      operatingStatus = 'event';
    } else if (isPrepHour) {
      occupancy = Math.max(0, rng.normal(8, 2.5));
      operatingStatus = 'standby';
    } else if (isWithinHours) {
      operatingStatus = 'standby';
    }

    const electricityKwh = Math.max(
      0.4,
      this.config.baseElectricityKwh +
        (operatingStatus === 'event' ? 11.5 + occupancy * 0.095 : operatingStatus === 'standby' ? (isPrepHour ? 3.2 : 0.45) : 0) +
        rng.normal(0, operatingStatus === 'event' ? 0.9 : 0.1),
    );

    const waterLitres = Math.max(
      0,
      this.config.baseWaterLitres +
        (operatingStatus === 'event' ? occupancy * 0.72 : operatingStatus === 'standby' && isPrepHour ? 11 : 0) +
        rng.normal(0, operatingStatus === 'event' ? 4.5 : 0.25),
    );

    return { occupancy, electricityKwh, waterLitres, operatingStatus };
  }

  protected applyFaultInjection(
    nominal: Omit<ZoneSampleComputation, 'scenarioLabel'>,
    fault: ScenarioFaultType,
    _isWithinHours: boolean,
    _hour: number,
    rng: SeededRandom,
  ): ZoneSampleComputation {
    const out: ZoneSampleComputation = { ...nominal, scenarioLabel: FAULT_LABELS[fault] ?? 'Simulated baseline' };
    if (fault === 'empty_room_hvac' || fault === 'unscheduled_event_load') {
      if (nominal.occupancy < 15) {
        out.electricityKwh += rng.range(13.5, 18.2);
      } else {
        out.electricityKwh += rng.range(6.2, 8.8);
      }
    } else if (fault === 'valve_drip_leak' || fault === 'slow_drip_leak') {
      out.waterLitres += rng.range(29, 43);
    } else if (fault === 'pipe_burst_leak') {
      out.waterLitres += rng.range(130, 175);
    }
    return out;
  }
}
