"""Independent virtual sensor for Zone Z-02: Computer Laboratory (SEN-LAB-02). Outputs are SIMULATED."""

from __future__ import annotations

from datetime import datetime
import math
import random
from typing import Tuple

from .base_sensor import BaseVirtualSensor, SensorConfiguration


class LabVirtualSensor(BaseVirtualSensor):
    PROFILE = {8: 0.48, 9: 0.84, 10: 0.95, 11: 0.92, 12: 0.36, 13: 0.82, 14: 0.96, 15: 0.91, 16: 0.78, 17: 0.56}

    @classmethod
    def default_config(cls, base_seed: int = 202604) -> SensorConfiguration:
        return SensorConfiguration(
            sensor_id="SEN-LAB-02",
            zone_id="lab",
            zone_name="Computer Laboratory",
            zone_code="Z-02",
            operating_start_hour=8,
            operating_end_hour=18,
            peak_occupancy=46,
            base_electricity_kwh=3.45,
            base_water_litres=0.70,
            seed=base_seed + 202,
            schedule_summary="Practicals 08:00-18:00; persistent server rack, UPS & rack cooling (~3.45 kWh) when empty.",
        )

    def _compute_nominal(
        self, ts: datetime, day_type: str, is_within_hours: bool, rng: random.Random
    ) -> Tuple[float, float, float, str]:
        ratio = 0.0
        status = "standby"
        if day_type == "weekday" and is_within_hours:
            ratio = self.PROFILE.get(ts.hour, 0.5)
            status = "operating"
        elif day_type == "weekend" and ts.weekday() == 5 and 10 <= ts.hour < 15:
            ratio = 0.28
            status = "operating"

        occ = max(0.0, min(self.config.peak_occupancy, rng.gauss(self.config.peak_occupancy * ratio, 2.8))) if ratio > 0 else 0.0
        cooling_wave = 0.28 * math.sin(((ts.hour - 9) / 24.0) * math.pi * 2.0)
        workstations = 3.6 + occ * 0.22 if status == "operating" else 0.15
        elec = max(2.1, self.config.base_electricity_kwh + cooling_wave + workstations + rng.gauss(0.0, 0.34))
        water = max(0.0, self.config.base_water_litres + occ * 0.26 + rng.gauss(0.0, 0.55 if occ > 0 else 0.12))
        return occ, elec, water, status

    def _apply_fault(
        self, occupancy: float, electricity_kwh: float, water_litres: float, operating_status: str,
        fault: str, is_within_hours: bool, rng: random.Random,
    ) -> Tuple[float, float, float, str]:
        if fault == "overnight_workstations":
            electricity_kwh += rng.uniform(9.4, 12.2) if (not is_within_hours or occupancy < 5) else rng.uniform(3.5, 5.2)
        elif fault in ("compute_spike", "equipment_surge"):
            electricity_kwh += rng.uniform(10.8, 14.6)
        elif fault == "slow_drip_leak":
            water_litres += rng.uniform(22.0, 34.0)
        return occupancy, electricity_kwh, water_litres, operating_status
