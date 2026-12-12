import type { DayType, ScenarioFaultType, SensorConfig, SensorReading, ZoneId } from '../../shared/types.ts';
import type { BaseVirtualSensor } from './base_sensor.ts';
import { CanteenVirtualSensor, createDefaultCanteenConfig } from './canteen_sensor.ts';
import { ClassroomVirtualSensor, createDefaultClassroomConfig } from './classroom_sensor.ts';
import { createDefaultLabConfig, LabVirtualSensor } from './lab_sensor.ts';
import { createDefaultSeminarConfig, SeminarVirtualSensor } from './seminar_sensor.ts';
import { createDefaultWashroomConfig, WashroomVirtualSensor } from './washroom_sensor.ts';

export const ZONE_ORDER: ZoneId[] = ['classroom', 'lab', 'washroom', 'seminar', 'canteen'];

export class SensorManager {
  private sensors: Record<ZoneId, BaseVirtualSensor>;

  constructor(configs?: SensorConfig[], globalSeed = 202604) {
    const byZone = new Map<ZoneId, SensorConfig>();
    for (const c of configs ?? []) {
      byZone.set(c.zoneId, c);
    }
    this.sensors = {
      classroom: new ClassroomVirtualSensor(byZone.get('classroom') ?? createDefaultClassroomConfig(globalSeed)),
      lab: new LabVirtualSensor(byZone.get('lab') ?? createDefaultLabConfig(globalSeed)),
      washroom: new WashroomVirtualSensor(byZone.get('washroom') ?? createDefaultWashroomConfig(globalSeed)),
      seminar: new SeminarVirtualSensor(byZone.get('seminar') ?? createDefaultSeminarConfig(globalSeed)),
      canteen: new CanteenVirtualSensor(byZone.get('canteen') ?? createDefaultCanteenConfig(globalSeed)),
    };
  }

  getConfigs(): SensorConfig[] {
    return ZONE_ORDER.map((z) => ({ ...this.sensors[z].config }));
  }

  getConfig(zoneId: ZoneId): SensorConfig {
    return { ...this.sensors[zoneId].config };
  }

  updateConfig(zoneId: ZoneId, patch: Partial<SensorConfig>): SensorConfig {
    const current = this.sensors[zoneId].config;
    const next: SensorConfig = {
      ...current,
      ...patch,
      sensorId: current.sensorId,
      zoneId: current.zoneId,
      zoneName: current.zoneName,
      zoneCode: current.zoneCode,
      updatedAt: new Date().toISOString(),
    };
    this.sensors[zoneId].config = next;
    return { ...next };
  }

  resetSensor(zoneId: ZoneId, globalSeed: number): SensorConfig {
    const fresh = this.sensors[zoneId].defaultConfig(globalSeed);
    this.sensors[zoneId].config = fresh;
    return { ...fresh };
  }

  resetAll(globalSeed: number): SensorConfig[] {
    return ZONE_ORDER.map((z) => this.resetSensor(z, globalSeed));
  }

  setAllStatus(status: 'running' | 'paused'): SensorConfig[] {
    return ZONE_ORDER.map((z) => this.updateConfig(z, { status }));
  }

  setFault(zoneId: ZoneId, fault: ScenarioFaultType, clockIso: string): SensorConfig {
    return this.updateConfig(zoneId, {
      activeFault: fault,
      faultStartedAt: fault === 'none' ? null : clockIso,
    });
  }

  clearAllFaults(): SensorConfig[] {
    return ZONE_ORDER.map((z) => this.updateConfig(z, { activeFault: 'none', faultStartedAt: null }));
  }

  emitForZone(
    zoneId: ZoneId,
    timestamp: Date,
    globalDayTypeOverride: DayType | 'auto' = 'auto',
    faultOverride?: ScenarioFaultType,
  ): SensorReading {
    return this.sensors[zoneId].generate(timestamp, globalDayTypeOverride, faultOverride);
  }

  emitActiveTick(
    timestamp: Date,
    globalDayTypeOverride: DayType | 'auto' = 'auto',
  ): SensorReading[] {
    const readings: SensorReading[] = [];
    for (const zoneId of ZONE_ORDER) {
      if (this.sensors[zoneId].config.status === 'running') {
        readings.push(this.sensors[zoneId].generate(timestamp, globalDayTypeOverride));
      }
    }
    return readings;
  }

  // Generate reproducible 7-day baseline history ending at anchorEnd, including 3 subtle realistic
  // simulated fault windows in the trailing 24 hours so ML and leakage engines yield real detections.
  generateInitialHistory(
    anchorEnd: Date,
    hours = 168,
    globalSeed = 202604,
    includeDemoFaults = true,
  ): SensorReading[] {
    this.resetAll(globalSeed);
    const readings: SensorReading[] = [];
    const startMs = anchorEnd.getTime() - (hours - 1) * 3600_000;

    for (let i = 0; i < hours; i++) {
      const ts = new Date(startMs + i * 3600_000);
      const hoursFromEnd = hours - 1 - i;

      for (const zoneId of ZONE_ORDER) {
        let fault: ScenarioFaultType = 'none';
        if (includeDemoFaults) {
          // 1) Empty Classroom HVAC left running late previous night (hours 01:00-04:00)
          const h = ts.getUTCHours();
          if (zoneId === 'classroom' && hoursFromEnd >= 6 && hoursFromEnd <= 20 && (h >= 1 && h <= 4)) {
            fault = 'empty_room_hvac';
          }
          // 2) Computer Lab workstations left running overnight (22:00-02:00)
          if (zoneId === 'lab' && hoursFromEnd >= 8 && hoursFromEnd <= 26 && (h >= 22 || h <= 1)) {
            fault = 'overnight_workstations';
          }
          // 3) Persistent possible water leakage pattern in Washroom across trailing 5 hours
          if (zoneId === 'washroom' && hoursFromEnd <= 4) {
            fault = 'night_leak';
          }
        }
        readings.push(this.sensors[zoneId].generate(ts, 'auto', fault));
      }
    }

    if (includeDemoFaults) {
      this.setFault('washroom', 'night_leak', new Date(anchorEnd.getTime() - 4 * 3600_000).toISOString());
    }

    return readings;
  }
}
