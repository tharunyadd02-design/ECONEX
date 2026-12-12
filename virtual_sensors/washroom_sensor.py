"""Independent virtual sensor for Zone Z-03: Washroom (SEN-WSH-03, trunk MAIN-W2). Outputs are SIMULATED."""

from __future__ import annotations

from datetime import datetime
import random
from typing import Tuple

from .base_sensor import BaseVirtualSensor, SensorConfiguration


class WashroomVirtualSensor(BaseVirtualSensor):
    PULSES = {7: 0.25, 8: 0.52, 9: 0.78, 10: 0.68, 11: 0.72, 12: 0.96, 13: 0.88, 14: 0.62, 15: 0.81, 16: 0.74, 17: 0.58, 18: 0.34, 19: 0.18}

    @classmethod
    def default_config(cls, base_seed: int = 202604) -> SensorConfiguration:
        return SensorConfiguration(
            sensor_id="SEN-WSH-03",
            zone_id="washroom",
            zone_name="Washroom",
            zone_code="Z-03",
            operating_start_hour=7,
            operating_end_hour=20,
            peak_occupancy=22,
            base_electricity_kwh=0.32,
            base_water_litres=2.0,
            seed=base_seed + 303,
            schedule_summary="Open 07:00-20:00; class-break water pulses; shared trunk MAIN-W2.",
        )

    def _compute_nominal(
        self, ts: datetime, day_type: str, is_within_hours: bool, rng: random.Random
    ) -> Tuple[float, float, float, str]:
        ratio = 0.0
        status = "closed"
        if day_type == "weekday" and is_within_hours:
            ratio = self.PULSES.get(ts.hour, 0.35)
            status = "operating"
        elif day_type == "weekend" and is_within_hours and 9 <= ts.hour < 17:
            ratio = 0.20
            status = "operating"

        occ = max(0.0, min(self.config.peak_occupancy, rng.gauss(self.config.peak_occupancy * ratio, 1.8))) if ratio > 0 else 0.0
        elec = max(0.18, self.config.base_electricity_kwh + (0.65 + occ * 0.08 if status == "operating" else 0.0) + rng.gauss(0.0, 0.05))
        water = max(0.0, self.config.base_water_litres + occ * rng.uniform(8.1, 9.6) + rng.gauss(0.0, 0.35 if status == "closed" else 5.2))
        return occ, elec, water, status

    def _apply_fault(
        self, occupancy: float, electricity_kwh: float, water_litres: float, operating_status: str,
        fault: str, is_within_hours: bool, rng: random.Random,
    ) -> Tuple[float, float, float, str]:
        if fault == "night_leak":
            water_litres += rng.uniform(26.0, 38.0) if is_within_hours else rng.uniform(48.0, 66.0)
        elif fault in ("continuous_leak", "slow_drip_leak"):
            water_litres += rng.uniform(38.0, 56.0)
        elif fault == "pipe_burst_leak":
            water_litres += rng.uniform(145.0, 198.0)
        elif fault == "shared_pipeline_leak":
            water_litres += rng.uniform(64.0, 86.0)
        elif fault == "exhaust_left_on" and not is_within_hours:
            electricity_kwh += rng.uniform(2.1, 2.9)
        return occupancy, electricity_kwh, water_litres, operating_status
