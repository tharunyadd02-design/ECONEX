"""Orchestrator coordinating all five independent virtual campus sensors."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

from .base_sensor import BaseVirtualSensor, SensorConfiguration, SensorReadingRecord
from .canteen_sensor import CanteenVirtualSensor
from .classroom_sensor import ClassroomVirtualSensor
from .lab_sensor import LabVirtualSensor
from .seminar_sensor import SeminarVirtualSensor
from .washroom_sensor import WashroomVirtualSensor

ZONE_ORDER = ["classroom", "lab", "washroom", "seminar", "canteen"]


class SensorManager:
    def __init__(self, configs: Optional[List[SensorConfiguration]] = None, global_seed: int = 202604) -> None:
        by_zone = {c.zone_id: c for c in (configs or [])}
        self.sensors: Dict[str, BaseVirtualSensor] = {
            "classroom": ClassroomVirtualSensor(by_zone.get("classroom"), global_seed),
            "lab": LabVirtualSensor(by_zone.get("lab"), global_seed),
            "washroom": WashroomVirtualSensor(by_zone.get("washroom"), global_seed),
            "seminar": SeminarVirtualSensor(by_zone.get("seminar"), global_seed),
            "canteen": CanteenVirtualSensor(by_zone.get("canteen"), global_seed),
        }

    def list_configs(self) -> List[SensorConfiguration]:
        return [self.sensors[z].config for z in ZONE_ORDER]

    def emit_tick(self, timestamp: datetime, global_day_type: str = "auto") -> List[SensorReadingRecord]:
        return [
            self.sensors[z].generate(timestamp, global_day_type)
            for z in ZONE_ORDER
            if self.sensors[z].config.status == "running"
        ]

    def set_fault(self, zone_id: str, fault: str, clock_iso: Optional[str] = None) -> SensorConfiguration:
        sensor = self.sensors[zone_id]
        sensor.config.active_fault = fault
        sensor.config.fault_started_at = None if fault == "none" else (clock_iso or datetime.now(timezone.utc).isoformat())
        return sensor.config

    def clear_faults(self) -> None:
        for sensor in self.sensors.values():
            sensor.config.active_fault = "none"
            sensor.config.fault_started_at = None

    def generate_history(
        self,
        anchor_end: datetime,
        hours: int = 168,
        global_seed: int = 202604,
        include_demo_faults: bool = True,
    ) -> List[SensorReadingRecord]:
        for sensor in self.sensors.values():
            sensor.reset(global_seed)
        start = anchor_end - timedelta(hours=hours - 1)
        out: List[SensorReadingRecord] = []
        for i in range(hours):
            ts = start + timedelta(hours=i)
            hours_from_end = hours - 1 - i
            for z in ZONE_ORDER:
                fault = "none"
                if include_demo_faults:
                    if z == "classroom" and 6 <= hours_from_end <= 20 and 1 <= ts.hour <= 4:
                        fault = "empty_room_hvac"
                    elif z == "lab" and 8 <= hours_from_end <= 26 and (ts.hour >= 22 or ts.hour <= 1):
                        fault = "overnight_workstations"
                    elif z == "washroom" and hours_from_end <= 4:
                        fault = "night_leak"
                out.append(self.sensors[z].generate(ts, "auto", fault_override=fault))
        if include_demo_faults:
            self.set_fault("washroom", "night_leak", (anchor_end - timedelta(hours=4)).isoformat())
        return out
