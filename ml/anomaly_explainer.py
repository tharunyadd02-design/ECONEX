"""Waste fingerprint classification and explainable root-cause generator separating evidence from hypotheses."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Set, Tuple
import pandas as pd

from virtual_sensors.base_sensor import ZONE_BY_ID


def classify_severity(robust_z: float, score: float, excess: float, resource: str) -> str:
    if score >= 0.72 or robust_z >= 9.0 or (resource == "water" and excess >= 120) or (resource == "electricity" and excess >= 11.5):
        return "critical"
    if score >= 0.64 or robust_z >= 5.5 or (resource == "water" and excess >= 42) or (resource == "electricity" and excess >= 5.2):
        return "high"
    return "moderate"


def classify_fingerprint(row: pd.Series, resource: str, streak: int, shared_water: bool) -> str:
    hour = int(pd.to_datetime(row["timestamp"], utc=True).hour)
    is_night = hour >= 21 or hour < 6
    occ = int(row["occupancy"])
    is_off = row["operating_status"] == "closed" or (row["operating_status"] == "standby" and occ <= 2)

    if resource == "water":
        if shared_water and ZONE_BY_ID[row["zone_id"]]["shared_water_group"]:
            return "Shared-Pipeline Water Anomaly"
        if streak >= 2 or (is_off and float(row["contextual_residual"]) >= 30.0):
            return "Night-Time Water Waste" if (is_night and streak < 2) else "Possible Pipe Leakage"
        return "Night-Time Water Waste" if (is_night or is_off) else "Elevated Peak Demand"

    if occ <= 2 and is_off:
        return "Off-Hours Phantom Load" if row["zone_id"] in ("lab", "canteen") else "Empty-Room Electricity Waste"
    if occ <= 5 and float(row["contextual_residual"]) >= 3.0:
        return "Empty-Room Electricity Waste"
    return "Repeated High Consumption" if streak >= 3 else "Elevated Peak Demand"


def _hypotheses_and_action(zone_id: str, resource: str, fingerprint: str) -> Tuple[List[str], str]:
    zone = ZONE_BY_ID[zone_id]
    if resource == "water":
        if fingerprint == "Shared-Pipeline Water Anomaly":
            hyps = [
                f"Possible seepage or valve drift along shared water trunk {zone['shared_water_group']} (hypothesis — requires sequential valve isolation).",
                "Coincident unlogged cleaning or tank flushing across Washroom and Canteen.",
            ]
        else:
            hyps = [
                f"Possible stuck flush valve, unclosed tap, or seepage on {zone['water_branch']} (not confirmed by virtual sensor alone).",
                "Unrecorded after-hours custodial washing or maintenance drain.",
            ]
        return hyps, f"Physically inspect {zone['name']} fixtures and isolation valve on {zone['water_branch']} during zero-occupancy."

    if fingerprint == "Empty-Room Electricity Waste":
        hyps = [
            f"HVAC unit, chiller, or overhead lighting left energized in {zone['name']} after scheduled end time.",
            "Manual override switch or schedule relay drift preventing automatic setback.",
        ]
    elif fingerprint == "Off-Hours Phantom Load":
        hyps = [
            f"Non-essential equipment left powered overnight above protected baseline in {zone['name']}.",
            "Unscheduled batch task, defrost malfunction, or elevated ambient thermal load.",
        ]
    else:
        hyps = [
            f"High-draw portable equipment added to {zone['electrical_feeder']} or unrecorded occupancy spike.",
            "Elevated cooling load due to open doors/windows or hot weather.",
        ]
    return hyps, f"Inspect non-essential circuits on {zone['electrical_feeder']} while preserving protected server/cold-chain loads."


def build_explanations(
    scored_df: pd.DataFrame,
    resource: str,
    model_version: str,
    shared_water_keys: Set[str] | None = None,
) -> List[Dict[str, Any]]:
    unit = "kWh" if resource == "electricity" else "L"
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    flagged = scored_df[scored_df["is_anomaly"] == True].copy()  # noqa: E712
    events: List[Dict[str, Any]] = []
    streak_counter: Dict[str, int] = {}

    for _, row in scored_df.sort_values("timestamp").iterrows():
        zid = str(row["zone_id"])
        if float(row["contextual_robust_z"]) >= 3.0:
            streak_counter[zid] = streak_counter.get(zid, 0) + 1
        else:
            streak_counter[zid] = 0
        if not bool(row["is_anomaly"]):
            continue

        zone = ZONE_BY_ID[zid]
        val = round(float(row["value_raw"]), 2)
        exp = round(float(row["expected_value"]), 2)
        std = round(float(row["expected_std"]), 2)
        excess = round(max(0.0, val - exp), 2)
        dev_pct = round(((val - exp) / exp) * 100.0, 2) if exp > 0.2 else 100.0
        peer = "canteen" if zid == "washroom" else "washroom"
        shared = bool(resource == "water" and shared_water_keys and f"{peer}|{row['timestamp']}" in shared_water_keys)
        streak = streak_counter[zid]
        fp = classify_fingerprint(row, resource, streak, shared)
        sev = classify_severity(float(row["contextual_robust_z"]), float(row["anomaly_score"]), excess, resource)
        hyps, action = _hypotheses_and_action(zid, resource, fp)

        source_label = "SIMULATED" if row["data_source"] == "simulation" else str(row["data_source"]).upper()
        evidence = [
            f"[{source_label} reading] Observed {val} {unit} at {row['timestamp']} ({row['day_type']}, status: {row['operating_status']}, hours {row['operating_hours']}).",
            f"Contextual baseline median for {zone['name']}: {exp} {unit} (robust spread ±{std} {unit}).",
            f"Excess above baseline: +{excess} {unit} (+{dev_pct}%, robust z = {round(float(row['contextual_robust_z']), 2)}).",
            f"Occupancy recorded: {int(row['occupancy'])}; detection method: {row['detection_method']} ({model_version}), score = {float(row['anomaly_score']):.3f}.",
        ]
        if streak >= 2:
            evidence.append(f"Persistence: {streak} consecutive elevated hourly readings in {zone['name']}.")

        events.append(
            {
                "id": f"anom_{resource[:4]}_{row['id']}",
                "reading_id": str(row["id"]),
                "sensor_id": str(row["sensor_id"]),
                "zone_id": zid,
                "zone_name": zone["name"],
                "resource_type": resource,
                "timestamp": str(row["timestamp"]),
                "observed_value": val,
                "expected_value": exp,
                "expected_std": std,
                "deviation_percent": dev_pct,
                "anomaly_score": float(row["anomaly_score"]),
                "is_anomaly": 1,
                "severity": sev,
                "detection_method": str(row["detection_method"]),
                "model_version": model_version,
                "waste_fingerprint": fp,
                "occupancy": int(row["occupancy"]),
                "operating_status": str(row["operating_status"]),
                "day_type": str(row["day_type"]),
                "data_source": str(row["data_source"]),
                "summary": f"{fp} in {zone['name']}: {val} {unit} observed vs {exp} {unit} expected (+{dev_pct}%).",
                "evidence": evidence,
                "hypotheses": hyps,
                "recommended_action": action,
                "estimated_excess_value": excess,
                "unit": unit,
                "disposition": "open",
                "analyst_note": "",
                "detected_at": now_iso,
            }
        )
    return events
