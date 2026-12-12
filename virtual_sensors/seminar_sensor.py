"""Independent virtual sensor for Zone Z-04: Seminar Hall (SEN-SEM-04). Outputs are SIMULATED."""

from __future__ import annotations

from datetime import datetime
import random
from typing import Tuple

from .base_sensor import BaseVirtualSensor, SensorConfiguration


class SeminarVirtualSensor(BaseVirtualSensor):
    @classmethod
    def default_config(cls, base_seed: int = 202604) -> SensorConfiguration:
        return SensorConfiguration(
            sensor_id="SEN-SEM-04",
            zone_id="seminar",
            zone_name="Seminar Hall",
            zone_code="Z-04",
            operating_start_hour=9,
            operating_end_hour=18,
            peak_occupancy=148,
            base_electricity_kwh=0.85,
            base_water_litres=1.10,
            seed=base_seed + 404,
            schedule_summary="Scheduled events Mon/Wed/Fri 10-12 & 14-16; Tue/Thu 14-16; standby otherwise.",
        )

    @staticmethod
    def _has_event(weekday: int, hour: int, day_type: str) -> bool:
        if day_type == "holiday":
            return False
        if day_type == "weekday":
            if weekday in (0, 2, 4) and ((10 <= hour < 12) or (14 <= hour < 16)):
                return True
            if weekday in (1, 3) and 14 <= hour < 16:
                return True
            return False
        return weekday == 5 and 11 <= hour < 13

    def _compute_nominal(
        self, ts: datetime, day_type: str, is_within_hours: bool, rng: random.Random
    ) -> Tuple[float, float, float, str]:
        is_event = is_within_hours and self._has_event(ts.weekday(), ts.hour, day_type)
        is_prep = is_within_hours and not is_event and (
            self._has_event(ts.weekday(), ts.hour + 1, day_type) or self._has_event(ts.weekday(), ts.hour - 1, day_type)
        )
        occ = 0.0
        status = "closed"
        if is_event:
            ratio = 0.58 if day_type == "weekend" else 0.78
            occ = max(20.0, min(self.config.peak_occupancy, rng.gauss(self.config.peak_occupancy * ratio, 12.0)))
            status = "event"
        elif is_prep:
            occ = max(0.0, rng.gauss(8.0, 2.5))
            status = "standby"
        elif is_within_hours:
            status = "standby"

        extra_e = 11.5 + occ * 0.095 if status == "event" else (3.2 if (status == "standby" and is_prep) else (0.45 if status == "standby" else 0.0))
        extra_w = occ * 0.72 if status == "event" else (11.0 if (status == "standby" and is_prep) else 0.0)
        elec = max(0.4, self.config.base_electricity_kwh + extra_e + rng.gauss(0.0, 0.9 if status == "event" else 0.1))
        water = max(0.0, self.config.base_water_litres + extra_w + rng.gauss(0.0, 4.5 if status == "event" else 0.25))
        return occ, elec, water, status

    def _apply_fault(
        self, occupancy: float, electricity_kwh: float, water_litres: float, operating_status: str,
        fault: str, is_within_hours: bool, rng: random.Random,
    ) -> Tuple[float, float, float, str]:
        if fault in ("empty_room_hvac", "unscheduled_event_load"):
            electricity_kwh += rng.uniform(13.5, 18.2) if occupancy < 15 else rng.uniform(6.2, 8.8)
        elif fault in ("valve_drip_leak", "slow_drip_leak"):
            water_litres += rng.uniform(29.0, 43.0)
        elif fault == "pipe_burst_leak":
            water_litres += rng.uniform(130.0, 175.0)
        return occupancy, electricity_kwh, water_litres, operating_status
