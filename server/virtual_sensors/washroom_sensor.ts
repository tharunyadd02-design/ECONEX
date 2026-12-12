import type { DayType, OperatingStatus, ScenarioFaultType, SensorConfig } from '../../shared/types.ts';
import { BaseVirtualSensor, FAULT_LABELS } from './base_sensor.ts';
import type { ZoneSampleComputation } from './base_sensor.ts';
import type { SeededRandom } from './prng.ts';

export function createDefaultWashroomConfig(seed = 202604): SensorConfig {
  return {
    sensorId: 'SEN-WSH-03',
    zoneId: 'washroom',
    zoneName: 'Washroom',
    zoneCode: 'Z-03',
    status: 'running',
    operatingStartHour: 7,
    operatingEndHour: 20,
    samplingIntervalMinutes: 60,
    dayTypeOverride: 'auto',
    peakOccupancy: 22,
    baseElectricityKwh: 0.32,
    baseWaterLitres: 2.0,
    activeFault: 'none',
    faultStartedAt: null,
    seed: seed + 303,
    scheduleSummary: 'Open 07:00–20:00; class-break water pulses (09–10, 12–13, 15–17); trunk MAIN-W2.',
    updatedAt: new Date().toISOString(),
  };
}

export class WashroomVirtualSensor extends BaseVirtualSensor {
  constructor(config?: SensorConfig) {
    super(config ?? createDefaultWashroomConfig(), 0x3be5f9);
  }

  defaultConfig(seed: number): SensorConfig {
    return createDefaultWashroomConfig(seed);
  }

  protected computeNominalSample(
    timestamp: Date,
    dayType: DayType,
    isWithinHours: boolean,
    rng: SeededRandom,
  ): Omit<ZoneSampleComputation, 'scenarioLabel'> {
    const hour = timestamp.getUTCHours();
    let occupancyRatio = 0;
    let operatingStatus: OperatingStatus = 'closed';

    if (dayType === 'weekday' && isWithinHours) {
      const pulses: Record<number, number> = {
        7: 0.25,
        8: 0.52,
        9: 0.78,
        10: 0.68,
        11: 0.72,
        12: 0.96,
        13: 0.88,
        14: 0.62,
        15: 0.81,
        16: 0.74,
        17: 0.58,
        18: 0.34,
        19: 0.18,
      };
      occupancyRatio = pulses[hour] ?? 0.35;
      operatingStatus = 'operating';
    } else if (dayType === 'weekend' && isWithinHours && hour >= 9 && hour < 17) {
      occupancyRatio = 0.2;
      operatingStatus = 'operating';
    }

    const occupancy =
      occupancyRatio > 0
        ? Math.max(0, Math.min(this.config.peakOccupancy, rng.normal(this.config.peakOccupancy * occupancyRatio, 1.8)))
        : 0;

    const electricityKwh = Math.max(
      0.18,
      this.config.baseElectricityKwh +
        (operatingStatus === 'operating' ? 0.65 + occupancy * 0.08 : 0) +
        rng.normal(0, 0.05),
    );

    const waterLitres = Math.max(
      0,
      this.config.baseWaterLitres +
        occupancy * rng.range(8.1, 9.6) +
        rng.normal(0, operatingStatus === 'closed' ? 0.35 : 5.2),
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
    if (fault === 'night_leak') {
      out.waterLitres += isWithinHours ? rng.range(26, 38) : rng.range(48, 66);
    } else if (fault === 'continuous_leak' || fault === 'slow_drip_leak') {
      out.waterLitres += rng.range(38, 56);
    } else if (fault === 'pipe_burst_leak') {
      out.waterLitres += rng.range(145, 198);
    } else if (fault === 'shared_pipeline_leak') {
      out.waterLitres += rng.range(64, 86);
    } else if (fault === 'exhaust_left_on' && !isWithinHours) {
      out.electricityKwh += rng.range(2.1, 2.9);
    }
    return out;
  }
}
