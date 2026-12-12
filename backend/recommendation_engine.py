"""Evidence-based sustainability recommendation builder."""

from __future__ import annotations

from typing import Any, Dict, List


def generate_recommendations(
    zone_scores: List[Dict[str, Any]],
    anomalies: List[Dict[str, Any]],
    leakages: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    recs: List[Dict[str, Any]] = []
    for leak in leakages[:2]:
        recs.append(
            {
                "zone_id": leak["affected_zones"][0] if len(leak["affected_zones"]) == 1 else "campus",
                "priority": "high" if leak["confidence_level"] == "high" else "medium",
                "resource": "water",
                "title": f"Investigate {leak['label'].lower()} on {leak['water_branch']}",
                "action": leak["recommendation"],
                "estimated_impact": f"Up to {leak['estimated_wasted_litres']} L avoidable water loss (ESTIMATED)",
            }
        )

    for z in sorted(zone_scores, key=lambda x: x["off_hours_restraint_sub_score"])[:3]:
        if z["off_hours_restraint_sub_score"] >= 27:
            continue
        excess_kwh = round(
            sum(float(a["estimated_excess_value"]) for a in anomalies if a["zone_id"] == z["zone_id"] and a["resource_type"] == "electricity"),
            2,
        )
        if excess_kwh > 0:
            recs.append(
                {
                    "zone_id": z["zone_id"],
                    "priority": "high" if excess_kwh >= 18 else "medium",
                    "resource": "electricity",
                    "title": f"Reduce off-hours electricity draw in {z['zone_name']}",
                    "action": "Apply timetable-aligned HVAC/lighting setback or automated workstation sleep while keeping server racks and refrigeration powered.",
                    "estimated_impact": f"~{round(excess_kwh * 0.85, 1)} kWh avoidable (ESTIMATED)",
                }
            )
    return recs
