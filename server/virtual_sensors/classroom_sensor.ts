import type { DayType, OperatingStatus, ScenarioFaultType, SensorConfig } from '../../shared/types.ts';
import { BaseVirtualSensor, FAULT_LABELS } from './base_sensor.ts';
import type { ZoneSampleComputation } from './base_sensor.ts';
import type { SeededRandom } from './prng.ts';

export function createDefaultClassroomConfig(seed = 202604): SensorConfig {
  return {
    sensorId: 'SEN-CLS-01',
    zoneId: 'classroom',
    zoneName: 'Classroom',
    zoneCode: 'Z-01',
    status: 'running',
    operatingStartHour: 8,
    operatingEndHour: 17,
    samplingIntervalMinutes: 60,
    dayTypeOverride: 'auto',
    peakOccupancy: 56,
    baseElectricityKwh: 0.55,
    baseWaterLitres: 0.4,
    activeFault: 'none',
    faultStartedAt: null,
    seed: seed + 101,
    scheduleSummary: 'Lectures 08:00–12:00 & 13:00–17:00; lunch recess 12:00–13:00; minimal weekend use.',
    updatedAt: new Date().toISOString(),
  };
}

export class ClassroomVirtualSensor extends BaseVirtualSensor {
  constructor(config?: SensorConfig) {
    super(config ?? createDefaultClassroomConfig(), 0x11a3b5);
  }

  defaultConfig(seed: number): SensorConfig {
    return createDefaultClassroomConfig(seed);
  }

  protected computeNominalSample(
    timestamp: Date,
    dayType: DayType,
    isWithinHours: boolean,
    rng: SeededRandom,
  ): Omit<ZoneSampleComputation, 'scenarioLabel'> {
    const hour = timestamp.getUTCHours();
    const dow = timestamp.getUTCDay();
    let occupancyRatio = 0;
    let operatingStatus: OperatingStatus = 'closed';

    if (dayType === 'weekday' && isWithinHours) {
      // Structured timetable blocks with lunch dip at 12:00
      const timetable: Record<number, number> = {
        8: 0.72,
        9: 0.88,
        10: 0.94,
        11: 0.86,
        12: 0.14,
        13: 0.78,
        14: 0.89,
        15: 0.76,
        16: 0.54,
      };
      const fridayTapering = dow === 5 && hour >= 15 ? 0.65 : 1.0;
      occupancyRatio = (timetable[hour] ?? 0.55) * fridayTapering;
      operatingStatus = hour === 12 ? 'standby' : 'operating';
    } else if (dayType === 'weekend' && isWithinHours && hour >= 10 && hour < 13 && dow === 6) {
      occupancyRatio = 0.22;
      operatingStatus = 'operating';
    } else if (isWithinHours) {
      operatingStatus = 'standby';
    }

    const occupancy =
      occupancyRatio > 0
        ? Math.max(0, Math.min(this.config.peakOccupancy, rng.normal(this.config.peakOccupancy * occupancyRatio, 3.2)))
        : 0;

    const hvacAndLighting =
      operatingStatus === 'operating'
        ? 2.8 + (occupancy / Math.max(1, this.config.peakOccupancy)) * 4.4
        : operatingStatus === 'standby'
          ? 1.15
          : 0;

    const electricityKwh = Math.max(
      0.25,
      this.config.baseElectricityKwh + hvacAndLighting + rng.normal(0, operatingStatus === 'closed' ? 0.06 : 0.24),
    );

    const waterLitres = Math.max(
      0,
      this.config.baseWaterLitres + occupancy * 0.21 + rng.normal(0, occupancy > 0 ? 0.6 : 0.1),
    );

    return { occupancy, electricityKwh, waterLitres, operatingStatus };
  }

  protected applyFaultInjection(
    nominal: Omit<ZoneSampleComputation, 'scenarioLabel'>,
    fault: ScenarioFaultType,
    isWithinHours: boolean,
    _hour: number,
    rng: SeededRandom,
  ): ZoneSampleComputation {
    const out: ZoneSampleComputation = { ...nominal, scenarioLabel: FAULT_LABELS[fault] ?? 'Simulated baseline' };
    if (fault === 'empty_room_hvac') {
      if (!isWithinHours || nominal.occupancy < 6) {
        out.electricityKwh += rng.range(5.4, 6.9);
      } else {
        out.electricityKwh += rng.range(2.2, 3.1);
      }
    } else if (fault === 'equipment_surge') {
      out.electricityKwh += rng.range(7.2, 10.4);
    } else if (fault === 'slow_drip_leak') {
      out.waterLitres += rng.range(18, 26);
    }
    return out;
  }
}
