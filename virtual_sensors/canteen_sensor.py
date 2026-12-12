"""Independent virtual sensor for Zone Z-05: Canteen (SEN-CNT-05, trunk MAIN-W2). Outputs are SIMULATED."""

from __future__ import annotations

from datetime import datetime
import math
import random
from typing import Tuple

from .base_sensor import BaseVirtualSensor, SensorConfiguration


class CanteenVirtualSensor(BaseVirtualSensor):
    MEAL_CURVE = {7: 0.42, 8: 0.68, 9: 0.44, 10: 0.24, 11: 0.56, 12: 0.94, 13: 0.98, 14: 0.52, 15: 0.26, 16: 0.64, 17: 0.58, 18: 0.36, 19: 0.20}

    @classmethod
    def default_config(cls, base_seed: int = 202604) -> SensorConfiguration:
        return SensorConfiguration(
            sensor_id="SEN-CNT-05",
            zone_id="canteen",
            zone_name="Canteen",
            zone_code="Z-05",
            operating_start_hour=7,
            operating_end_hour=20,
            peak_occupancy=210,
            base_electricity_kwh=3.10,
            base_water_litres=3.20,
            seed=base_seed + 505,
            schedule_summary="Meals 07-09, 12-14 (lunch peak), 16-18; cold-chain 3.1 kWh; shared trunk MAIN-W2.",
        )

    def _compute_nominal(
        self, ts: datetime, day_type: str, is_within_hours: bool, rng: random.Random
    ) -> Tuple[float, float, float, str]:
        ratio = 0.0
        prep = 0.0
        status = "closed"
        if day_type == "weekday" and is_within_hours:
            ratio = self.MEAL_CURVE.get(ts.hour, 0.2)
            prep = 1.35 if ts.hour in (12, 13) else (1.0 if ts.hour in (7, 11, 14, 18) else 0.4)
            status = "operating"
        elif day_type == "weekend" and is_within_hours and 8 <= ts.hour < 17:
            ratio = 0.36 if ts.hour in (12, 13) else 0.16
            prep = 0.5 if ts.hour in (12, 13) else 0.2
            status = "operating"

        occ = max(0.0, min(self.config.peak_occupancy, rng.gauss(self.config.peak_occupancy * ratio, 9.5))) if ratio > 0 else 0.0
        fridge_cycle = 0.22 * math.cos((ts.hour / 6.0) * math.pi)
        elec = max(2.2, self.config.base_electricity_kwh + fridge_cycle + (5.2 * prep + occ * 0.088 if status == "operating" else 0.0) + rng.gauss(0.0, 0.85 if status == "operating" else 0.18))
        water = max(0.0, self.config.base_water_litres + (38.0 * prep + occ * 1.18 if status == "operating" else 0.0) + rng.gauss(0.0, 11.5 if status == "operating" else 0.55))
        return occ, elec, water, status

    def _apply_fault(
        self, occupancy: float, electricity_kwh: float, water_litres: float, operating_status: str,
        fault: str, is_within_hours: bool, rng: random.Random,
    ) -> Tuple[float, float, float, str]:
        if fault == "continuous_leak":
            water_litres += rng.uniform(72.0, 104.0)
        elif fault == "night_leak":
            water_litres += rng.uniform(35.0, 50.0) if is_within_hours else rng.uniform(78.0, 112.0)
        elif fault == "pipe_burst_leak":
            water_litres += rng.uniform(185.0, 255.0)
        elif fault == "shared_pipeline_leak":
            water_litres += rng.uniform(76.0, 102.0)
        elif fault == "kitchen_equipment_left_on" and not is_within_hours:
            electricity_kwh += rng.uniform(10.8, 14.4)
        elif fault == "equipment_surge":
            electricity_kwh += rng.uniform(12.5, 17.5)
        return occupancy, electricity_kwh, water_litres, operating_status
