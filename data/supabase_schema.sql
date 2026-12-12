-- ECONEX – Intelligent Campus Resource & Sustainability System
-- Sense. Analyse. Predict. Sustain. | Optional Supabase PostgreSQL Synchronisation Schema
-- SQLite (data/campus.db) remains the primary offline source of truth.
-- Run this SQL inside your Supabase SQL Editor ONLY if enabling optional backend sync.
-- Privileged SUPABASE_SERVICE_ROLE_KEY credentials MUST remain strictly backend-only.

CREATE TABLE IF NOT EXISTS public.campus_zones (
  zone_id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  wing TEXT NOT NULL,
  sensor_id TEXT NOT NULL UNIQUE,
  water_branch TEXT NOT NULL,
  electrical_feeder TEXT NOT NULL,
  shared_water_group TEXT,
  floor_area_sqm DOUBLE PRECISION NOT NULL,
  max_capacity INTEGER NOT NULL,
  min_electricity_per_occupant DOUBLE PRECISION NOT NULL,
  min_water_per_occupant DOUBLE PRECISION NOT NULL,
  description TEXT NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.sensor_configurations (
  sensor_id TEXT PRIMARY KEY,
  zone_id TEXT NOT NULL UNIQUE REFERENCES public.campus_zones(zone_id),
  zone_name TEXT NOT NULL,
  zone_code TEXT NOT NULL,
  status TEXT NOT NULL,
  operating_start_hour INTEGER NOT NULL,
  operating_end_hour INTEGER NOT NULL,
  sampling_interval_minutes INTEGER NOT NULL,
  day_type_override TEXT NOT NULL,
  peak_occupancy INTEGER NOT NULL,
  base_electricity_kwh DOUBLE PRECISION NOT NULL,
  base_water_litres DOUBLE PRECISION NOT NULL,
  active_fault TEXT NOT NULL,
  fault_started_at TIMESTAMPTZ,
  seed INTEGER NOT NULL,
  schedule_summary TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS public.sensor_readings (
  id TEXT PRIMARY KEY,
  sensor_id TEXT NOT NULL,
  zone_id TEXT NOT NULL REFERENCES public.campus_zones(zone_id),
  timestamp TIMESTAMPTZ NOT NULL,
  occupancy INTEGER NOT NULL CHECK (occupancy >= 0),
  electricity_kwh DOUBLE PRECISION NOT NULL CHECK (electricity_kwh >= 0),
  water_litres DOUBLE PRECISION NOT NULL CHECK (water_litres >= 0),
  operating_status TEXT NOT NULL,
  day_type TEXT NOT NULL,
  operating_hours TEXT NOT NULL,
  sensor_status TEXT NOT NULL,
  data_source TEXT NOT NULL CHECK (data_source IN ('simulation', 'imported', 'measured')),
  scenario_label TEXT NOT NULL,
  is_duplicate INTEGER NOT NULL DEFAULT 0,
  is_outlier_flag INTEGER NOT NULL DEFAULT 0,
  quality_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pg_readings_zone_ts ON public.sensor_readings(zone_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS public.anomaly_events (
  id TEXT PRIMARY KEY,
  reading_id TEXT NOT NULL,
  sensor_id TEXT NOT NULL,
  zone_id TEXT NOT NULL REFERENCES public.campus_zones(zone_id),
  zone_name TEXT NOT NULL,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('electricity', 'water')),
  timestamp TIMESTAMPTZ NOT NULL,
  observed_value DOUBLE PRECISION NOT NULL,
  expected_value DOUBLE PRECISION NOT NULL,
  expected_std DOUBLE PRECISION NOT NULL,
  deviation_percent DOUBLE PRECISION NOT NULL,
  anomaly_score DOUBLE PRECISION NOT NULL,
  is_anomaly INTEGER NOT NULL,
  severity TEXT NOT NULL,
  detection_method TEXT NOT NULL,
  model_version TEXT NOT NULL,
  waste_fingerprint TEXT NOT NULL,
  occupancy INTEGER NOT NULL,
  operating_status TEXT NOT NULL,
  day_type TEXT NOT NULL,
  data_source TEXT NOT NULL,
  summary TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  hypotheses_json TEXT NOT NULL,
  recommended_action TEXT NOT NULL,
  estimated_excess_value DOUBLE PRECISION NOT NULL,
  unit TEXT NOT NULL,
  disposition TEXT NOT NULL DEFAULT 'open',
  analyst_note TEXT NOT NULL DEFAULT '',
  detected_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS public.prediction_records (
  id TEXT PRIMARY KEY,
  zone_id TEXT NOT NULL REFERENCES public.campus_zones(zone_id),
  resource_type TEXT NOT NULL CHECK (resource_type IN ('electricity', 'water')),
  timestamp TIMESTAMPTZ NOT NULL,
  horizon_step INTEGER NOT NULL,
  predicted_value DOUBLE PRECISION NOT NULL,
  lower_bound DOUBLE PRECISION NOT NULL,
  upper_bound DOUBLE PRECISION NOT NULL,
  actual_value DOUBLE PRECISION,
  residual DOUBLE PRECISION,
  early_warning INTEGER NOT NULL DEFAULT 0,
  warning_reason TEXT,
  model_type TEXT NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS public.sustainability_metrics (
  id TEXT PRIMARY KEY,
  zone_id TEXT NOT NULL REFERENCES public.campus_zones(zone_id),
  zone_name TEXT NOT NULL,
  total_score DOUBLE PRECISION NOT NULL,
  efficiency_sub_score DOUBLE PRECISION NOT NULL,
  off_hours_restraint_sub_score DOUBLE PRECISION NOT NULL,
  anomaly_control_sub_score DOUBLE PRECISION NOT NULL,
  essential_service_sub_score DOUBLE PRECISION NOT NULL,
  essential_service_compliant INTEGER NOT NULL,
  recent_waste_change_pct DOUBLE PRECISION NOT NULL,
  open_anomaly_count INTEGER NOT NULL,
  calculated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS public.sync_queue (
  id TEXT PRIMARY KEY,
  table_name TEXT NOT NULL,
  record_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  queued_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ,
  UNIQUE(table_name, record_id)
);

CREATE TABLE IF NOT EXISTS public.model_metadata (
  model_key TEXT PRIMARY KEY,
  resource_type TEXT NOT NULL,
  algorithm TEXT NOT NULL,
  version TEXT NOT NULL,
  training_sample_count INTEGER NOT NULL,
  anomaly_count INTEGER NOT NULL,
  num_trees INTEGER NOT NULL,
  subsample_size INTEGER NOT NULL,
  threshold_score DOUBLE PRECISION NOT NULL,
  contamination DOUBLE PRECISION NOT NULL,
  features_json TEXT NOT NULL,
  artifact_path TEXT NOT NULL,
  trained_at TIMESTAMPTZ NOT NULL,
  notes TEXT NOT NULL
);

-- Enable Row Level Security so public anonymous keys cannot directly mutate tables;
-- backend service-role writes bypass RLS safely on the server.
ALTER TABLE public.campus_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sensor_configurations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sensor_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.anomaly_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prediction_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sustainability_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.model_metadata ENABLE ROW LEVEL SECURITY;

-- Optional ECONEX Smart Alert & Action Network backup tables
CREATE TABLE IF NOT EXISTS public.smart_alerts (
  alert_id TEXT PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL,
  zone_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  sensor_id TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  detection_reason TEXT NOT NULL,
  anomaly_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  recommended_action TEXT NOT NULL,
  recipient_role TEXT NOT NULL,
  recipient_id TEXT,
  acknowledgement_status TEXT NOT NULL DEFAULT 'unacknowledged',
  action_status TEXT NOT NULL DEFAULT 'pending',
  verification_status TEXT NOT NULL DEFAULT 'pending',
  data_source TEXT NOT NULL,
  estimated_savings JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.alert_deliveries (
  id TEXT PRIMARY KEY,
  alert_id TEXT NOT NULL REFERENCES public.smart_alerts(alert_id) ON DELETE CASCADE,
  recipient_id TEXT NOT NULL,
  recipient_role TEXT NOT NULL,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  delivered_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  data_source TEXT NOT NULL
);

ALTER TABLE public.smart_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_deliveries ENABLE ROW LEVEL SECURITY;

