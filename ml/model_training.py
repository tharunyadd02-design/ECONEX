"""CLI and reusable training entry point for electricity and water IsolationForest models."""

from __future__ import annotations

from typing import Dict, Tuple
import pandas as pd

from backend.database import CampusSQLiteDB
from backend.leakage_detection import water_excess_keys
from ml.anomaly_explainer import build_explanations
from ml.isolation_forest import ResourceAnomalyDetector


def train_and_score_all(db: CampusSQLiteDB, seed: int = 202604) -> Tuple[ResourceAnomalyDetector, ResourceAnomalyDetector, Dict[str, int]]:
    rows = db.fetch_readings(include_duplicates=False)
    df = pd.DataFrame(rows)
    elec_model = ResourceAnomalyDetector("electricity")
    water_model = ResourceAnomalyDetector("water")

    if df.empty:
        return elec_model, water_model, {"electricity_anomalies": 0, "water_anomalies": 0}

    elec_meta, elec_feat = elec_model.train(df, random_state=seed + 1000)
    water_meta, water_feat = water_model.train(df, random_state=seed + 2000)

    elec_scored = elec_model.score(elec_feat)
    water_scored = water_model.score(water_feat)

    shared_keys = water_excess_keys(df)
    elec_events = build_explanations(elec_scored, "electricity", elec_meta["version"])
    water_events = build_explanations(water_scored, "water", water_meta["version"], shared_keys)

    elec_meta["anomaly_count"] = len(elec_events)
    water_meta["anomaly_count"] = len(water_events)
    db.save_model_metadata(elec_meta)
    db.save_model_metadata(water_meta)
    db.upsert_anomalies(elec_events + water_events, replace_all=True)
    return elec_model, water_model, {
        "electricity_anomalies": len(elec_events),
        "water_anomalies": len(water_events),
    }


if __name__ == "__main__":
    database = CampusSQLiteDB()
    _, _, summary = train_and_score_all(database)
    print("Trained and persisted IsolationForest artifacts:", summary)
