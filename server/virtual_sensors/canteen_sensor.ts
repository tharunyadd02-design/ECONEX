import type { DayType, OperatingStatus, ScenarioFaultType, SensorConfig } from '../../shared/types.ts';
import { BaseVirtualSensor, FAULT_LABELS } from './base_sensor.ts';
import type { ZoneSampleComputation } from './base_sensor.ts';
import type { SeededRandom } from './prng.ts';

export function createDefaultCanteenConfig(seed = 202604): SensorConfig {
  return {
    sensorId: 'SEN-CNT-05',
    zoneId: 'canteen',
    zoneName: 'Canteen',
    zoneCode: 'Z-05',
    status: 'running',
    operatingStartHour: 7,
    operatingEndHour: 20,
    samplingIntervalMinutes: 60,
    dayTypeOverride: 'auto',
    peakOccupancy: 210,
    baseElectricityKwh: 3.1,
    baseWaterLitres: 3.2,
    activeFault: 'none',
    faultStartedAt: null,
    seed: seed + 505,
    scheduleSummary: 'Meals 07–09 (breakfast), 12–14 (lunch peak), 16–18 (snacks); cold-chain 3.1 kWh; trunk MAIN-W2.',
    updatedAt: new Date().toISOString(),
  };
}

export class CanteenVirtualSensor extends BaseVirtualSensor {
  constructor(config?: SensorConfig) {
    super(config ?? createDefaultCanteenConfig(), 0x5f29c3);
  }

  defaultConfig(seed: number): SensorConfig {
    return createDefaultCanteenConfig(seed);
  }

  protected computeNominalSample(
    timestamp: Date,
    dayType: DayType,
    isWithinHours: boolean,
    rng: SeededRandom,
  ): Omit<ZoneSampleComputation, 'scenarioLabel'> {
    const hour = timestamp.getUTCHours();
    let occupancyRatio = 0;
    let kitchenPrepFactor = 0;
    let operatingStatus: OperatingStatus = 'closed';

    if (dayType === 'weekday' && isWithinHours) {
      const mealCurve: Record<number, number> = {
        7: 0.42,
        8: 0.68,
        9: 0.44,
        10: 0.24,
        11: 0.56,
        12: 0.94,
        13: 0.98,
        14: 0.52,
        15: 0.26,
        16: 0.64,
        17: 0.58,
        18: 0.36,
        19: 0.2,
      };
      occupancyRatio = mealCurve[hour] ?? 0.2;
      // Extra dishwashing & cooking draw during meal prep/cleanup hours
      kitchenPrepFactor = hour === 7 || hour === 11 || hour === 14 || hour === 18 ? 1.0 : hour === 12 || hour === 13 ? 1.35 : 0.4;
      operatingStatus = 'operating';
    } else if (dayType === 'weekend' && isWithinHours && hour >= 8 && hour < 17) {
      occupancyRatio = hour === 12 || hour === 13 ? 0.36 : 0.16;
      kitchenPrepFactor = hour === 12 || hour === 13 ? 0.5 : 0.2;
      operatingStatus = 'operating';
    }

    const occupancy =
      occupancyRatio > 0
        ? Math.max(0, Math.min(this.config.peakOccupancy, rng.normal(this.config.peakOccupancy * occupancyRatio, 9.5)))
        : 0;

    // Continuous commercial refrigeration stays on overnight (normal cold-chain load)
    const fridgeCycle = 0.22 * Math.cos((hour / 6) * Math.PI);
    const electricityKwh = Math.max(
      2.2,
      this.config.baseElectricityKwh +
        fridgeCycle +
        (operatingStatus === 'operating' ? 5.2 * kitchenPrepFactor + occupancy * 0.088 : 0) +
        rng.normal(0, operatingStatus === 'operating' ? 0.85 : 0.18),
    );

    const waterLitres = Math.max(
      0,
      this.config.baseWaterLitres +
        (operatingStatus === 'operating' ? 38 * kitchenPrepFactor + occupancy * 1.18 : 0) +
        rng.normal(0, operatingStatus === 'operating' ? 11.5 : 0.55),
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
    if (fault === 'continuous_leak') {
      out.waterLitres += rng.range(72, 104);
    } else if (fault === 'night_leak') {
      out.waterLitres += isWithinHours ? rng.range(35, 50) : rng.range(78, 112);
    } else if (fault === 'pipe_burst_leak') {
      out.waterLitres += rng.range(185, 255);
    } else if (fault === 'shared_pipeline_leak') {
      out.waterLitres += rng.range(76, 102);
    } else if (fault === 'kitchen_equipment_left_on' && !isWithinHours) {
      out.electricityKwh += rng.range(10.8, 14.4);
    } else if (fault === 'equipment_surge') {
      out.electricityKwh += rng.range(12.5, 17.5);
    }
    return out;
  }
}
