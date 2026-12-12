-- ECONEX – Safe Row Level Security & Index Setup for Wokwi ESP32 Telemetry
-- Run once in Supabase Dashboard → SQL Editor.
--
-- Security model:
--   1. Row Level Security stays ENABLED on every table.
--   2. The browser dashboard (publishable / anon key) gets READ-ONLY SELECT access
--      strictly scoped to rows whose source_type is labelled SIMULATED.
--   3. Direct browser / anon INSERT, UPDATE, and DELETE remain DENIED.
--      Wokwi ESP32 writes exclusively through the token-protected Edge Function
--      `ingest-wokwi-telemetry` using HTTPS POST (no service-role key in Wokwi).
--   4. Your existing `resource_readings` historical dataset is NOT modified.

ALTER TABLE public.campus_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sensor_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_alerts ENABLE ROW LEVEL SECURITY;

-- Speed up dashboard lookups for latest sensor readings and alerts per zone
CREATE INDEX IF NOT EXISTS idx_sensor_readings_zone_recorded
  ON public.sensor_readings (zone_id, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_sensor_readings_recorded_desc
  ON public.sensor_readings (recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_alerts_created_desc
  ON public.ai_alerts (created_at DESC);

-- Re-runnable read-only policies for the browser publishable (anon) role
DROP POLICY IF EXISTS "Allow read-only campus_zones for dashboard" ON public.campus_zones;
CREATE POLICY "Allow read-only campus_zones for dashboard"
  ON public.campus_zones
  FOR SELECT
  TO anon
  USING (true);

DROP POLICY IF EXISTS "Allow read-only simulated sensor_readings for dashboard" ON public.sensor_readings;
CREATE POLICY "Allow read-only simulated sensor_readings for dashboard"
  ON public.sensor_readings
  FOR SELECT
  TO anon
  USING (UPPER(COALESCE(source_type, '')) LIKE '%SIMULATED%');

DROP POLICY IF EXISTS "Allow read-only simulated ai_alerts for dashboard" ON public.ai_alerts;
CREATE POLICY "Allow read-only simulated ai_alerts for dashboard"
  ON public.ai_alerts
  FOR SELECT
  TO anon
  USING (UPPER(COALESCE(source_type, '')) LIKE '%SIMULATED%');

-- Optional read-only inspection queries (confirm exact constraints if an insert ever rejects):
-- SELECT table_name, column_name, data_type, is_nullable, column_default
-- FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name IN ('campus_zones', 'sensor_readings', 'ai_alerts')
-- ORDER BY table_name, ordinal_position;
--
-- SELECT tablename, policyname, cmd, roles, qual
-- FROM pg_policies
-- WHERE schemaname = 'public' AND tablename IN ('campus_zones', 'sensor_readings', 'ai_alerts');
