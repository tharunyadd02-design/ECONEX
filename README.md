# ECONEX – Intelligent Campus Resource & Sustainability System

**Sense. Analyse. Predict. Sustain.**

An offline-first edge intelligence workspace that monitors, mines, predicts, and investigates unusual electricity and water consumption across five campus zones without requiring Wi-Fi, internet, or external AI APIs:

1. **Classroom** (`Z-01` / `SEN-CLS-01`) — lecture timetable load profile
2. **Computer Laboratory** (`Z-02` / `SEN-LAB-02`) — persistent server rack, UPS & cooling load when empty
3. **Washroom** (`Z-03` / `SEN-WSH-03`) — break-pulse water usage on shared trunk `MAIN-W2`
4. **Seminar Hall** (`Z-04` / `SEN-SEM-04`) — scheduled event bursts with standby intervals
5. **Canteen** (`Z-05` / `SEN-CNT-05`) — triple meal peaks, 24/7 cold-chain baseline, shared trunk `MAIN-W2`

All virtual sensor outputs are explicitly tagged **`SIMULATED`**. Possible water leakage flags are labelled **`POSSIBLE LEAKAGE`** or **`SIMULATED LEAKAGE SCENARIO`** (never confirmed physical pipe breaks). Forecasts are tagged **`PREDICTED`**, and cost/water/CO₂e/SDG numbers are non-certified **`ESTIMATED`** outputs.

## Project Structure

```text
econex/
  src/                     # React + TypeScript intelligence workspace (zero external CDN assets)
  shared/types.ts          # Shared TypeScript domain contracts
  server.ts                # Full-stack local Node/Express runtime (port 3000) serving API + UI
  server/                  # TypeScript mirror of the 5 virtual sensors, node:sqlite, Isolation Forest, Ridge forecast, leakage & sync engines
  virtual_sensors/         # Five independent Python virtual sensor modules + sensor_manager.py
  ml/                      # Python Scikit-learn IsolationForest, anomaly_explainer, model_training (Joblib), model_evaluation
  backend/                 # Python FastAPI backend (main.py, database.py, data_processor.py, feature_engineering.py, leakage_detection.py, prediction_engine.py, recommendation_engine.py, sustainability.py, supabase_sync.py)
  data/
    campus.db              # Primary offline SQLite database (auto-created on startup)
    supabase_schema.sql    # Optional Supabase PostgreSQL schema with Row Level Security
    sample_data/           # Sample historical CSV (valid, anomaly, duplicate, and invalid rows)
  models/                  # Locally serialized Isolation Forest artifacts (.json / .joblib)
  tests/                   # Automated test suites (tests/runtime.test.ts and tests/test_greencampus.py)
  requirements.txt         # Python 3 dependencies
  .env.example             # Local paths and optional backend-only Supabase env vars
```

## Quick Start (Integrated Offline Node + SQLite Stack — Port 3000)

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. All assets (including `IBM Plex Sans`, `IBM Plex Mono`, `Recharts`, and `jsPDF`) are bundled locally with zero external network requests.

## Running the Python FastAPI + Scikit-learn + Joblib Backend Locally

On a machine with Python 3.11+ and `pip`:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python3 -m ml.model_training
uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
```

## Running Automated Tests

```bash
# Node/TypeScript runtime, SQLite, Isolation Forest, leakage & CSV integration tests
node --test tests/runtime.test.ts

# Python virtual sensors, SQLite safety, and (when sklearn/pandas are installed) ML tests
python3 -m unittest discover -s tests -v
```

## Optional Supabase PostgreSQL Synchronisation

SQLite (`data/campus.db`) is always the primary offline source of truth. To enable optional one-way cloud backup:

1. Run `data/supabase_schema.sql` in the Supabase SQL Editor.
2. Add backend-only variables to your server `.env` (never prefix with `VITE_` or place in frontend code):
   ```bash
   SUPABASE_URL=https://YOUR-PROJECT.supabase.co
   SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
   SUPABASE_SYNC_ENABLED=true
   ```
3. Restart the backend and use **Reports and Evidence → Offline Sync & SQLite** to check reachability, queue records, and upsert deduplicated batches (`on_conflict`). If connectivity drops, operations continue uninterrupted in `OFFLINE LOCAL MODE`.

## Verifying Offline Operation

1. Start the application (`npm run dev` or `npm run build && NODE_ENV=production node server.ts`).
2. Disconnect Wi-Fi / enable browser DevTools **Network → Offline** (keeping localhost reachable).
3. Step the simulation, inject scenarios (including `Shared-Pipeline Leak (MAIN-W2)`), retrain Isolation Forests, run the labelled benchmark, adjust What-If sliders, import `data/sample_data/sample_campus_readings.csv`, and download CSV and PDF reports. All features run strictly locally.
