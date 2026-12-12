"""Reusable data cleaning, outlier flagging (preserving genuine anomalies), and aggregation pipeline."""

from __future__ import annotations

from typing import Any, Dict, Tuple
import pandas as pd


def clean_and_flag_readings(df: pd.DataFrame) -> Tuple[pd.DataFrame, Dict[str, int]]:
    """Validate bounds, flag duplicates on (sensor_id, timestamp), and mark IQR outliers without deleting anomalies."""
    raw_count = len(df)
    if df.empty:
        return df.copy(), {"raw": 0, "valid": 0, "invalid_removed": 0, "duplicates_flagged": 0, "outliers_preserved": 0}

    work = df.copy()
    work["electricity_kwh"] = pd.to_numeric(work["electricity_kwh"], errors="coerce")
    work["water_litres"] = pd.to_numeric(work["water_litres"], errors="coerce")
    work["occupancy"] = pd.to_numeric(work["occupancy"], errors="coerce")

    valid_mask = (
        work["zone_id"].isin(["classroom", "lab", "washroom", "seminar", "canteen"])
        & work["electricity_kwh"].notna() & (work["electricity_kwh"] >= 0)
        & work["water_litres"].notna() & (work["water_litres"] >= 0)
        & work["occupancy"].notna() & (work["occupancy"] >= 0)
    )
    cleaned = work[valid_mask].copy()
    cleaned["is_duplicate"] = cleaned.duplicated(subset=["sensor_id", "timestamp"], keep="first").astype(int)
    cleaned["is_outlier_flag"] = 0

    for (zid, status), grp in cleaned[cleaned["is_duplicate"] == 0].groupby(["zone_id", "operating_status"]):
        for col, floor in [("electricity_kwh", 0.5), ("water_litres", 2.5)]:
            q1, q3 = grp[col].quantile(0.25), grp[col].quantile(0.75)
            upper = q3 + 2.2 * max(floor, q3 - q1)
            idx = grp.index[grp[col] > upper]
            cleaned.loc[idx, "is_outlier_flag"] = 1

    summary = {
        "raw": int(raw_count),
        "valid": int((cleaned["is_duplicate"] == 0).sum()),
        "invalid_removed": int(raw_count - len(cleaned)),
        "duplicates_flagged": int((cleaned["is_duplicate"] == 1).sum()),
        "outliers_preserved": int((cleaned["is_outlier_flag"] == 1).sum()),
    }
    return cleaned, summary


def aggregate_consumption(df: pd.DataFrame, granularity: str = "daily") -> Dict[str, Any]:
    freq = {"hourly": "h", "daily": "D", "weekly": "W"}.get(granularity, "D")
    valid = df[df["is_duplicate"] == 0].copy()
    if valid.empty:
        return {"granularity": granularity, "zone_summary": [], "buckets": [], "day_type_comparison": []}

    valid["ts"] = pd.to_datetime(valid["timestamp"], utc=True)
    zone_rows = []
    for zid, grp in valid.groupby("zone_id"):
        occ_grp = grp[grp["occupancy"] > 0]
        occ_sum = float(occ_grp["occupancy"].sum())
        zone_rows.append(
            {
                "zone_id": zid,
                "reading_count": int(len(grp)),
                "total_electricity_kwh": round(float(grp["electricity_kwh"].sum()), 2),
                "total_water_litres": round(float(grp["water_litres"].sum()), 1),
                "kwh_per_occupant": round(float(occ_grp["electricity_kwh"].sum() / occ_sum), 3) if occ_sum >= 5 else None,
                "litres_per_occupant": round(float(occ_grp["water_litres"].sum() / occ_sum), 2) if occ_sum >= 5 else None,
            }
        )

    buckets_df = (
        valid.set_index("ts")[["electricity_kwh", "water_litres", "occupancy"]]
        .resample(freq)
        .agg({"electricity_kwh": "sum", "water_litres": "sum", "occupancy": "mean"})
        .dropna(how="all")
        .reset_index()
    )
    buckets_df["bucket"] = buckets_df["ts"].dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    day_comp = (
        valid.groupby(["zone_id", "day_type"])[["electricity_kwh", "water_litres"]]
        .mean()
        .round(2)
        .reset_index()
        .to_dict(orient="records")
    )
    return {
        "granularity": granularity,
        "zone_summary": zone_rows,
        "buckets": buckets_df[["bucket", "electricity_kwh", "water_litres", "occupancy"]].round(2).to_dict(orient="records"),
        "day_type_comparison": day_comp,
    }
