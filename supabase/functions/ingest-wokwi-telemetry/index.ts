// ECONEX – Secure Wokwi ESP32 Telemetry Ingestion Edge Function
// Accepts authenticated HTTPS POST payloads from Wokwi ESP32 (no MQTT / HiveMQ)
// and writes strictly validated, server-labelled `SIMULATED` rows into
// public.sensor_readings and public.ai_alerts.
//
// Secrets required inside Supabase Edge Functions:
//   - SUPABASE_URL              (auto-injected by Supabase)
//   - SUPABASE_SERVICE_ROLE_KEY (auto-injected by Supabase — NEVER put in Wokwi or browser)
//   - WOKWI_DEVICE_TOKEN        (create with: openssl rand -hex 32)
//
// Deploy via Supabase CLI (with legacy JWT check disabled because auth uses x-device-token):
//   supabase secrets set WOKWI_DEVICE_TOKEN="<your-64-char-random-token>"
//   supabase functions deploy ingest-wokwi-telemetry --no-verify-jwt

const MAX_BODY_BYTES = 32 * 1024;
const MAX_ZONES_PER_REQUEST = 5;
const MAX_ALERTS_PER_REQUEST = 10;
const RATE_WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 20;

const ALLOWED_ZONE_IDS = new Set([1, 2, 3, 4, 5]);
const ALLOWED_SEVERITIES = new Set(['low', 'medium', 'high', 'critical']);
const SAFE_ALERT_TYPE_RE = /^[a-z0-9_]{2,64}$/;

// Force server-side provenance on every ingested record so clients cannot spoof REAL_RESEARCH_MEASURED.
const FORCED_SOURCE_TYPE = 'SIMULATED';

interface MetricRule {
  key:
    | 'occupancy'
    | 'light_status'
    | 'fan_status'
    | 'temperature'
    | 'humidity'
    | 'electricity_usage'
    | 'water_flow';
  unit: string;
  min: number;
  max: number;
  kind: 'int' | 'binary' | 'float';
}

const METRIC_RULES: readonly MetricRule[] = [
  { key: 'occupancy', unit: 'count', min: 0, max: 500, kind: 'int' },
  { key: 'light_status', unit: 'state', min: 0, max: 1, kind: 'binary' },
  { key: 'fan_status', unit: 'state', min: 0, max: 1, kind: 'binary' },
  { key: 'temperature', unit: '°C', min: -20, max: 80, kind: 'float' },
  { key: 'humidity', unit: '%', min: 0, max: 100, kind: 'float' },
  { key: 'electricity_usage', unit: 'kWh', min: 0, max: 5000, kind: 'float' },
  { key: 'water_flow', unit: 'L/min', min: 0, max: 1000, kind: 'float' },
];

interface SensorReadingInsert {
  zone_id: number;
  sensor_type: string;
  value: number;
  unit: string;
  source_type: string;
  recorded_at: string;
}

interface AiAlertInsert {
  zone_id: number;
  alert_type: string;
  message: string;
  severity: string;
  source_type: string;
  created_at: string;
}

const requestBuckets = new Map<string, number[]>();

function jsonResponse(body: Record<string, unknown>, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

function isRateLimited(clientKey: string): boolean {
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;
  const recent = (requestBuckets.get(clientKey) ?? []).filter((t) => t > cutoff);
  if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
    requestBuckets.set(clientKey, recent);
    return true;
  }
  recent.push(now);
  requestBuckets.set(clientKey, recent);
  if (requestBuckets.size > 200) {
    for (const [k, times] of requestBuckets.entries()) {
      if (times.length === 0 || times[times.length - 1] <= cutoff) {
        requestBuckets.delete(k);
      }
    }
  }
  return false;
}

async function readBoundedText(req: Request, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false }> {
  const declared = req.headers.get('content-length');
  if (declared && Number(declared) > maxBytes) {
    return { ok: false };
  }
  if (!req.body) {
    return { ok: true, text: '' };
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { ok: false };
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(combined) };
}

function parseZoneId(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null;
  return ALLOWED_ZONE_IDS.has(raw) ? raw : null;
}

