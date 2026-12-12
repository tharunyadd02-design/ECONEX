"""Optional backend-only Supabase PostgreSQL synchronisation using HTTPS PostgREST upserts."""

from __future__ import annotations

from datetime import datetime, timezone
import ipaddress
import os
from typing import Dict, Optional, Tuple
from urllib.parse import urlparse
import urllib.request
import urllib.error

from backend.database import ALLOWED_SYNC_TABLES, CampusSQLiteDB


def _is_private_host(hostname: str) -> bool:
    low = hostname.lower().strip("[]")
    if low in ("localhost",) or low.endswith(".local") or low.endswith(".internal"):
        return True
    try:
        ip = ipaddress.ip_address(low)
        return ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
    except ValueError:
        return False


def _load_supabase_config() -> Optional[Tuple[str, str]]:
    if os.getenv("SUPABASE_SYNC_ENABLED", "false").lower() != "true":
        return None
    raw_url = os.getenv("SUPABASE_URL", "").strip()
    service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not raw_url or not service_key:
        return None
    parsed = urlparse(raw_url)
    if parsed.scheme != "https" or not parsed.hostname or _is_private_host(parsed.hostname):
        return None
    return f"https://{parsed.netloc}", service_key


def check_sync_status() -> Dict[str, object]:
    cfg = _load_supabase_config()
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    if cfg is None:
        return {
            "operating_mode": "OFFLINE LOCAL MODE",
            "configured": False,
            "reachable": False,
            "checked_at": now,
            "message": "Supabase sync disabled or unconfigured. Operating offline against local SQLite.",
        }
    base_url, key = cfg
    req = urllib.request.Request(
        f"{base_url}/rest/v1/",
        headers={"apikey": key, "Authorization": f"Bearer {key}"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=3.5) as resp:  # noqa: S310 (https + public host verified)
            ok = 200 <= resp.status < 300
    except (urllib.error.URLError, TimeoutError, OSError):
        ok = False
    return {
        "operating_mode": "ONLINE SYNC AVAILABLE" if ok else "OFFLINE LOCAL MODE",
        "configured": True,
        "reachable": ok,
        "checked_at": now,
        "message": "Supabase endpoint reachable for optional upsert sync." if ok else "Endpoint unreachable; continuing offline with SQLite queue.",
    }


def sync_pending_records(db: CampusSQLiteDB, limit: int = 100) -> Dict[str, object]:
    status = check_sync_status()
    cfg = _load_supabase_config()
    if not status["reachable"] or cfg is None:
        return {"synced": 0, "failed": 0, "status": status}
    base_url, key = cfg
    rows = db.conn.execute(
        "SELECT id, table_name, payload_json FROM sync_queue WHERE status IN ('pending', 'failed') ORDER BY queued_at ASC LIMIT ?",
        (limit,),
    ).fetchall()
    synced, failed = 0, 0
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    for row in rows:
        tname = row["table_name"]
        if tname not in ALLOWED_SYNC_TABLES:
            continue
        conflict_col = "zone_id" if tname == "campus_zones" else ("sensor_id" if tname == "sensor_configurations" else ("model_key" if tname == "model_metadata" else "id"))
        req = urllib.request.Request(
            f"{base_url}/rest/v1/{tname}?on_conflict={conflict_col}",
            data=row["payload_json"].encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "apikey": key,
                "Authorization": f"Bearer {key}",
                "Prefer": "resolution=merge-duplicates,return=minimal",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=5.0):  # noqa: S310
                with db.conn:
                    db.conn.execute("UPDATE sync_queue SET status='synced', attempts=attempts+1, last_error=NULL, synced_at=? WHERE id=?", (now, row["id"]))
                synced += 1
        except (urllib.error.URLError, TimeoutError, OSError):
            with db.conn:
                db.conn.execute("UPDATE sync_queue SET status='failed', attempts=attempts+1, last_error='Network error' WHERE id=?", (row["id"],))
            failed += 1
    return {"synced": synced, "failed": failed, "status": status}
