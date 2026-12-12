# ECONEX – Wokwi ESP32 to Supabase Setup (HTTPS, No MQTT)

This folder connects your Wokwi ESP32 simulation to your existing Supabase project (`sensor_readings` and `ai_alerts`) over **HTTPS POST** using a token-protected Supabase Edge Function. Your `service_role` key stays strictly inside Supabase and never enters Wokwi or browser code.

## Step 1: Enable read-only dashboard policies (SQL Editor)
1. Open **Supabase Dashboard → SQL Editor → New query**.
2. Paste the contents of `supabase/wokwi_rls_setup.sql` and click **Run**.
   - Row Level Security stays **enabled**.
   - The browser dashboard gets read-only `SELECT` access only for `SIMULATED` rows.
   - Your 7,161 historical `resource_readings` rows are untouched.

## Step 2: Deploy the Edge Function and add `WOKWI_DEVICE_TOKEN`
Generate a random 64-character device token on your computer:
```bash
openssl rand -hex 32
```

**Option A — Supabase Dashboard (no CLI required):**
1. Go to **Edge Functions → Deploy a new function → Via Editor**.
2. Name the function **`ingest-wokwi-telemetry`**.
3. Paste the full contents of `supabase/functions/ingest-wokwi-telemetry/index.ts`.
4. Under the function's **Details / Settings**, disable **Verify JWT with legacy secret** (requests are authenticated with your `x-device-token` header instead).
5. Go to **Edge Functions → Secrets**, add **`WOKWI_DEVICE_TOKEN`** with the random token you generated, and redeploy if prompted.

**Option B — Supabase CLI:**
```bash
supabase login
supabase link --project-ref zficyhjwesduoomymsrl
supabase secrets set WOKWI_DEVICE_TOKEN="<paste-your-random-token>"
supabase functions deploy ingest-wokwi-telemetry --no-verify-jwt
```

## Step 3: Update and run your Wokwi ESP32 sketch
1. Open your ESP32 project in Wokwi.
2. Copy `wokwi/econex_esp32_supabase.ino` into `sketch.ino` (or merge `sendTelemetryBatch()` and the `GTS_ROOT_R4_CA` block into your existing sketch).
3. Replace `PASTE_YOUR_WOKWI_DEVICE_TOKEN_HERE` with the exact `WOKWI_DEVICE_TOKEN` you saved in Step 2.
4. *(Optional)* If you already wired virtual sensors/switches for Classroom (`zone_id: 1`), change `#define USE_OPTIONAL_CLASSROOM_PINS 0` to `1` and match the pin numbers.
5. Press **Start Simulation**. Every 15 seconds, Serial Monitor should print `HTTP 201` with `inserted_readings: 35`.
6. Remove your `DEVICE_TOKEN` before sharing a public Wokwi link.

## Step 4: View live simulated readings in ECONEX
Open **Live Virtual Campus** in ECONEX, scroll to **Wokwi ESP32 Simulated Hardware (Supabase · sensor_readings & ai_alerts)**, and click **Refresh** (or turn on **Auto-Refresh: ON (10s)**).
