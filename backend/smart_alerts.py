"""Offline-first Smart Alert & Action Network SQLite layer for the ECONEX Python backend.

Matches the Node/Express SQLite schema in data/campus.db, preserving student privacy
redaction, duplicate alert suppression, offline notification queueing, and strict
separation between estimated, simulated, and measured savings.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import json
import sqlite3
from typing import Any, Dict, List, Optional


VALID_ROLES = {"student", "faculty", "maintenance", "zone_rep", "administrator"}
AUTHORIZED_VERIFIERS = {"faculty", "maintenance", "zone_rep", "administrator"}


def classify_savings(data_source: str, verified: bool, simulated_automation: bool) -> str:
    """Never classify virtual/simulated readings as measured savings."""
    if data_source == "measured" and verified and not simulated_automation:
        return "measured"
    if data_source == "simulation" and (verified or simulated_automation):
        return "simulated"
    return "estimated"


def redact_student_label(
    recipient_id: str,
    full_name: str,
    role: str,
    building: str,
    floor: str,
    viewer_id: str,
    student_index: int = 1,
) -> str:
    """Mask private student names for all non-self viewers."""
    if role == "student" and recipient_id != viewer_id:
        return f"Nearby Student #{student_index} ({building} · {floor})"
    return full_name


@dataclass
class SmartAlertInput:
    alert_id: str
    zone_id: str
    room_id: str
    room_label: str
    sensor_id: str
    resource_type: str
    alert_category: str
    condition_key: str
    title: str
    message: str
    detection_reason: str
    anomaly_score: float
    severity: str
    recommended_action: str
    data_source: str = "simulation"
    hourly_excess: float = 1.5
    assumed_hours: float = 2.5


class SmartAlertSQLiteHelper:
    """Parameterized SQLite storage wrapper for ECONEX smart alerts."""

    def __init__(self, db_path: str = "data/campus.db") -> None:
        self.conn = sqlite3.connect(db_path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.ensure_tables()

    def ensure_tables(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS smart_alerts (
                alert_id TEXT PRIMARY KEY,
                timestamp TEXT NOT NULL,
                zone_id TEXT NOT NULL,
                room_id TEXT NOT NULL,
                sensor_id TEXT NOT NULL,
                resource_type TEXT NOT NULL,
                condition_key TEXT NOT NULL,
                detection_reason TEXT NOT NULL,
                anomaly_score REAL NOT NULL DEFAULT 0,
                severity TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'new',
                recommended_action TEXT NOT NULL,
                recipient_role TEXT NOT NULL,
                recipient_id TEXT,
                acknowledgement_status TEXT NOT NULL DEFAULT 'unacknowledged',
                action_status TEXT NOT NULL DEFAULT 'pending',
                verification_status TEXT NOT NULL DEFAULT 'pending',
                data_source TEXT NOT NULL DEFAULT 'simulation',
                estimated_savings TEXT NOT NULL,
                duplicate_suppressed_count INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS alert_deliveries (
                id TEXT PRIMARY KEY,
                alert_id TEXT NOT NULL,
                recipient_id TEXT NOT NULL,
                recipient_role TEXT NOT NULL,
                channel TEXT NOT NULL,
                status TEXT NOT NULL,
                message TEXT NOT NULL,
                created_at TEXT NOT NULL,
                delivered_at TEXT,
                attempts INTEGER NOT NULL DEFAULT 0,
                data_source TEXT NOT NULL DEFAULT 'simulation'
            );
            """
        )
        self.conn.commit()

    def create_or_deduplicate(
        self,
        item: SmartAlertInput,
        recipient_role: str = "unassigned",
        recipient_id: Optional[str] = None,
        offline_queue: bool = False,
    ) -> Dict[str, Any]:
        """Insert a new alert or increment duplicate suppression count if already active."""
        now_iso = datetime.now(timezone.utc).isoformat()
        existing = self.conn.execute(
            "SELECT alert_id, duplicate_suppressed_count FROM smart_alerts WHERE condition_key = ? AND status != 'resolved' LIMIT 1",
            (item.condition_key,),
        ).fetchone()
        if existing:
            next_count = int(existing["duplicate_suppressed_count"]) + 1
            self.conn.execute(
                "UPDATE smart_alerts SET duplicate_suppressed_count = ?, updated_at = ? WHERE alert_id = ?",
                (next_count, now_iso, existing["alert_id"]),
            )
            self.conn.commit()
            return {"created": False, "alert_id": existing["alert_id"], "duplicate_suppressed_count": next_count}

        status = "escalated" if recipient_id is None else "new"
        unit = "kWh" if item.resource_type == "electricity" else "L"
        savings = {
            "amount": round(item.hourly_excess * item.assumed_hours, 2),
            "unit": unit,
            "classification": classify_savings(item.data_source, verified=False, simulated_automation=False),
        }
        self.conn.execute(
            """
            INSERT INTO smart_alerts (
                alert_id, timestamp, zone_id, room_id, sensor_id, resource_type, condition_key,
                detection_reason, anomaly_score, severity, status, recommended_action,
                recipient_role, recipient_id, data_source, estimated_savings, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item.alert_id,
                now_iso,
                item.zone_id,
                item.room_id,
                item.sensor_id,
                item.resource_type,
                item.condition_key,
                item.detection_reason,
                float(item.anomaly_score),
                item.severity,
                status,
                item.recommended_action,
                recipient_role,
                recipient_id,
                item.data_source,
                json.dumps(savings),
                now_iso,
            ),
        )
        if recipient_id is not None:
            del_status = "queued_offline" if offline_queue else "delivered_in_app"
            self.conn.execute(
                """
                INSERT INTO alert_deliveries (
                    id, alert_id, recipient_id, recipient_role, channel, status,
                    message, created_at, delivered_at, attempts, data_source
                ) VALUES (?, ?, ?, ?, 'in_app', ?, ?, ?, ?, ?, ?)
                """,
                (
                    f"del_{item.alert_id}_{recipient_id}",
                    item.alert_id,
                    recipient_id,
                    recipient_role,
                    del_status,
                    item.message,
                    now_iso,
                    None if offline_queue else now_iso,
                    0 if offline_queue else 1,
                    item.data_source,
                ),
            )
        self.conn.commit()
        return {"created": True, "alert_id": item.alert_id, "status": status}

    def close(self) -> None:
        self.conn.close()
