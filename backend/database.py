"""Parameterized SQLite storage layer for ECONEX (primary offline source of truth)."""

from __future__ import annotations

import json
import os
from pathlib import Path
import sqlite3
from typing import Any, Dict, Iterable, List, Optional

from virtual_sensors.base_sensor import CAMPUS_ZONES

WORKSPACE_ROOT = Path(__file__).resolve().parent.parent


def resolve_db_path(custom_path: Optional[str] = None) -> str:
    if custom_path == ":memory:":
        return ":memory:"
    raw = custom_path or os.getenv("DATABASE_PATH", "data/campus.db")
    candidate = (WORKSPACE_ROOT / raw).resolve()
    if WORKSPACE_ROOT not in candidate.parents:
        return str((WORKSPACE_ROOT / "data" / "campus.db").resolve())
    candidate.parent.mkdir(parents=True, exist_ok=True)
    return str(candidate)


ALLOWED_SYNC_TABLES = {
    "campus_zones",
    "sensor_readings",
    "anomaly_events",
    "prediction_records",
    "sensor_configurations",
    "sustainability_metrics",
    "model_metadata",
}


class CampusSQLiteDB:
    def __init__(self, db_path: Optional[str] = None) -> None:
        self.db_path = resolve_db_path(db_path)
        self.conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode = WAL;")
        self.conn.execute("PRAGMA foreign_keys = ON;")
        self._init_schema()
        self._seed_zones()

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS campus_zones (
                zone_id TEXT PRIMARY KEY,
                code TEXT NOT NULL,
                name TEXT NOT NULL,
                wing TEXT NOT NULL,
                sensor_id TEXT NOT NULL UNIQUE,
                water_branch TEXT NOT NULL,
                electrical_feeder TEXT NOT NULL,
                shared_water_group TEXT,
                floor_area_sqm REAL NOT NULL,
                max_capacity INTEGER NOT NULL,
                min_electricity_per_occupant REAL NOT NULL,
                min_water_per_occupant REAL NOT NULL,
                description TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sensor_configurations (
                sensor_id TEXT PRIMARY KEY,
                zone_id TEXT NOT NULL UNIQUE,
                zone_name TEXT NOT NULL,
                zone_code TEXT NOT NULL,
                status TEXT NOT NULL,
                operating_start_hour INTEGER NOT NULL,
                operating_end_hour INTEGER NOT NULL,
                sampling_interval_minutes INTEGER NOT NULL,
                day_type_override TEXT NOT NULL,
                peak_occupancy INTEGER NOT NULL,
                base_electricity_kwh REAL NOT NULL,
                base_water_litres REAL NOT NULL,
                active_fault TEXT NOT NULL,
                fault_started_at TEXT,
                seed INTEGER NOT NULL,
                schedule_summary TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sensor_readings (
                id TEXT PRIMARY KEY,
                sensor_id TEXT NOT NULL,
                zone_id TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                occupancy INTEGER NOT NULL,
                electricity_kwh REAL NOT NULL,
                water_litres REAL NOT NULL,
                operating_status TEXT NOT NULL,
                day_type TEXT NOT NULL,
                operating_hours TEXT NOT NULL,
                sensor_status TEXT NOT NULL,
                data_source TEXT NOT NULL,
                scenario_label TEXT NOT NULL,
                is_duplicate INTEGER NOT NULL DEFAULT 0,
                is_outlier_flag INTEGER NOT NULL DEFAULT 0,
                quality_note TEXT
            );
            CREATE TABLE IF NOT EXISTS anomaly_events (
                id TEXT PRIMARY KEY,
                reading_id TEXT NOT NULL,
                sensor_id TEXT NOT NULL,
                zone_id TEXT NOT NULL,
                zone_name TEXT NOT NULL,
                resource_type TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                observed_value REAL NOT NULL,
                expected_value REAL NOT NULL,
                expected_std REAL NOT NULL,
                deviation_percent REAL NOT NULL,
                anomaly_score REAL NOT NULL,
                is_anomaly INTEGER NOT NULL,
                severity TEXT NOT NULL,
                detection_method TEXT NOT NULL,
                model_version TEXT NOT NULL,
                waste_fingerprint TEXT NOT NULL,
                occupancy INTEGER NOT NULL,
                operating_status TEXT NOT NULL,
                day_type TEXT NOT NULL,
                data_source TEXT NOT NULL,
                summary TEXT NOT NULL,
                evidence_json TEXT NOT NULL,
                hypotheses_json TEXT NOT NULL,
                recommended_action TEXT NOT NULL,
                estimated_excess_value REAL NOT NULL,
                unit TEXT NOT NULL,
                disposition TEXT NOT NULL DEFAULT 'open',
                analyst_note TEXT NOT NULL DEFAULT '',
                detected_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS prediction_records (
                id TEXT PRIMARY KEY,
                zone_id TEXT NOT NULL,
                resource_type TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                horizon_step INTEGER NOT NULL,
                predicted_value REAL NOT NULL,
                lower_bound REAL NOT NULL,
                upper_bound REAL NOT NULL,
                actual_value REAL,
                residual REAL,
                early_warning INTEGER NOT NULL DEFAULT 0,
                warning_reason TEXT,
                model_type TEXT NOT NULL,
                generated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sustainability_metrics (
                id TEXT PRIMARY KEY,
                zone_id TEXT NOT NULL,
                zone_name TEXT NOT NULL,
                total_score REAL NOT NULL,
                efficiency_sub_score REAL NOT NULL,
                off_hours_restraint_sub_score REAL NOT NULL,
                anomaly_control_sub_score REAL NOT NULL,
                essential_service_sub_score REAL NOT NULL,
                essential_service_compliant INTEGER NOT NULL,
                recent_waste_change_pct REAL NOT NULL,
                open_anomaly_count INTEGER NOT NULL,
                calculated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sync_queue (
                id TEXT PRIMARY KEY,
                table_name TEXT NOT NULL,
                record_id TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                queued_at TEXT NOT NULL,
                synced_at TEXT,
                UNIQUE(table_name, record_id)
            );
            CREATE TABLE IF NOT EXISTS model_metadata (
                model_key TEXT PRIMARY KEY,
                resource_type TEXT NOT NULL,
                algorithm TEXT NOT NULL,
                version TEXT NOT NULL,
                training_sample_count INTEGER NOT NULL,
                anomaly_count INTEGER NOT NULL,
                num_trees INTEGER NOT NULL,
                subsample_size INTEGER NOT NULL,
                threshold_score REAL NOT NULL,
                contamination REAL NOT NULL,
                features_json TEXT NOT NULL,
                artifact_path TEXT NOT NULL,
                trained_at TEXT NOT NULL,
                notes TEXT NOT NULL
            );
            """
        )
        self.conn.commit()

    def _seed_zones(self) -> None:
        with self.conn:
            self.conn.executemany(
                """
                INSERT OR REPLACE INTO campus_zones (
                    zone_id, code, name, wing, sensor_id, water_branch, electrical_feeder,
                    shared_water_group, floor_area_sqm, max_capacity,
                    min_electricity_per_occupant, min_water_per_occupant, description
                ) VALUES (
                    :zone_id, :code, :name, :wing, :sensor_id, :water_branch, :electrical_feeder,
                    :shared_water_group, :floor_area_sqm, :max_capacity,
                    :min_electricity_per_occupant, :min_water_per_occupant, :description
                )
                """,
                CAMPUS_ZONES,
            )

    def save_sensor_configs(self, configs: Iterable[Dict[str, Any]]) -> None:
        with self.conn:
            self.conn.executemany(
                """
                INSERT OR REPLACE INTO sensor_configurations (
                    sensor_id, zone_id, zone_name, zone_code, status,
                    operating_start_hour, operating_end_hour, sampling_interval_minutes,
                    day_type_override, peak_occupancy, base_electricity_kwh, base_water_litres,
                    active_fault, fault_started_at, seed, schedule_summary, updated_at
                ) VALUES (
                    :sensor_id, :zone_id, :zone_name, :zone_code, :status,
                    :operating_start_hour, :operating_end_hour, :sampling_interval_minutes,
                    :day_type_override, :peak_occupancy, :base_electricity_kwh, :base_water_litres,
                    :active_fault, :fault_started_at, :seed, :schedule_summary, :updated_at
                )
                """,
                list(configs),
            )

    def insert_readings(self, readings: Iterable[Dict[str, Any]]) -> int:
        rows = list(readings)
        if not rows:
            return 0
        with self.conn:
            self.conn.executemany(
                """
                INSERT OR REPLACE INTO sensor_readings (
                    id, sensor_id, zone_id, timestamp, occupancy, electricity_kwh, water_litres,
                    operating_status, day_type, operating_hours, sensor_status, data_source,
                    scenario_label, is_duplicate, is_outlier_flag, quality_note
                ) VALUES (
                    :id, :sensor_id, :zone_id, :timestamp, :occupancy, :electricity_kwh, :water_litres,
                    :operating_status, :day_type, :operating_hours, :sensor_status, :data_source,
                    :scenario_label, :is_duplicate, :is_outlier_flag, :quality_note
                )
                """,
                rows,
            )
        return len(rows)

    def fetch_readings(self, zone_id: Optional[str] = None, include_duplicates: bool = False, limit: int = 5000) -> List[Dict[str, Any]]:
        clauses: List[str] = []
        params: List[Any] = []
        if zone_id and zone_id != "all":
            clauses.append("zone_id = ?")
            params.append(zone_id)
        if not include_duplicates:
            clauses.append("is_duplicate = 0")
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(min(20000, max(1, int(limit))))
        cur = self.conn.execute(f"SELECT * FROM sensor_readings {where} ORDER BY timestamp ASC LIMIT ?", params)
        return [dict(r) for r in cur.fetchall()]

    def upsert_anomalies(self, events: List[Dict[str, Any]], replace_all: bool = False) -> None:
        payload = [
            {
                **{k: v for k, v in e.items() if k not in ("evidence", "hypotheses")},
                "evidence_json": json.dumps(e.get("evidence", [])),
                "hypotheses_json": json.dumps(e.get("hypotheses", [])),
            }
            for e in events
        ]
        with self.conn:
            if replace_all:
                self.conn.execute("DELETE FROM anomaly_events")
            self.conn.executemany(
                """
                INSERT OR REPLACE INTO anomaly_events (
                    id, reading_id, sensor_id, zone_id, zone_name, resource_type, timestamp,
                    observed_value, expected_value, expected_std, deviation_percent, anomaly_score,
                    is_anomaly, severity, detection_method, model_version, waste_fingerprint,
                    occupancy, operating_status, day_type, data_source, summary,
                    evidence_json, hypotheses_json, recommended_action, estimated_excess_value,
                    unit, disposition, analyst_note, detected_at
                ) VALUES (
                    :id, :reading_id, :sensor_id, :zone_id, :zone_name, :resource_type, :timestamp,
                    :observed_value, :expected_value, :expected_std, :deviation_percent, :anomaly_score,
                    :is_anomaly, :severity, :detection_method, :model_version, :waste_fingerprint,
                    :occupancy, :operating_status, :day_type, :data_source, :summary,
                    :evidence_json, :hypotheses_json, :recommended_action, :estimated_excess_value,
                    :unit, :disposition, :analyst_note, :detected_at
                )
                """,
                payload,
            )

    def fetch_anomalies(self, limit: int = 300) -> List[Dict[str, Any]]:
        cur = self.conn.execute("SELECT * FROM anomaly_events ORDER BY timestamp DESC LIMIT ?", (limit,))
        out = []
        for r in cur.fetchall():
            item = dict(r)
            item["evidence"] = json.loads(item.pop("evidence_json"))
            item["hypotheses"] = json.loads(item.pop("hypotheses_json"))
            out.append(item)
        return out

    def save_model_metadata(self, meta: Dict[str, Any]) -> None:
        row = {**{k: v for k, v in meta.items() if k != "features"}, "features_json": json.dumps(meta.get("features", []))}
        with self.conn:
            self.conn.execute(
                """
                INSERT OR REPLACE INTO model_metadata (
                    model_key, resource_type, algorithm, version, training_sample_count,
                    anomaly_count, num_trees, subsample_size, threshold_score, contamination,
                    features_json, artifact_path, trained_at, notes
                ) VALUES (
                    :model_key, :resource_type, :algorithm, :version, :training_sample_count,
                    :anomaly_count, :num_trees, :subsample_size, :threshold_score, :contamination,
                    :features_json, :artifact_path, :trained_at, :notes
                )
                """,
                row,
            )

    def enqueue_sync(self, table_name: str, record_id: str, payload: Dict[str, Any], queued_at: str) -> None:
        if table_name not in ALLOWED_SYNC_TABLES:
            raise ValueError(f"Unsupported sync table: {table_name}")
        with self.conn:
            self.conn.execute(
                """
                INSERT INTO sync_queue (id, table_name, record_id, payload_json, status, attempts, queued_at)
                VALUES (?, ?, ?, ?, 'pending', 0, ?)
                ON CONFLICT(table_name, record_id) DO UPDATE SET payload_json = excluded.payload_json
                """,
                (f"sq_{table_name}_{record_id}", table_name, record_id, json.dumps(payload), queued_at),
            )

    def close(self) -> None:
        self.conn.close()
