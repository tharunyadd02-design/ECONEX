"""Transparent Green Zone Score (with essential-service floor guard), What-If simulator, and UN SDG 6/7/11/12 alignment."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List
import pandas as pd

from backend.recommendation_engine import generate_recommendations
from virtual_sensors.base_sensor import ZONE_BY_ID
from virtual_sensors.sensor_manager import ZONE_ORDER

TARGET_KWH_OCC = {"classroom": 0.14, "lab": 0.36, "washroom": 0.16, "seminar": 0.19, "canteen": 0.16}
TARGET_L_OCC = {"classroom": 0.28, "lab": 0.34, "washroom": 9.8, "seminar": 0.85, "canteen": 1.75}
EXPECTED_OFF_E = {"lab": 3.55, "canteen": 3.2, "seminar": 1.15, "classroom": 0.65, "washroom": 0.4}
EXPECTED_OFF_W = {"canteen": 3.6, "washroom": 2.4, "seminar": 1.4, "classroom": 1.4, "lab": 1.4}


def compute_sustainability_report(df: pd.DataFrame, anomalies: List[Dict[str, Any]], leakages: List[Dict[str, Any]]) -> Dict[str, Any]:
    valid = df[df["is_duplicate"] == 0].copy() if not df.empty else df.copy()
    scores: List[Dict[str, Any]] = []
    for zid in ZONE_ORDER:
        meta = ZONE_BY_ID[zid]
        sub = valid[valid["zone_id"] == zid]
        occ_sub = sub[sub["occupancy"] > 0]
        occ_sum = float(occ_sub["occupancy"].sum()) if not occ_sub.empty else 0.0
        kwh_occ = float(occ_sub["electricity_kwh"].sum() / occ_sum) if occ_sum >= 5 else None
        l_occ = float(occ_sub["water_litres"].sum() / occ_sum) if occ_sum >= 5 else None

        e_ratio = max(0.7, min(2.2, kwh_occ / TARGET_KWH_OCC[zid])) if kwh_occ is not None else 1.0
        w_ratio = max(0.7, min(2.2, l_occ / TARGET_L_OCC[zid])) if l_occ is not None else 1.0
        eff = round(max(6.0, min(30.0, 30.0 * (1.35 - 0.38 * ((e_ratio + w_ratio) / 2.0)))), 2)

        off = sub[(sub["operating_status"] == "closed") | ((sub["operating_status"] == "standby") & (sub["occupancy"] == 0))]
        off_e = float((off["electricity_kwh"] - EXPECTED_OFF_E[zid]).clip(lower=0).mean()) if not off.empty else 0.0
        off_w = float((off["water_litres"] - EXPECTED_OFF_W[zid]).clip(lower=0).mean()) if not off.empty else 0.0
        restraint = round(max(4.0, min(30.0, 30.0 - min(18.0, off_e * 3.1) - min(18.0, off_w * 0.34))), 2)

        z_anoms = [a for a in anomalies if a["zone_id"] == zid and a.get("disposition") != "dismissed_expected"]
        penalty = sum(2.2 if a["severity"] == "critical" else (1.4 if a["severity"] == "high" else 0.8) for a in z_anoms)
        anom_ctrl = round(max(2.0, min(20.0, 20.0 - penalty * 1.35)), 2)

        low_e = kwh_occ is not None and kwh_occ < meta["min_electricity_per_occupant"]
        low_w = l_occ is not None and l_occ < meta["min_water_per_occupant"]
        compliant = not low_e and not low_w
        adequacy = 20.0 if compliant else (4.0 if (low_e and low_w) else 9.0)
        total = eff + restraint + anom_ctrl + adequacy
        if not compliant:
            total = min(total, 62.0)

        scores.append(
            {
                "zone_id": zid,
                "zone_name": meta["name"],
                "total_score": round(total, 2),
                "efficiency_sub_score": eff,
                "off_hours_restraint_sub_score": restraint,
                "anomaly_control_sub_score": anom_ctrl,
                "essential_service_sub_score": adequacy,
                "essential_service_compliant": compliant,
                "open_anomaly_count": len(z_anoms),
            }
        )

    water_excess = round(sum(float(l["estimated_wasted_litres"]) for l in leakages if l["scope"] == "zone"), 2)
    elec_excess = round(sum(float(a["estimated_excess_value"]) for a in anomalies if a["resource_type"] == "electricity"), 2)
    mean_score = round(sum(s["total_score"] for s in scores) / max(1, len(scores)), 2)

    return {
        "calculated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        "campus_mean_score": mean_score,
        "zone_scores": scores,
        "sdgs": [
            {"goal": 6, "title": "Clean Water and Sanitation", "metric": f"{water_excess} L est. avoidable water", "note": "Non-certified estimate"},
            {"goal": 7, "title": "Affordable and Clean Energy", "metric": f"{elec_excess} kWh flagged excess", "note": "Non-certified estimate"},
            {"goal": 11, "title": "Sustainable Cities and Communities", "metric": f"{mean_score}/100 mean Green Zone Score", "note": "Internal rubric only"},
            {"goal": 12, "title": "Responsible Consumption and Production", "metric": f"{len(anomalies)} waste events logged", "note": "Offline edge audit"},
        ],
        "recommendations": generate_recommendations(scores, anomalies, leakages),
        "disclaimer": "Educational sustainability alignment only; does not represent official UN certification or verified impact.",
    }
