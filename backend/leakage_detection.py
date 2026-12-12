"""Persistent water anomaly and possible pipe leakage investigation engine (including shared trunk MAIN-W2)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Set
import pandas as pd

from backend.feature_engineering import build_contextual_baselines, lookup_stat
from virtual_sensors.base_sensor import ZONE_BY_ID


def water_excess_keys(df: pd.DataFrame) -> Set[str]:
    clean = df[df["is_duplicate"] == 0] if "is_duplicate" in df.columns else df
    if clean.empty:
        return set()
    baselines = build_contextual_baselines(clean, "water")
    keys: Set[str] = set()
    for row in clean.to_dict(orient="records"):
        hr = int(pd.to_datetime(row["timestamp"], utc=True).hour)
        exp, std = lookup_stat(baselines, row["zone_id"], row["day_type"], row["operating_status"], hr, "water", float(row["water_litres"]))
        excess = float(row["water_litres"]) - exp
        if excess >= 20.0 and excess / max(1.2, std) >= 3.0:
            keys.add(f"{row['zone_id']}|{row['timestamp']}")
    return keys


def detect_possible_leakages(df: pd.DataFrame) -> List[Dict[str, Any]]:
    clean = df[df["is_duplicate"] == 0].copy() if "is_duplicate" in df.columns else df.copy()
    if clean.empty:
        return []
    baselines = build_contextual_baselines(clean, "water")
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    flagged_by_zone: Dict[str, List[Dict[str, Any]]] = {}

    for zid, grp in clean.sort_values("timestamp").groupby("zone_id"):
        pts: List[Dict[str, Any]] = []
        for row in grp.to_dict(orient="records"):
            ts = pd.to_datetime(row["timestamp"], utc=True)
            exp, std = lookup_stat(baselines, str(zid), row["day_type"], row["operating_status"], int(ts.hour), "water", float(row["water_litres"]))
            val = float(row["water_litres"])
            excess = val - exp
            z = excess / max(1.2, std)
            is_off = row["operating_status"] in ("closed", "standby")
            is_zero = int(row["occupancy"]) == 0
            min_thr = 12.0 if (is_off or is_zero) else (42.0 if zid == "canteen" else 24.0)
            is_burst = excess >= 115.0 and z >= 5.5
            if (excess >= min_thr and z >= 3.2) or is_burst:
                pts.append({**row, "_ts": ts, "_exp": exp, "_excess": excess, "_off": is_off, "_zero": is_zero, "_burst": is_burst})
        flagged_by_zone[str(zid)] = pts

    findings: List[Dict[str, Any]] = []
    for zid, pts in flagged_by_zone.items():
        if not pts:
            continue
        clusters = [[pts[0]]]
        for p in pts[1:]:
            if (p["_ts"] - clusters[-1][-1]["_ts"]).total_seconds() <= 95 * 60:
                clusters[-1].append(p)
            else:
                clusters.append([p])

        zone = ZONE_BY_ID[zid]
        for cl in clusters:
            if len(cl) < 2 and not any(p["_burst"] for p in cl):
                continue
            obs = round(sum(float(p["water_litres"]) for p in cl), 2)
            exp = round(sum(float(p["_exp"]) for p in cl), 2)
            wasted = round(max(0.0, obs - exp), 2)
            zero_hrs = sum(1 for p in cl if p["_zero"])
            off_hrs = sum(1 for p in cl if p["_off"])
            score = round(min(0.95, 0.25 + min(0.28, len(cl) * 0.065) + min(0.18, zero_hrs * 0.055) + min(0.14, off_hrs * 0.045)), 2)
            level = "high" if score >= 0.75 else ("moderate" if score >= 0.52 else "low")
            is_sim = all(p["data_source"] == "simulation" for p in cl)
            findings.append(
                {
                    "id": f"leak_{zid}_{cl[0]['_ts'].strftime('%Y%m%d%H%M')}",
                    "label": "SIMULATED LEAKAGE SCENARIO" if is_sim else "POSSIBLE LEAKAGE",
                    "scope": "zone",
                    "water_branch": zone["water_branch"],
                    "affected_zones": [zid],
                    "affected_sensors": [zone["sensor_id"]],
                    "start_timestamp": cl[0]["timestamp"],
                    "end_timestamp": cl[-1]["timestamp"],
                    "duration_hours": len(cl),
                    "observed_total_litres": obs,
                    "expected_total_litres": exp,
                    "estimated_wasted_litres": wasted,
                    "zero_occupancy_hours": zero_hrs,
                    "off_hours_count": off_hrs,
                    "confidence_level": level,
                    "confidence_score": score,
                    "recommendation": f"Physically inspect {zone['name']} fixtures and isolation valve on {zone['water_branch']}. Virtual sensors do not confirm physical pipe leaks.",
                    "updated_at": now_iso,
                }
            )

    # Shared-pipeline check on MAIN-W2 (washroom + canteen)
    w_map = {p["timestamp"]: p for p in flagged_by_zone.get("washroom", [])}
    overlap = [(w_map[p["timestamp"]], p) for p in flagged_by_zone.get("canteen", []) if p["timestamp"] in w_map]
    if len(overlap) >= 2:
        obs = round(sum(float(a["water_litres"]) + float(b["water_litres"]) for a, b in overlap), 2)
        exp = round(sum(float(a["_exp"]) + float(b["_exp"]) for a, b in overlap), 2)
        findings.insert(
            0,
            {
                "id": f"leak_shared_main_w2_{overlap[0][0]['_ts'].strftime('%Y%m%d%H%M')}",
                "label": "SIMULATED LEAKAGE SCENARIO" if all(a["data_source"] == "simulation" for a, _ in overlap) else "POSSIBLE LEAKAGE",
                "scope": "shared_pipeline",
                "water_branch": "MAIN-W2 (Shared Trunk: Washroom + Canteen)",
                "affected_zones": ["washroom", "canteen"],
                "affected_sensors": ["SEN-WSH-03", "SEN-CNT-05"],
                "start_timestamp": overlap[0][0]["timestamp"],
                "end_timestamp": overlap[-1][0]["timestamp"],
                "duration_hours": len(overlap),
                "observed_total_litres": obs,
                "expected_total_litres": exp,
                "estimated_wasted_litres": round(max(0.0, obs - exp), 2),
                "confidence_level": "high" if len(overlap) >= 3 else "moderate",
                "confidence_score": 0.86 if len(overlap) >= 3 else 0.68,
                "recommendation": "Perform sequential isolation valve test on shared supply trunk MAIN-W2 feeding Washroom and Canteen.",
                "updated_at": now_iso,
            },
        )
    return findings
