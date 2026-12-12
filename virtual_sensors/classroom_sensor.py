"""Independent virtual sensor for Zone Z-01: Classroom (SEN-CLS-01). Outputs are SIMULATED."""

from __future__ import annotations

from datetime import datetime
import random
from typing import Tuple

from .base_sensor import BaseVirtualSensor, SensorConfiguration


class ClassroomVirtualSensor(BaseVirtualSensor):
    TIMETABLE = {
        8: 0.72,
        9: 0.88,
        10: 0.94,
        11: 0.86,
        12: 0.14,
        13: 0.78,
        14: 0.89,
        15: 0.76,
        16: 0.54,
    }

    @classmethod
    def default_config(cls, base_seed: int = 202604) -> SensorConfiguration:
        return SensorConfiguration(
            sensor_id="SEN-CLS-01",
            zone_id="classroom",
            zone_name="Classroom",
            zone_code="Z-01",
            operating_start_hour=8,
            operating_end_hour=17,
            peak_occupancy=56,
            base_electricity_kwh=0.55,
            base_water_litres=0.40,
            seed=base_seed + 101,
            schedule_summary="Lectures 08:00-12:00 & 13:00-17:00; lunch recess 12:00-13:00.",
        )

    def _compute_nominal(
        self, ts: datetime, day_type: str, is_within_hours: bool, rng: random.Random
    ) -> Tuple[float, float, float, str]:
        ratio = 0.0
        status = "closed"
        if day_type == "weekday" and is_within_hours:
            friday_scale = 0.65 if ts.weekday() == 4 and ts.hour >= 15 else 1.0
            ratio = self.TIMETABLE.get(ts.hour, 0.55) * friday_scale
            status = "standby" if ts.hour == 12 else "operating"
        elif day_type == "weekend" and is_within_hours and ts.weekday() == 5 and 10 <= ts.hour < 13:
            ratio = 0.22
            status = "operating"
        elif is_within_hours:
            status = "standby"

        occ = max(0.0, min(self.config.peak_occupancy, rng.gauss(self.config.peak_occupancy * ratio, 3.2))) if ratio > 0 else 0.0
        hvac = 2.8 + (occ / max(1, self.config.peak_occupancy)) * 4.4 if status == "operating" else (1.15 if status == "standby" else 0.0)
        elec = max(0.25, self.config.base_electricity_kwh + hvac + rng.gauss(0.0, 0.06 if status == "closed" else 0.24))
        water = max(0.0, self.config.base_water_litres + occ * 0.21 + rng.gauss(0.0, 0.6 if occ > 0 else 0.1))
        return occ, elec, water, status

    def _apply_fault(
        self, occupancy: float, electricity_kwh: float, water_litres: float, operating_status: str,
        fault: str, is_within_hours: bool, rng: random.Random,
    ) -> Tuple[float, float, float, str]:
        if fault == "empty_room_hvac":
            electricity_kwh += rng.uniform(5.4, 6.9) if (not is_within_hours or occupancy < 6) else rng.uniform(2.2, 3.1)
        elif fault == "equipment_surge":
            electricity_kwh += rng.uniform(7.2, 10.4)
        elif fault == "slow_drip_leak":
            water_litres += rng.uniform(18.0, 26.0)
        return occupancy, electricity_kwh, water_litres, operating_status
