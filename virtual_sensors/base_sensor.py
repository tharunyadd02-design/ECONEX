"""Base dataclass contracts and deterministic helper routines for ECONEX virtual sensors."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
import hashlib
import random
from typing import Any, Dict, Optional, Tuple


CAMPUS_ZONES = [
    {
        "zone_id": "classroom",
        "code": "Z-01",
        "name": "Classroom",
        "wing": "West Academic Wing · Floor 1",
        "sensor_id": "SEN-CLS-01",
        "water_branch": "BRANCH-W1A",
        "electrical_feeder": "FEEDER-E1",
        "shared_water_group": None,
        "floor_area_sqm": 110.0,
        "max_capacity": 60,
        "min_electricity_per_occupant": 0.045,
        "min_water_per_occupant": 0.05,
        "description": "Scheduled lecture hall with projector array, overhead LED lighting, and split HVAC.",
    },
    {
        "zone_id": "lab",
        "code": "Z-02",
        "name": "Computer Laboratory",
        "wing": "West Academic Wing · Floor 2",
        "sensor_id": "SEN-LAB-02",
        "water_branch": "BRANCH-W1B",
        "electrical_feeder": "FEEDER-E2",
        "shared_water_group": None,
        "floor_area_sqm": 145.0,
        "max_capacity": 48,
        "min_electricity_per_occupant": 0.14,
        "min_water_per_occupant": 0.06,
        "description": "48 workstation benches plus persistent local server rack, UPS, and cooling load.",
    },
    {
        "zone_id": "washroom",
        "code": "Z-03",
        "name": "Washroom",
        "wing": "Central Utility Core · Ground",
        "sensor_id": "SEN-WSH-03",
        "water_branch": "MAIN-W2 (Shared Trunk)",
        "electrical_feeder": "FEEDER-E3",
        "shared_water_group": "MAIN-W2",
        "floor_area_sqm": 58.0,
        "max_capacity": 24,
        "min_electricity_per_occupant": 0.03,
        "min_water_per_occupant": 4.0,
        "description": "High-frequency sanitary core sharing supply trunk MAIN-W2 with the campus canteen.",
    },
    {
        "zone_id": "seminar",
        "code": "Z-04",
        "name": "Seminar Hall",
        "wing": "East Common Wing · Floor 2",
        "sensor_id": "SEN-SEM-04",
        "water_branch": "BRANCH-W3",
        "electrical_feeder": "FEEDER-E4",
        "shared_water_group": None,
        "floor_area_sqm": 290.0,
        "max_capacity": 160,
        "min_electricity_per_occupant": 0.075,
        "min_water_per_occupant": 0.35,
        "description": "Event-driven auditorium with stage AV, chiller unit, and refreshment pantry.",
    },
    {
        "zone_id": "canteen",
        "code": "Z-05",
        "name": "Canteen",
        "wing": "East Common Wing · Ground",
        "sensor_id": "SEN-CNT-05",
        "water_branch": "MAIN-W2 (Shared Trunk)",
        "electrical_feeder": "FEEDER-E5",
        "shared_water_group": "MAIN-W2",
        "floor_area_sqm": 260.0,
        "max_capacity": 220,
        "min_electricity_per_occupant": 0.07,
        "min_water_per_occupant": 0.85,
        "description": "Campus dining kitchen with triple meal peaks, cold-chain refrigeration, and shared water trunk MAIN-W2.",
    },
]

ZONE_BY_ID = {z["zone_id"]: z for z in CAMPUS_ZONES}

FAULT_LABELS: Dict[str, str] = {
    "none": "Nominal baseline (SIMULATED)",
    "empty_room_hvac": "Simulated empty-room HVAC/lighting waste",
    "equipment_surge": "Simulated equipment power surge",
    "overnight_workstations": "Simulated overnight workstations left on",
    "compute_spike": "Simulated unscheduled compute load",
    "slow_drip_leak": "SIMULATED LEAKAGE SCENARIO (slow drip)",
    "night_leak": "SIMULATED LEAKAGE SCENARIO (night-time flow)",
    "continuous_leak": "SIMULATED LEAKAGE SCENARIO (continuous flow)",
    "pipe_burst_leak": "SIMULATED LEAKAGE SCENARIO (high-flow burst)",
    "shared_pipeline_leak": "SIMULATED LEAKAGE SCENARIO (shared trunk MAIN-W2)",
    "valve_drip_leak": "SIMULATED LEAKAGE SCENARIO (stuck valve drip)",
    "exhaust_left_on": "Simulated exhaust fan left running",
    "kitchen_equipment_left_on": "Simulated kitchen ovens left energized",
    "unscheduled_event_load": "Simulated unscheduled hall load",
}


@dataclass
class SensorConfiguration:
    sensor_id: str
    zone_id: str
    zone_name: str
    zone_code: str
    status: str = "running"
    operating_start_hour: int = 8
    operating_end_hour: int = 18
    sampling_interval_minutes: int = 60
    day_type_override: str = "auto"
    peak_occupancy: int = 50
    base_electricity_kwh: float = 0.6
    base_water_litres: float = 0.5
    active_fault: str = "none"
    fault_started_at: Optional[str] = None
    seed: int = 202604
    schedule_summary: str = ""
    updated_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"))

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class SensorReadingRecord:
    id: str
    sensor_id: str
    zone_id: str
    timestamp: str
    occupancy: int
    electricity_kwh: float
    water_litres: float
    operating_status: str
    day_type: str
    operating_hours: str
    sensor_status: str
    data_source: str = "simulation"  # Always SIMULATED for virtual sensor emissions
    scenario_label: str = "Nominal baseline (SIMULATED)"
    is_duplicate: int = 0
    is_outlier_flag: int = 0
    quality_note: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def resolve_day_type(ts: datetime, override: str = "auto") -> str:
    if override in ("weekday", "weekend", "holiday"):
        return override
    return "weekend" if ts.weekday() >= 5 else "weekday"


def make_step_rng(seed: int, sensor_id: str, ts: datetime) -> random.Random:
    token = f"{seed}:{sensor_id}:{ts.strftime('%Y%m%d%H%M')}".encode("utf-8")
    digest = hashlib.sha256(token).hexdigest()[:16]
    return random.Random(int(digest, 16))


class BaseVirtualSensor(ABC):
    """Independent reproducible virtual campus sensor."""

    def __init__(self, config: Optional[SensorConfiguration] = None, base_seed: int = 202604) -> None:
        self.config = config if config is not None else self.default_config(base_seed)

    @classmethod
    @abstractmethod
    def default_config(cls, base_seed: int = 202604) -> SensorConfiguration:
        raise NotImplementedError

    @abstractmethod
    def _compute_nominal(
        self, ts: datetime, day_type: str, is_within_hours: bool, rng: random.Random
    ) -> Tuple[float, float, float, str]:
        """Return (occupancy, electricity_kwh_per_hour, water_litres_per_hour, operating_status)."""
        raise NotImplementedError

    @abstractmethod
    def _apply_fault(
        self,
        occupancy: float,
        electricity_kwh: float,
        water_litres: float,
        operating_status: str,
        fault: str,
        is_within_hours: bool,
        rng: random.Random,
    ) -> Tuple[float, float, float, str]:
        raise NotImplementedError

    def start(self) -> None:
        self.config.status = "running"

    def pause(self) -> None:
        self.config.status = "paused"

    def reset(self, base_seed: int = 202604) -> SensorConfiguration:
        self.config = self.default_config(base_seed)
        return self.config

    def generate(
        self,
        timestamp: datetime,
        global_day_type: str = "auto",
        fault_override: Optional[str] = None,
    ) -> SensorReadingRecord:
        utc_ts = timestamp.astimezone(timezone.utc) if timestamp.tzinfo else timestamp.replace(tzinfo=timezone.utc)
        override = self.config.day_type_override if self.config.day_type_override != "auto" else global_day_type
        day_type = resolve_day_type(utc_ts, override)
        is_within = (
            day_type != "holiday"
            and self.config.operating_start_hour <= utc_ts.hour < self.config.operating_end_hour
        )
        rng = make_step_rng(self.config.seed, self.config.sensor_id, utc_ts)
        occ, elec, water, op_status = self._compute_nominal(utc_ts, day_type, is_within, rng)
        fault = fault_override if fault_override is not None else self.config.active_fault
        occ, elec, water, op_status = self._apply_fault(occ, elec, water, op_status, fault, is_within, rng)

        scale = self.config.sampling_interval_minutes / 60.0
        iso_ts = utc_ts.strftime("%Y-%m-%dT%H:%M:%S.000Z")
        compact = utc_ts.strftime("%Y%m%d%H%M%S")
        return SensorReadingRecord(
            id=f"sim_{self.config.sensor_id.lower()}_{compact}",
            sensor_id=self.config.sensor_id,
            zone_id=self.config.zone_id,
            timestamp=iso_ts,
            occupancy=max(0, int(round(occ))),
            electricity_kwh=round(max(0.05, elec * scale), 2),
            water_litres=round(max(0.0, water * scale), 2),
            operating_status=op_status,
            day_type=day_type,
            operating_hours=f"{self.config.operating_start_hour:02d}:00-{self.config.operating_end_hour:02d}:00",
            sensor_status=self.config.status,
            data_source="simulation",
            scenario_label=FAULT_LABELS.get(fault, "Simulated reading"),
        )
