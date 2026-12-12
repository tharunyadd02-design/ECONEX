import type { DayType, OperatingStatus, ScenarioFaultType, SensorConfig } from '../../shared/types.ts';
import { BaseVirtualSensor, FAULT_LABELS } from './base_sensor.ts';
import type { ZoneSampleComputation } from './base_sensor.ts';
import type { SeededRandom } from './prng.ts';

export function createDefaultLabConfig(seed = 202604): SensorConfig {
  return {
    sensorId: 'SEN-LAB-02',
    zoneId: 'lab',
    zoneName: 'Computer Laboratory',
    zoneCode: 'Z-02',
    status: 'running',
    operatingStartHour: 8,
    operatingEndHour: 18,
    samplingIntervalMinutes: 60,
    dayTypeOverride: 'auto',
    peakOccupancy: 46,
    baseElectricityKwh: 3.45,
    baseWaterLitres: 0.7,
    activeFault: 'none',
    faultStartedAt: null,
    seed: seed + 202,
    scheduleSummary: 'Practicals 08:00–18:00; persistent server rack, UPS & rack cooling (~3.45 kWh) when empty.',
    updatedAt: new Date().toISOString(),
  };
}

export class LabVirtualSensor extends BaseVirtualSensor {
  constructor(config?: SensorConfig) {
    super(config ?? createDefaultLabConfig(), 0x29c4d7);
  }

  defaultConfig(seed: number): SensorConfig {
    return createDefaultLabConfig(seed);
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
    let operatingStatus: OperatingStatus = 'standby';

    if (dayType === 'weekday' && isWithinHours) {
      const profile: Record<number, number> = {
        8: 0.48,
        9: 0.84,
        10: 0.95,
        11: 0.92,
        12: 0.36,
        13: 0.82,
        14: 0.96,
        15: 0.91,
        16: 0.78,
        17: 0.56,
      };
      occupancyRatio = profile[hour] ?? 0.5;
      operatingStatus = 'operating';
    } else if (dayType === 'weekend' && dow === 6 && hour >= 10 && hour < 15) {
      occupancyRatio = 0.28;
      operatingStatus = 'operating';
    } else {
      // Lab remains in persistent standby because server racks & network core run continuously
      operatingStatus = 'standby';
    }

    const occupancy =
      occupancyRatio > 0
        ? Math.max(0, Math.min(this.config.peakOccupancy, rng.normal(this.config.peakOccupancy * occupancyRatio, 2.8)))
        : 0;

    // Gentle thermal modulation for server cooling even at occupancy 0
    const ambientCoolingWave = 0.28 * Math.sin(((hour - 9) / 24) * Math.PI * 2);
    const workstationLoad =
      operatingStatus === 'operating'
        ? 3.6 + occupancy * 0.22
        : 0.15;

    const electricityKwh = Math.max(
      2.1,
      this.config.baseElectricityKwh + ambientCoolingWave + workstationLoad + rng.normal(0, 0.34),
    );

    const waterLitres = Math.max(
      0,
      this.config.baseWaterLitres + occupancy * 0.26 + rng.normal(0, occupancy > 0 ? 0.55 : 0.12),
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
    if (fault === 'overnight_workstations') {
      if (!isWithinHours || nominal.occupancy < 5) {
        out.electricityKwh += rng.range(9.4, 12.2);
      } else {
        out.electricityKwh += rng.range(3.5, 5.2);
      }
    } else if (fault === 'compute_spike' || fault === 'equipment_surge') {
      out.electricityKwh += rng.range(10.8, 14.6);
    } else if (fault === 'slow_drip_leak') {
      out.waterLitres += rng.range(22, 34);
    }
    return out;
  }
}
