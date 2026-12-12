-- ECONEX – Optional Additive SQL Migration for Intelligent Resource Control
-- STATUS: REVIEW ONLY — NOT EXECUTED AUTOMATICALLY.
-- Run manually in Supabase Dashboard -> SQL Editor only after you approve creating these tables.
--
-- Safety guarantees:
--   1. Does NOT modify campus_zones, resource_readings, sensor_readings, ai_alerts, or device_actions.
--   2. Does NOT delete or alter any stored historical rows.
--   3. Keeps Row Level Security ENABLED on all new tables.
--   4. Browser publishable (anon) key gets READ-ONLY SELECT access strictly scoped to SIMULATED rows.
--   5. Direct browser INSERT, UPDATE, and DELETE remain DENIED.

CREATE TABLE IF NOT EXISTS public.actuator_states (
  zone_id integer PRIMARY KEY REFERENCES public.campus_zones(id) ON DELETE RESTRICT,
  operating_mode text NOT NULL DEFAULT 'MANUAL' CHECK (operating_mode IN ('MANUAL', 'AUTOMATIC', 'SAFE')),
  master_automation_enabled boolean NOT NULL DEFAULT false,
  auto_electricity_enabled boolean NOT NULL DEFAULT true,
  auto_water_enabled boolean NOT NULL DEFAULT true,
  light_confirmed_state text NOT NULL DEFAULT 'UNKNOWN' CHECK (light_confirmed_state IN ('ON', 'OFF', 'UNKNOWN')),
  fan_confirmed_state text NOT NULL DEFAULT 'UNKNOWN' CHECK (fan_confirmed_state IN ('ON', 'OFF', 'UNKNOWN')),
  valve_confirmed_state text NOT NULL DEFAULT 'UNKNOWN' CHECK (valve_confirmed_state IN ('OPEN', 'CLOSED', 'UNKNOWN')),
  light_manual_override boolean NOT NULL DEFAULT false,
  fan_manual_override boolean NOT NULL DEFAULT false,
  valve_manual_override boolean NOT NULL DEFAULT false,
  authorized_elec_override boolean NOT NULL DEFAULT false,
  authorized_water_use boolean NOT NULL DEFAULT false,
  elec_min_threshold_kwh numeric(10,3) NOT NULL DEFAULT 0.600,
  elec_grace_seconds integer NOT NULL DEFAULT 60 CHECK (elec_grace_seconds BETWEEN 5 AND 3600),
  restore_policy text NOT NULL DEFAULT 'previous_auto' CHECK (restore_policy IN ('none', 'lights_only', 'previous_auto')),
  water_leak_threshold_lpm numeric(10,3) NOT NULL DEFAULT 1.500,
  water_grace_seconds integer NOT NULL DEFAULT 60 CHECK (water_grace_seconds BETWEEN 5 AND 3600),
  safe_light_state text NOT NULL DEFAULT 'OFF' CHECK (safe_light_state IN ('ON', 'OFF')),
  safe_fan_state text NOT NULL DEFAULT 'OFF' CHECK (safe_fan_state IN ('ON', 'OFF')),
  safe_valve_state text NOT NULL DEFAULT 'CLOSED' CHECK (safe_valve_state IN ('OPEN', 'CLOSED')),
  last_initiated_by text NOT NULL DEFAULT 'SYSTEM' CHECK (last_initiated_by IN ('MANUAL', 'AUTOMATIC', 'EMERGENCY', 'SYSTEM')),
  esp32_online boolean NOT NULL DEFAULT false,
  last_heartbeat_at timestamptz,
  last_valve_op_at timestamptz,
  source_type text NOT NULL DEFAULT 'SIMULATED' CHECK (source_type = 'SIMULATED'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.actuator_commands (
  command_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  zone_id integer NOT NULL REFERENCES public.campus_zones(id) ON DELETE RESTRICT,
  device_id text NOT NULL,
  actuator text NOT NULL CHECK (actuator IN ('light', 'fan', 'valve')),
  command text NOT NULL CHECK (command IN ('ON', 'OFF', 'OPEN', 'CLOSE')),
  previous_confirmed_state text NOT NULL DEFAULT 'UNKNOWN' CHECK (previous_confirmed_state IN ('ON', 'OFF', 'OPEN', 'CLOSED', 'UNKNOWN')),
  confirmed_state text CHECK (confirmed_state IN ('ON', 'OFF', 'OPEN', 'CLOSED')),
  operating_mode text NOT NULL CHECK (operating_mode IN ('MANUAL', 'AUTOMATIC', 'SAFE')),
  initiated_by text NOT NULL CHECK (initiated_by IN ('MANUAL', 'AUTOMATIC', 'EMERGENCY', 'SYSTEM')),
  actor_label text NOT NULL,
  status text NOT NULL DEFAULT 'pending_ack' CHECK (status IN ('pending_ack', 'acknowledged', 'rejected', 'failed', 'timeout')),
  reason text,
  error_message text,
  source_type text NOT NULL DEFAULT 'SIMULATED' CHECK (source_type = 'SIMULATED'),
  created_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.conservation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  zone_id integer NOT NULL REFERENCES public.campus_zones(id) ON DELETE RESTRICT,
  resource_type text NOT NULL CHECK (resource_type IN ('electricity', 'water')),
  event_type text NOT NULL CHECK (event_type IN ('auto_shutdown', 'occupancy_restore', 'leak_valve_close', 'manual_override', 'safe_mode', 'esp32_restart_recovery')),
  initiated_by text NOT NULL CHECK (initiated_by IN ('MANUAL', 'AUTOMATIC', 'EMERGENCY', 'SYSTEM')),
  before_rate numeric(10,3) NOT NULL DEFAULT 0,
  after_rate numeric(10,3) NOT NULL DEFAULT 0,
  unit text NOT NULL CHECK (unit IN ('kWh', 'L/min')),
  electricity_saved_kwh numeric(10,3) NOT NULL DEFAULT 0,
  water_saved_litres numeric(10,3) NOT NULL DEFAULT 0,
  savings_basis text NOT NULL DEFAULT 'ESTIMATED' CHECK (savings_basis IN ('ESTIMATED', 'MEASURED')),
  note text,
  source_type text NOT NULL DEFAULT 'SIMULATED' CHECK (source_type = 'SIMULATED'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_actuator_commands_zone_created
  ON public.actuator_commands (zone_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_conservation_events_zone_created
  ON public.conservation_events (zone_id, created_at DESC);

ALTER TABLE public.actuator_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.actuator_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conservation_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Read simulated actuator_states" ON public.actuator_states;
CREATE POLICY "Read simulated actuator_states"
  ON public.actuator_states
  FOR SELECT
  TO anon
  USING (source_type = 'SIMULATED');

DROP POLICY IF EXISTS "Read simulated actuator_commands" ON public.actuator_commands;
CREATE POLICY "Read simulated actuator_commands"
  ON public.actuator_commands
  FOR SELECT
  TO anon
  USING (source_type = 'SIMULATED');

DROP POLICY IF EXISTS "Read simulated conservation_events" ON public.conservation_events;
CREATE POLICY "Read simulated conservation_events"
  ON public.conservation_events
  FOR SELECT
  TO anon
  USING (source_type = 'SIMULATED');