function parseMetricValue(raw: unknown, rule: MetricRule): number | null {
  if (rule.kind === 'binary') {
    if (typeof raw === 'boolean') return raw ? 1 : 0;
    if (raw === 0 || raw === 1) return raw;
    return null;
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  if (rule.kind === 'int' && !Number.isInteger(raw)) return null;
  if (raw < rule.min || raw > rule.max) return null;
  return Math.round(raw * 1000) / 1000;
}

function sanitizePlainText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > maxLen) return null;
  return cleaned;
}

async function insertIntoSupabase(
  supabaseUrl: string,
  serviceRoleKey: string,
  table: 'sensor_readings' | 'ai_alerts',
  rows: Array<SensorReadingInsert | AiAlertInsert>,
): Promise<{ ok: true } | { ok: false; status: number; detail: string }> {
  if (rows.length === 0) return { ok: true };
  const baseUrl = supabaseUrl.replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/rest/v1/${table}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(rows),
  });
  if (res.ok) return { ok: true };
  const text = await res.text().catch(() => '');
  return { ok: false, status: res.status, detail: text.slice(0, 220) };
}

Deno.serve(async (req: Request): Promise<Response> => {
  // This endpoint is strictly for device-to-cloud HTTPS POST requests (not browser cross-origin traffic).
  if (req.headers.has('origin')) {
    return jsonResponse({ error: 'Cross-origin browser requests are not permitted on this endpoint.' }, 403);
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed. Send an HTTPS POST request with JSON.' }, 405, {
      Allow: 'POST',
    });
  }

  const supabaseUrl = (Deno.env.get('SUPABASE_URL') ?? '').trim();
  const serviceRoleKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').trim();
  const expectedToken = (Deno.env.get('WOKWI_DEVICE_TOKEN') ?? '').trim();

  if (!supabaseUrl || !serviceRoleKey || expectedToken.length < 16) {
    return jsonResponse(
      { error: 'Telemetry ingestion is not configured. Set WOKWI_DEVICE_TOKEN (at least 16 characters) in Edge Function secrets.' },
      503,
    );
  }

  const presentedToken = (req.headers.get('x-device-token') ?? '').trim();
  if (!presentedToken || !(await constantTimeEqual(presentedToken, expectedToken))) {
    return jsonResponse({ error: 'Unauthorized device token.' }, 401);
  }

  const clientIp = (req.headers.get('x-forwarded-for') ?? 'device').split(',')[0].trim() || 'device';
  if (isRateLimited(clientIp)) {
    return jsonResponse({ error: 'Rate limit exceeded. Wait before sending the next telemetry batch.' }, 429, {
      'Retry-After': '60',
    });
  }

  const bodyResult = await readBoundedText(req, MAX_BODY_BYTES);
  if (!bodyResult.ok) {
    return jsonResponse({ error: 'Payload exceeds the 32 KB safety limit.' }, 413);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(bodyResult.text);
  } catch {
    return jsonResponse({ error: 'Request body must be valid JSON.' }, 400);
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return jsonResponse({ error: 'JSON body must be an object containing a "zones" array.' }, 400);
  }

  const rawZones = (payload as { zones?: unknown }).zones;
  if (!Array.isArray(rawZones) || rawZones.length === 0 || rawZones.length > MAX_ZONES_PER_REQUEST) {
    return jsonResponse(
      { error: `Field "zones" must be an array with 1 to ${MAX_ZONES_PER_REQUEST} entries.` },
      400,
    );
  }

  const nowIso = new Date().toISOString();
  const readingRows: SensorReadingInsert[] = [];

  for (let i = 0; i < rawZones.length; i++) {
    const entry = rawZones[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return jsonResponse({ error: `zones[${i}] must be a JSON object.` }, 400);
    }
    const obj = entry as Record<string, unknown>;
    const zoneId = parseZoneId(obj.zone_id);
    if (zoneId === null) {
      return jsonResponse({ error: `zones[${i}].zone_id must be an integer between 1 and 5.` }, 400);
    }

    let metricsAdded = 0;
    for (const rule of METRIC_RULES) {
      if (!(rule.key in obj) || obj[rule.key] === undefined || obj[rule.key] === null) {
        continue;
      }
      const parsedVal = parseMetricValue(obj[rule.key], rule);
      if (parsedVal === null) {
        return jsonResponse(
          { error: `zones[${i}].${rule.key} is invalid (expected ${rule.kind} in range ${rule.min}..${rule.max}).` },
          400,
        );
      }
      readingRows.push({
        zone_id: zoneId,
        sensor_type: rule.key,
        value: parsedVal,
        unit: rule.unit,
        source_type: FORCED_SOURCE_TYPE,
        recorded_at: nowIso,
      });
      metricsAdded++;
    }

    if (metricsAdded === 0) {
      return jsonResponse({ error: `zones[${i}] must include at least one recognized sensor metric.` }, 400);
    }
  }

  const alertRows: AiAlertInsert[] = [];
  const rawAlerts = (payload as { alerts?: unknown }).alerts;
  if (rawAlerts !== undefined) {
    if (!Array.isArray(rawAlerts) || rawAlerts.length > MAX_ALERTS_PER_REQUEST) {
      return jsonResponse(
        { error: `Field "alerts" must be an array of at most ${MAX_ALERTS_PER_REQUEST} items.` },
        400,
      );
    }
    for (let i = 0; i < rawAlerts.length; i++) {
      const entry = rawAlerts[i];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return jsonResponse({ error: `alerts[${i}] must be a JSON object.` }, 400);
      }
      const obj = entry as Record<string, unknown>;
      const zoneId = parseZoneId(obj.zone_id);
      if (zoneId === null) {
        return jsonResponse({ error: `alerts[${i}].zone_id must be an integer between 1 and 5.` }, 400);
      }
      const alertType = typeof obj.alert_type === 'string' ? obj.alert_type.trim().toLowerCase() : '';
      if (!SAFE_ALERT_TYPE_RE.test(alertType)) {
        return jsonResponse(
          { error: `alerts[${i}].alert_type must be 2–64 lowercase letters, digits, or underscores.` },
          400,
        );
      }
      const message = sanitizePlainText(obj.message, 280);
      if (!message) {
        return jsonResponse({ error: `alerts[${i}].message must be plain text (1–280 characters).` }, 400);
      }
      const severity = typeof obj.severity === 'string' ? obj.severity.trim().toLowerCase() : 'medium';
      if (!ALLOWED_SEVERITIES.has(severity)) {
        return jsonResponse({ error: `alerts[${i}].severity must be one of: low, medium, high, critical.` }, 400);
      }
      const labelledMessage = message.startsWith('[SIMULATED]') ? message : `[SIMULATED] ${message}`;
      alertRows.push({
        zone_id: zoneId,
        alert_type: alertType,
        message: labelledMessage,
        severity,
        source_type: FORCED_SOURCE_TYPE,
        created_at: nowIso,
      });
    }
  }

  const readingsInsert = await insertIntoSupabase(supabaseUrl, serviceRoleKey, 'sensor_readings', readingRows);
  if (!readingsInsert.ok) {
    return jsonResponse(
      { error: `Database rejected sensor_readings insert (HTTP ${readingsInsert.status}).`, detail: readingsInsert.detail },
      502,
    );
  }

  if (alertRows.length > 0) {
    const alertsInsert = await insertIntoSupabase(supabaseUrl, serviceRoleKey, 'ai_alerts', alertRows);
    if (!alertsInsert.ok) {
      return jsonResponse(
        {
          error: `Saved ${readingRows.length} sensor readings, but ai_alerts insert failed (HTTP ${alertsInsert.status}).`,
          detail: alertsInsert.detail,
        },
        502,
      );
    }
  }

  return jsonResponse(
    {
      ok: true,
      source_type: FORCED_SOURCE_TYPE,
      recorded_at: nowIso,
      inserted_readings: readingRows.length,
      inserted_alerts: alertRows.length,
    },
    201,
  );
});
