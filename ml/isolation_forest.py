"""Separate Scikit-learn IsolationForest models for electricity and water with Joblib persistence."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Tuple

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.preprocessing import StandardScaler

from backend.feature_engineering import FEATURE_COLUMNS, build_contextual_baselines, engineer_features

MIN_SAMPLES_FOR_ISOLATION_FOREST = 120
MODELS_DIR = Path(__file__).resolve().parent.parent / "models"


def _min_practical_excess(zone_id: str, resource: str) -> float:
    if resource == "electricity":
        return {"washroom": 1.1, "classroom": 2.2, "lab": 3.6}.get(zone_id, 5.0)
    return {"canteen": 36.0, "washroom": 20.0, "seminar": 16.0}.get(zone_id, 10.0)


class ResourceAnomalyDetector:
    """Wraps a resource-specific Scikit-learn IsolationForest with contextual MAD fallback."""

    def __init__(self, resource_type: str, models_dir: Path = MODELS_DIR) -> None:
        if resource_type not in ("electricity", "water"):
            raise ValueError("resource_type must be 'electricity' or 'water'")
        self.resource_type = resource_type
        self.models_dir = models_dir
        self.models_dir.mkdir(parents=True, exist_ok=True)
        self.artifact_path = self.models_dir / f"isolation_forest_{resource_type}.joblib"
        self.algorithm = "preliminary_statistical_fallback"
        self.version = f"stat-{resource_type[:4]}-v1.0"
        self.scaler: StandardScaler | None = None
        self.estimator: IsolationForest | None = None
        self.baselines: Dict[str, Any] = {}
        self.metadata: Dict[str, Any] = {}

    def train(self, df: pd.DataFrame, random_state: int = 42, contamination: float = 0.04) -> Tuple[Dict[str, Any], pd.DataFrame]:
        clean = df[df["is_duplicate"] == 0].copy() if "is_duplicate" in df.columns else df.copy()
        self.baselines = build_contextual_baselines(clean, self.resource_type)
        featured = engineer_features(clean, self.resource_type, self.baselines)
        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")

        if len(featured) < MIN_SAMPLES_FOR_ISOLATION_FOREST:
            self.algorithm = "preliminary_statistical_fallback"
            self.version = f"stat-{self.resource_type[:4]}-v1.0"
            self.scaler = None
            self.estimator = None
            self.metadata = {
                "model_key": f"model_{self.resource_type}",
                "resource_type": self.resource_type,
                "algorithm": self.algorithm,
                "version": self.version,
                "training_sample_count": int(len(featured)),
                "anomaly_count": 0,
                "num_trees": 0,
                "subsample_size": 0,
                "threshold_score": 0.65,
                "contamination": contamination,
                "features": FEATURE_COLUMNS,
                "artifact_path": str(self.artifact_path.name),
                "trained_at": now_iso,
                "notes": f"Insufficient samples ({len(featured)}/{MIN_SAMPLES_FOR_ISOLATION_FOREST}). Using preliminary robust z-score fallback.",
            }
            self.save()
            return self.metadata, featured

        nominal = featured[featured["contextual_robust_z"].abs() < 3.6]
        ref = nominal if len(nominal) >= 60 else featured
        self.scaler = StandardScaler()
        x_ref = np.clip(self.scaler.fit_transform(ref[FEATURE_COLUMNS].to_numpy(dtype=float)), -8.0, 8.0)

        self.estimator = IsolationForest(
            n_estimators=150,
            max_samples=min(256, len(x_ref)),
            contamination=contamination,
            random_state=random_state,
            n_jobs=-1,
        )
        self.estimator.fit(x_ref)
        self.algorithm = "isolation_forest"
        self.version = f"if-{self.resource_type[:4]}-sklearn-v1.0"
        self.metadata = {
            "model_key": f"model_{self.resource_type}",
            "resource_type": self.resource_type,
            "algorithm": self.algorithm,
            "version": self.version,
            "training_sample_count": int(len(featured)),
            "anomaly_count": 0,
            "num_trees": 150,
            "subsample_size": int(min(256, len(x_ref))),
            "threshold_score": 0.58,
            "contamination": contamination,
            "features": FEATURE_COLUMNS,
            "artifact_path": f"models/{self.artifact_path.name}",
            "trained_at": now_iso,
            "notes": f"Scikit-learn IsolationForest fitted on {len(ref)} baseline-trimmed {self.resource_type} samples out of {len(featured)} validated records.",
        }
        self.save()
        return self.metadata, featured

    def score(self, featured: pd.DataFrame) -> pd.DataFrame:
        out = featured.copy()
        if out.empty:
            out["anomaly_score"] = []
            out["is_anomaly"] = []
            out["detection_method"] = []
            return out

        min_excess = out["zone_id"].map(lambda z: _min_practical_excess(str(z), self.resource_type))
        if self.algorithm == "isolation_forest" and self.estimator is not None and self.scaler is not None:
            x = np.clip(self.scaler.transform(out[FEATURE_COLUMNS].to_numpy(dtype=float)), -8.0, 8.0)
            raw = -self.estimator.score_samples(x)  # Higher = more anomalous in [0, 1]
            pred = self.estimator.predict(x)
            material = (out["contextual_residual"] >= min_excess) & (out["contextual_robust_z"] >= 3.1)
            extreme = (out["contextual_residual"] >= min_excess * 1.4) & (out["contextual_robust_z"] >= 4.4)
            out["anomaly_score"] = np.round(raw, 3)
            out["is_anomaly"] = ((pred == -1) & material) | extreme
            out["detection_method"] = "isolation_forest"
        else:
            z = out["contextual_robust_z"].to_numpy(dtype=float)
            out["anomaly_score"] = np.round(1.0 / (1.0 + np.exp(-(np.abs(z) - 3.2))), 3)
            out["is_anomaly"] = (out["contextual_residual"] >= min_excess) & (out["contextual_robust_z"] >= 3.8)
            out["detection_method"] = "preliminary_statistical_fallback"
        return out

    def save(self) -> Path:
        joblib.dump(
            {
                "resource_type": self.resource_type,
                "algorithm": self.algorithm,
                "version": self.version,
                "scaler": self.scaler,
                "estimator": self.estimator,
                "baselines": self.baselines,
                "metadata": self.metadata,
            },
            self.artifact_path,
        )
        return self.artifact_path

    def load(self) -> bool:
        if not self.artifact_path.exists():
            return False
        bundle = joblib.load(self.artifact_path)
        self.algorithm = bundle["algorithm"]
        self.version = bundle["version"]
        self.scaler = bundle["scaler"]
        self.estimator = bundle["estimator"]
        self.baselines = bundle["baselines"]
        self.metadata = bundle["metadata"]
        return True
