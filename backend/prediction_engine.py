"""Cyclic-harmonic Ridge regression forecasting engine (1h, 6h, 24h horizons) with early warnings."""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Dict, List
import math
import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge

from backend.feature_engineering import build_contextual_baselines, lookup_stat
from virtual_sensors.base_sensor import SensorConfiguration, resolve_day_type


def _design_row(ts: pd.Timestamp, day_type: str, cfg: SensorConfiguration, baseline_median: float) -> List[float]:
    h = int(ts.hour)
    in_hours = 1.0 if (day_type != "holiday" and cfg.operating_start_hour <= h < cfg.operating_end_hour) else 0.0
    return [
        baseline_median,
        in_hours,
        1.0 if day_type == "weekday" else 0.0,
        1.0 if day_type == "weekend" else 0.0,
        math.sin(2.0 * math.pi * h / 24.0),
        math.cos(2.0 * math.pi * h / 24.0),
        math.sin(4.0 * math.pi * h / 24.0),
        math.cos(4.0 * math.pi * h / 24.0),
    ]


def forecast_zone(df: pd.DataFrame, cfg: SensorConfiguration, resource: str, horizon_hours: int = 24) -> Dict[str, Any]:
    col = "electricity_kwh" if resource == "electricity" else "water_litres"
    unit = "kWh" if resource == "electricity" else "L"
    zdf = df[(df["zone_id"] == cfg.zone_id) & (df["is_duplicate"] == 0)].sort_values("timestamp").copy()
    if zdf.empty:
        return {"zone_id": cfg.zone_id, "resource_type": resource, "points": [], "early_warnings": []}

    baselines = build_contextual_baselines(zdf, resource)
    zdf["_ts"] = pd.to_datetime(zdf["timestamp"], utc=True)
    x_rows, y_rows = [], []
    for r in zdf.to_dict(orient="records"):
        med, std = lookup_stat(baselines, cfg.zone_id, r["day_type"], r["operating_status"], int(r["_ts"].hour), resource, float(r[col]))
        val = float(r[col])
        if abs(val - med) / max(0.25, std) <= 3.6 or len(zdf) < 30:
            x_rows.append(_design_row(r["_ts"], r["day_type"], cfg, med))
            y_rows.append(val)

    use_ridge = len(x_rows) >= 24
    model = Ridge(alpha=2.0).fit(np.array(x_rows), np.array(y_rows)) if use_ridge else None
    residuals = []
    for r in zdf.tail(48).to_dict(orient="records"):
        med, std = lookup_stat(baselines, cfg.zone_id, r["day_type"], r["operating_status"], int(r["_ts"].hour), resource, float(r[col]))
        pred = max(0.0, float(model.predict([_design_row(r["_ts"], r["day_type"], cfg, med)])[0])) if model else med
        err = float(r[col]) - pred
        if abs(err) <= std * 4.5:
            residuals.append(err)

    floor_std = 0.75 if resource == "electricity" else (12.0 if cfg.zone_id == "canteen" else 5.5)
    res_std = max(floor_std, float(np.std(residuals, ddof=1))) if len(residuals) >= 6 else floor_std * 1.4
    last_ts = zdf["_ts"].iloc[-1]
    points = []
    for step in range(1, max(1, min(24, horizon_hours)) + 1):
        fut = last_ts + timedelta(minutes=step * cfg.sampling_interval_minutes)
        dt_type = resolve_day_type(fut.to_pydatetime(), cfg.day_type_override)
        in_h = dt_type != "holiday" and cfg.operating_start_hour <= fut.hour < cfg.operating_end_hour
        op = "operating" if in_h else ("standby" if cfg.zone_id == "lab" else "closed")
        med, _ = lookup_stat(baselines, cfg.zone_id, dt_type, op, int(fut.hour), resource, 0.0)
        pred = max(0.0, float(model.predict([_design_row(fut, dt_type, cfg, med)])[0])) if model else med
        band = 1.645 * res_std * math.sqrt(1.0 + 0.045 * step)
        points.append(
            {
                "id": f"pred_{cfg.zone_id}_{resource}_s{step}",
                "zone_id": cfg.zone_id,
                "resource_type": resource,
                "timestamp": fut.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                "horizon_step": step,
                "predicted_value": round(pred, 2),
                "lower_bound": round(max(0.0, pred - band), 2),
                "upper_bound": round(pred + band, 2),
                "data_source": "predicted",
            }
        )

    latest = zdf.iloc[-1]
    l_med, _ = lookup_stat(baselines, cfg.zone_id, latest["day_type"], latest["operating_status"], int(latest["_ts"].hour), resource, float(latest[col]))
    l_pred = max(0.0, float(model.predict([_design_row(latest["_ts"], latest["day_type"], cfg, l_med)])[0])) if model else l_med
    z_latest = (float(latest[col]) - l_pred) / max(0.25, res_std)
    warnings = []
    if z_latest >= 2.1:
        warnings.append(
            {
                "zone_id": cfg.zone_id,
                "resource_type": resource,
                "timestamp": latest["timestamp"],
                "observed": round(float(latest[col]), 2),
                "expected_predicted": round(l_pred, 2),
                "z_score": round(z_latest, 2),
                "unit": unit,
                "classification": "EARLY WARNING — NOT A CONFIRMED ANOMALY",
            }
        )

    return {
        "zone_id": cfg.zone_id,
        "resource_type": resource,
        "unit": unit,
        "model_type": "Scikit-learn Ridge Cyclic-Harmonic Regression" if use_ridge else "Preliminary Contextual Median Fallback",
        "training_samples": len(x_rows),
        "holdout_mae": round(float(np.mean(np.abs(residuals))), 2) if residuals else None,
        "holdout_rmse": round(float(np.sqrt(np.mean(np.square(residuals)))), 2) if residuals else None,
        "points": points,
        "early_warnings": warnings,
    }
