"""FastAPI offline-first backend for ECONEX – Intelligent Campus Resource & Sustainability System.

Run locally with:
    uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
import pandas as pd
from pydantic import BaseModel, Field

from backend.data_processor import aggregate_consumption, clean_and_flag_readings
from backend.database import CampusSQLiteDB
from backend.leakage_detection import detect_possible_leakages
from backend.prediction_engine import forecast_zone
from backend.supabase_sync import check_sync_status, sync_pending_records
from backend.sustainability import compute_sustainability_report
from ml.model_evaluation import evaluate_models
from ml.model_training import train_and_score_all
from virtual_sensors.sensor_manager import SensorManager

load_dotenv()

app = FastAPI(
    title="ECONEX – Intelligent Campus Resource & Sustainability System API",
    description="Sense. Analyse. Predict. Sustain.",
    version="1.0.0",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000", "http://localhost:5173"],
    allow_methods=["GET", "POST", "PATCH"],
    allow_headers=["Content-Type"],
)

db = CampusSQLiteDB()
sensor_manager = SensorManager(global_seed=202604)
sim_clock = datetime(2026, 4, 15, 6, 0, tzinfo=timezone.utc)

if not db.fetch_readings(limit=1):
    history = sensor_manager.generate_history(sim_clock, hours=168, global_seed=202604, include_demo_faults=True)
    db.save_sensor_configs([c.to_dict() for c in sensor_manager.list_configs()])
    db.insert_readings([r.to_dict() for r in history])

elec_detector, water_detector, _ = train_and_score_all(db, seed=202604)


class StepRequest(BaseModel):
    steps: int = Field(default=1, ge=1, le=24)


class SensorPatch(BaseModel):
    status: Optional[str] = None
    operating_start_hour: Optional[int] = Field(default=None, ge=0, le=22)
    operating_end_hour: Optional[int] = Field(default=None, ge=1, le=24)
    active_fault: Optional[str] = None
    seed: Optional[int] = Field(default=None, ge=1)


@app.get("/api/health")
def health() -> dict:
    return {
        "status": "ok",
        "app": "ECONEX",
        "full_name": "ECONEX – Intelligent Campus Resource & Sustainability System",
        "tagline": "Sense. Analyse. Predict. Sustain.",
        "database": "sqlite",
        "offline_mode": check_sync_status()["operating_mode"],
    }


@app.get("/api/sensors")
def list_sensors() -> dict:
    return {"sensors": [c.to_dict() for c in sensor_manager.list_configs()], "data_source": "SIMULATED"}


@app.patch("/api/sensors/{zone_id}")
def patch_sensor(zone_id: str, body: SensorPatch) -> dict:
    if zone_id not in sensor_manager.sensors:
        raise HTTPException(status_code=404, detail="Unknown campus zone")
    cfg = sensor_manager.sensors[zone_id].config
    if body.status in ("running", "paused"):
        cfg.status = body.status
    if body.operating_start_hour is not None:
        cfg.operating_start_hour = body.operating_start_hour
    if body.operating_end_hour is not None and body.operating_end_hour > cfg.operating_start_hour:
        cfg.operating_end_hour = body.operating_end_hour
    if body.active_fault is not None:
        sensor_manager.set_fault(zone_id, body.active_fault, sim_clock.isoformat())
    if body.seed is not None:
        cfg.seed = body.seed
    db.save_sensor_configs([c.to_dict() for c in sensor_manager.list_configs()])
    return {"sensor": cfg.to_dict()}


@app.post("/api/simulation/step")
def step_simulation(req: StepRequest) -> dict:
    global sim_clock
    emitted = []
    for _ in range(req.steps):
        sim_clock = sim_clock + timedelta(hours=1)
        emitted.extend(r.to_dict() for r in sensor_manager.emit_tick(sim_clock))
    db.insert_readings(emitted)
    return {"added": len(emitted), "simulation_clock": sim_clock.isoformat(), "data_source": "SIMULATED"}


@app.post("/api/ml/retrain")
def retrain() -> dict:
    global elec_detector, water_detector
    elec_detector, water_detector, summary = train_and_score_all(db, seed=202604)
    return {"retrained": True, "summary": summary}


@app.post("/api/ml/evaluate")
def evaluate(seed: int = Query(default=9091, ge=1)) -> dict:
    return evaluate_models(elec_detector, water_detector, seed=seed)


@app.get("/api/anomalies")
def get_anomalies(limit: int = Query(default=200, ge=1, le=2000)) -> dict:
    return {"anomalies": db.fetch_anomalies(limit=limit)}


@app.get("/api/leakages")
def get_leakages() -> dict:
    df = pd.DataFrame(db.fetch_readings(include_duplicates=False))
    return {"investigations": detect_possible_leakages(df)}


@app.get("/api/predictions")
def get_predictions(zone_id: str = "washroom", resource_type: str = "water", horizon: int = Query(default=24, ge=1, le=24)) -> dict:
    if zone_id not in sensor_manager.sensors:
        raise HTTPException(status_code=404, detail="Unknown campus zone")
    if resource_type not in ("electricity", "water"):
        raise HTTPException(status_code=400, detail="Invalid resource_type")
    df = pd.DataFrame(db.fetch_readings(include_duplicates=False))
    return forecast_zone(df, sensor_manager.sensors[zone_id].config, resource_type, horizon_hours=horizon)


@app.get("/api/mining")
def get_mining(granularity: str = "daily") -> dict:
    raw = pd.DataFrame(db.fetch_readings(include_duplicates=True))
    cleaned, quality = clean_and_flag_readings(raw)
    return {"quality": quality, "aggregation": aggregate_consumption(cleaned, granularity=granularity)}


@app.get("/api/sustainability")
def get_sustainability() -> dict:
    df = pd.DataFrame(db.fetch_readings(include_duplicates=False))
    anomalies = db.fetch_anomalies(limit=2000)
    leakages = detect_possible_leakages(df)
    return compute_sustainability_report(df, anomalies, leakages)


@app.get("/api/sync/status")
def sync_status() -> dict:
    return check_sync_status()


@app.post("/api/sync/run")
def sync_run() -> dict:
    return sync_pending_records(db)
