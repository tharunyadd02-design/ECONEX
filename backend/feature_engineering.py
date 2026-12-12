"""Contextual statistical baseline builder and temporal feature engineering using Pandas and NumPy."""

from __future__ import annotations

from typing import Any, Dict, Tuple
import numpy as np
import pandas as pd

FEATURE_COLUMNS = [
    "value_raw",
    "contextual_residual",
    "contextual_robust_z",
    "value_to_expected_ratio",
    "hour_sin",
    "hour_cos",
    "dow_sin",
    "dow_cos",
    "day_type_code",
    "occupancy_norm",
    "operating_status_code",
    "is_unoccupied_draw_ratio",
    "trailing_mean_3h_ratio",
    "trailing_delta_1h_z",
]

MAX_OCC = {"classroom": 60.0, "lab": 48.0, "washroom": 24.0, "seminar": 160.0, "canteen": 220.0}
DAY_CODES = {"weekday": 0.0, "weekend": 1.0, "holiday": 2.0}
STATUS_CODES = {"closed": 0.0, "standby": 1.0, "operating": 2.0, "event": 3.0}


def _floor_std(zone_id: str, resource: str) -> float:
    if resource == "electricity":
        return 0.95 if zone_id in ("canteen", "seminar") else (0.55 if zone_id == "lab" else 0.35)
    return 9.5 if zone_id == "canteen" else (4.5 if zone_id == "washroom" else (3.2 if zone_id == "seminar" else 1.4))


def _robust_stat(values: np.ndarray, floor: float) -> Tuple[float, float, int]:
    med = float(np.median(values))
    mad = float(np.median(np.abs(values - med)))
    q1, q3 = float(np.percentile(values, 25)), float(np.percentile(values, 75))
    mad_std = mad * 1.4826
    iqr_std = (q3 - q1) / 1.349
    std = max(floor, mad_std if mad_std > 0.01 else (iqr_std if iqr_std > 0.01 else float(np.std(values)) * 0.7))
    return med, std, int(len(values))


def build_contextual_baselines(df: pd.DataFrame, resource: str) -> Dict[str, Any]:
    col = "electricity_kwh" if resource == "electricity" else "water_litres"
    work = df.copy()
    ts = pd.to_datetime(work["timestamp"], utc=True)
    work["_hour"] = ts.dt.hour
    work["_block"] = work["_hour"] // 2
    tables: Dict[str, Dict[Any, Tuple[float, float, int]]] = {"exact": {}, "block": {}, "status": {}, "zone": {}}

    for name, cols in [
        ("exact", ["zone_id", "day_type", "operating_status", "_hour"]),
        ("block", ["zone_id", "day_type", "operating_status", "_block"]),
        ("status", ["zone_id", "day_type", "operating_status"]),
        ("zone", ["zone_id"]),
    ]:
        for key, grp in work.groupby(cols):
            zid = key[0] if isinstance(key, tuple) else key
            tables[name][key] = _robust_stat(grp[col].to_numpy(dtype=float), _floor_std(str(zid), resource))
    return tables


def lookup_stat(baselines: Dict[str, Any], zone_id: str, day_type: str, op_status: str, hour: int, resource: str, fallback_val: float) -> Tuple[float, float]:
    block = hour // 2
    for name, key, min_n in [
        ("exact", (zone_id, day_type, op_status, hour), 4),
        ("block", (zone_id, day_type, op_status, block), 5),
        ("status", (zone_id, day_type, op_status), 3),
        ("status", (zone_id, "weekend", op_status), 3),
        ("zone", zone_id, 1),
    ]:
        stat = baselines.get(name, {}).get(key)
        if stat and stat[2] >= min_n:
            return stat[0], stat[1]
    return fallback_val, _floor_std(zone_id, resource)


def engineer_features(df: pd.DataFrame, resource: str, baselines: Dict[str, Any]) -> pd.DataFrame:
    col = "electricity_kwh" if resource == "electricity" else "water_litres"
    work = df.sort_values("timestamp").reset_index(drop=True).copy()
    ts = pd.to_datetime(work["timestamp"], utc=True)
    hours = ts.dt.hour.to_numpy()
    dows = ts.dt.dayofweek.to_numpy()
    vals = work[col].to_numpy(dtype=float)

    exp_list = []
    std_list = []
    for zid, dt_val, st_val, hr, v in zip(work["zone_id"], work["day_type"], work["operating_status"], hours, vals):
        med, std = lookup_stat(baselines, str(zid), str(dt_val), str(st_val), int(hr), resource, float(v))
        exp_list.append(med)
        std_list.append(std)

    exp_arr = np.array(exp_list, dtype=float)
    std_arr = np.maximum(0.2, np.array(std_list, dtype=float))
    residual = vals - exp_arr
    robust_z = residual / std_arr

    work["value_raw"] = vals
    work["expected_value"] = exp_arr
    work["expected_std"] = std_arr
    work["contextual_residual"] = residual
    work["contextual_robust_z"] = robust_z
    work["value_to_expected_ratio"] = (vals + 0.5) / (exp_arr + 0.5)
    work["hour_sin"] = np.sin(2.0 * np.pi * hours / 24.0)
    work["hour_cos"] = np.cos(2.0 * np.pi * hours / 24.0)
    work["dow_sin"] = np.sin(2.0 * np.pi * dows / 7.0)
    work["dow_cos"] = np.cos(2.0 * np.pi * dows / 7.0)
    work["day_type_code"] = work["day_type"].map(DAY_CODES).fillna(0.0)
    work["occupancy_norm"] = work["occupancy"].astype(float) / work["zone_id"].map(MAX_OCC).fillna(50.0)
    work["operating_status_code"] = work["operating_status"].map(STATUS_CODES).fillna(0.0)
    work["is_unoccupied_draw_ratio"] = np.where(work["occupancy"] == 0, np.maximum(0.0, residual) / np.maximum(0.5, exp_arr + std_arr), 0.0)

    trail3 = work.groupby("zone_id")[col].transform(lambda s: s.shift(1).rolling(3, min_periods=1).mean()).fillna(work["expected_value"])
    prev1 = work.groupby("zone_id")[col].transform(lambda s: s.shift(1)).fillna(work["expected_value"])
    work["trailing_mean_3h_ratio"] = (trail3 + 0.5) / (exp_arr + 0.5)
    work["trailing_delta_1h_z"] = (vals - prev1) / np.maximum(0.3, std_arr)
    return work
