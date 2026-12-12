"""Seeded synthetic labelled evaluation harness returning precision, recall, F1, confusion matrix, and FP/FN items."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Tuple
import pandas as pd
from sklearn.metrics import confusion_matrix, f1_score, precision_score, recall_score

from backend.feature_engineering import engineer_features
from ml.isolation_forest import ResourceAnomalyDetector
from virtual_sensors.sensor_manager import SensorManager, ZONE_ORDER


def _eval_resource(resource: str, detector: ResourceAnomalyDetector, df: pd.DataFrame, labels: Dict[str, Tuple[int, str]], seed: int) -> Dict[str, Any]:
    featured = engineer_features(df, resource, detector.baselines)
    scored = detector.score(featured)
    y_true = [labels[rid][0] for rid in scored["id"]]
    y_pred = [1 if bool(flag) else 0 for flag in scored["is_anomaly"]]
    tn, fp, fn, tp = confusion_matrix(y_true, y_pred, labels=[0, 1]).ravel()

    misclassified: List[Dict[str, Any]] = []
    for row, yt, yp in zip(scored.to_dict(orient="records"), y_true, y_pred):
        if yt != yp and len(misclassified) < 20:
            misclassified.append(
                {
                    "zone_id": row["zone_id"],
                    "timestamp": row["timestamp"],
                    "scenario": labels[row["id"]][1],
                    "observed_value": round(float(row["value_raw"]), 2),
                    "expected_baseline": round(float(row["expected_value"]), 2),
                    "anomaly_score": float(row["anomaly_score"]),
                    "outcome": "FP" if yp == 1 else "FN",
                }
            )

    return {
        "resource_type": resource,
        "model_version": detector.version,
        "algorithm": detector.algorithm,
        "evaluation_sample_count": len(scored),
        "seed": seed,
        "true_positives": int(tp),
        "false_positives": int(fp),
        "true_negatives": int(tn),
        "false_negatives": int(fn),
        "precision": round(float(precision_score(y_true, y_pred, zero_division=0)), 3),
        "recall": round(float(recall_score(y_true, y_pred, zero_division=0)), 3),
        "f1_score": round(float(f1_score(y_true, y_pred, zero_division=0)), 3),
        "misclassified_samples": misclassified,
    }


def evaluate_models(elec_detector: ResourceAnomalyDetector, water_detector: ResourceAnomalyDetector, seed: int = 9091) -> Dict[str, Any]:
    manager = SensorManager(global_seed=seed)
    start = datetime(2026, 4, 20, 0, 0, tzinfo=timezone.utc)
    records = []
    elec_labels = {}
    water_labels = {}

    for h in range(72):
        ts = start + timedelta(hours=h)
        for zid in ZONE_ORDER:
            fault, ef, wf, scenario = "none", 0, 0, "Nominal baseline"
            if zid == "classroom" and 1 <= h <= 4:
                fault, ef, scenario = "empty_room_hvac", 1, "Injected empty-room HVAC waste"
            elif zid == "lab" and 22 <= h <= 26:
                fault, ef, scenario = "overnight_workstations", 1, "Injected overnight lab workstations"
            elif zid == "seminar" and 44 <= h <= 47:
                fault, ef, scenario = "empty_room_hvac", 1, "Injected empty seminar chiller"
            elif zid == "canteen" and 48 <= h <= 51:
                fault, ef, scenario = "kitchen_equipment_left_on", 1, "Injected overnight kitchen equipment"
            elif zid == "washroom" and 50 <= h <= 55:
                fault, wf, scenario = "night_leak", 1, "Injected washroom night-time leak"
            elif zid in ("washroom", "canteen") and 66 <= h <= 70:
                fault, wf, scenario = "shared_pipeline_leak", 1, "Injected shared-pipeline leak (MAIN-W2)"
            elif zid == "seminar" and 30 <= h <= 33:
                fault, wf, scenario = "valve_drip_leak", 1, "Injected seminar stuck valve drip"
            sample = manager.sensors[zid].generate(ts, "weekday", fault_override=fault)
            records.append(sample.to_dict())
            elec_labels[sample.id] = (ef, scenario)
            water_labels[sample.id] = (wf, scenario)

    df = pd.DataFrame(records)
    return {
        "evaluated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        "seed": seed,
        "electricity": _eval_resource("electricity", elec_detector, df, elec_labels, seed),
        "water": _eval_resource("water", water_detector, df, water_labels, seed),
        "limitations": [
            "Measured on a seeded 72-hour synthetic labelled benchmark (360 rows), not physical campus sub-meter ground truth.",
            "Seasonal HVAC shifts, exam schedules, or sensor calibration drift will affect live precision and recall.",
            "Micro-leaks below the hourly zone noise floor cannot be separated reliably from hourly totals alone.",
        ],
    }
