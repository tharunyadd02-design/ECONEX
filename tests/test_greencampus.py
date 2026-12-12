"""Automated unit and integration tests for Python virtual sensors, SQLite store, and optional ML pipeline."""

from __future__ import annotations

from datetime import datetime, timezone
import importlib.util
import unittest

from backend.database import CampusSQLiteDB
from virtual_sensors import (
    CanteenVirtualSensor,
    ClassroomVirtualSensor,
    LabVirtualSensor,
    SeminarVirtualSensor,
    SensorManager,
    WashroomVirtualSensor,
)


class TestVirtualSensorsAndSQLite(unittest.TestCase):
    def test_five_independent_sensors_label_simulation_and_reproduce(self) -> None:
        ts = datetime(2026, 4, 13, 10, 0, tzinfo=timezone.utc)  # Monday 10:00 UTC
        sensors = [
            ClassroomVirtualSensor(base_seed=1234),
            LabVirtualSensor(base_seed=1234),
            WashroomVirtualSensor(base_seed=1234),
            SeminarVirtualSensor(base_seed=1234),
            CanteenVirtualSensor(base_seed=1234),
        ]
        seen_ids = set()
        for sensor in sensors:
            r1 = sensor.generate(ts)
            r2 = sensor.generate(ts)
            self.assertEqual(r1.data_source, "simulation")
            self.assertEqual(r1.electricity_kwh, r2.electricity_kwh)
            self.assertEqual(r1.water_litres, r2.water_litres)
            self.assertEqual(r1.occupancy, r2.occupancy)
            self.assertNotIn(r1.sensor_id, seen_ids)
            seen_ids.add(r1.sensor_id)

    def test_lab_retains_baseline_load_when_unoccupied(self) -> None:
        ts_night = datetime(2026, 4, 14, 2, 0, tzinfo=timezone.utc)
        reading = LabVirtualSensor(base_seed=202604).generate(ts_night)
        self.assertEqual(reading.occupancy, 0)
        self.assertGreaterEqual(reading.electricity_kwh, 2.5)
        self.assertEqual(reading.operating_status, "standby")

    def test_shared_pipeline_fault_elevates_washroom_and_canteen(self) -> None:
        ts_night = datetime(2026, 4, 14, 3, 0, tzinfo=timezone.utc)
        w_nom = WashroomVirtualSensor(base_seed=202604).generate(ts_night)
        w_leak = WashroomVirtualSensor(base_seed=202604).generate(ts_night, fault_override="shared_pipeline_leak")
        c_nom = CanteenVirtualSensor(base_seed=202604).generate(ts_night)
        c_leak = CanteenVirtualSensor(base_seed=202604).generate(ts_night, fault_override="shared_pipeline_leak")
        self.assertGreater(w_leak.water_litres - w_nom.water_litres, 50.0)
        self.assertGreater(c_leak.water_litres - c_nom.water_litres, 60.0)
        self.assertIn("SIMULATED LEAKAGE SCENARIO", w_leak.scenario_label)

    def test_sqlite_parameterized_storage_and_sync_queue(self) -> None:
        db = CampusSQLiteDB(":memory:")
        try:
            manager = SensorManager(global_seed=202604)
            anchor = datetime(2026, 4, 15, 6, 0, tzinfo=timezone.utc)
            history = manager.generate_history(anchor, hours=12, global_seed=202604)
            inserted = db.insert_readings([r.to_dict() for r in history])
            self.assertEqual(inserted, 60)
            fetched = db.fetch_readings(zone_id="washroom")
            self.assertEqual(len(fetched), 12)
            # Ensure untrusted SQL characters cannot inject queries
            safe_empty = db.fetch_readings(zone_id="washroom' OR '1'='1")
            self.assertEqual(len(safe_empty), 0)
            db.enqueue_sync("sensor_readings", history[0].id, history[0].to_dict(), anchor.isoformat())
            with self.assertRaises(ValueError):
                db.enqueue_sync("nonexistent_table; DROP TABLE campus_zones", "x", {}, anchor.isoformat())
        finally:
            db.close()

    @unittest.skipUnless(
        all(importlib.util.find_spec(pkg) is not None for pkg in ("pandas", "numpy", "sklearn", "joblib")),
        "Scientific Python stack (pandas, numpy, scikit-learn, joblib) not installed in this environment",
    )
    def test_sklearn_isolation_forest_and_evaluation(self) -> None:
        from ml.model_evaluation import evaluate_models
        from ml.model_training import train_and_score_all

        db = CampusSQLiteDB(":memory:")
        try:
            manager = SensorManager(global_seed=202604)
            anchor = datetime(2026, 4, 15, 6, 0, tzinfo=timezone.utc)
            history = manager.generate_history(anchor, hours=120, global_seed=202604, include_demo_faults=True)
            db.insert_readings([r.to_dict() for r in history])
            elec, water, summary = train_and_score_all(db, seed=202604)
            self.assertEqual(elec.algorithm, "isolation_forest")
            self.assertEqual(water.algorithm, "isolation_forest")
            self.assertGreater(summary["electricity_anomalies"], 0)
            self.assertGreater(summary["water_anomalies"], 0)
            report = evaluate_models(elec, water, seed=9091)
            self.assertGreater(report["electricity"]["f1_score"], 0.5)
            self.assertGreater(report["water"]["f1_score"], 0.5)
        finally:
            db.close()


if __name__ == "__main__":
    unittest.main()
