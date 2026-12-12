import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePublicSupabaseConfig } from '../server/engine/supabase_public_config.ts';
import { aggregateResearchDataset, normalizeResearchReadings } from '../src/lib/researchReadings.ts';

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature_placeholder`;
}

test('resolvePublicSupabaseConfig returns unconfigured when empty', () => {
  const res = resolvePublicSupabaseConfig({});
  assert.equal(res.configured, false);
  assert.equal(res.url, null);
  assert.equal(res.publishableKey, null);
  assert.equal(res.blockedReason, null);
});

test('resolvePublicSupabaseConfig ignores SUPABASE_SERVICE_ROLE_KEY when set alone', () => {
  const serviceJwt = makeFakeJwt({ role: 'service_role', iss: 'supabase' });
  const res = resolvePublicSupabaseConfig({
    SUPABASE_URL: 'https://campus-demo.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: serviceJwt,
  });
  assert.equal(res.configured, false);
  assert.equal(res.publishableKey, null);
  assert.match(res.blockedReason ?? '', /missing/i);
});

test('resolvePublicSupabaseConfig reports incomplete config when only key or URL is supplied', () => {
  const res = resolvePublicSupabaseConfig({
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo_key_123',
  });
  assert.equal(res.configured, false);
  assert.equal(res.url, null);
  assert.match(res.blockedReason ?? '', /SUPABASE_URL/);
});

test('resolvePublicSupabaseConfig rejects non-HTTPS, loopback, and private host URLs', () => {
  const badUrls = [
    'http://campus-demo.supabase.co',
    'https://localhost:54321',
    'https://127.0.0.1:54321',
    'https://169.254.169.254',
    'https://10.0.0.8',
    'https://192.168.1.20',
    'https://db.internal',
    'https://supabase.local',
    'not-a-url',
  ];
  for (const url of badUrls) {
    const res = resolvePublicSupabaseConfig({
      SUPABASE_URL: url,
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo_key_123',
    });
    assert.equal(res.configured, false, `Expected ${url} to be rejected`);
    assert.equal(res.url, null);
    assert.ok(res.blockedReason);
  }
});

test('resolvePublicSupabaseConfig blocks sb_secret_* and privileged JWT keys', () => {
  const secretRes = resolvePublicSupabaseConfig({
    SUPABASE_URL: 'https://campus-demo.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_secret_should_never_reach_browser',
  });
  assert.equal(secretRes.configured, false);
  assert.equal(secretRes.publishableKey, null);
  assert.match(secretRes.blockedReason ?? '', /blocked/i);

  for (const role of ['service_role', 'supabase_admin', 'postgres']) {
    const jwtRes = resolvePublicSupabaseConfig({
      SUPABASE_URL: 'https://campus-demo.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: makeFakeJwt({ role }),
    });
    assert.equal(jwtRes.configured, false, `Expected role ${role} to be blocked`);
    assert.equal(jwtRes.publishableKey, null);
    assert.match(jwtRes.blockedReason ?? '', /blocked/i);
  }
});

test('resolvePublicSupabaseConfig accepts valid HTTPS URL with publishable key or anon JWT', () => {
  const pubRes = resolvePublicSupabaseConfig({
    SUPABASE_URL: 'https://campus-demo.supabase.co/rest/v1',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_valid_browser_token',
  });
  assert.equal(pubRes.configured, true);
  assert.equal(pubRes.url, 'https://campus-demo.supabase.co');
  assert.equal(pubRes.publishableKey, 'sb_publishable_valid_browser_token');
  assert.equal(pubRes.keyType, 'publishable');
  assert.equal(pubRes.blockedReason, null);

  const anonJwt = makeFakeJwt({ role: 'anon', ref: 'campus-demo' });
  const anonRes = resolvePublicSupabaseConfig({
    VITE_SUPABASE_URL: 'https://campus-demo.supabase.co',
    VITE_SUPABASE_ANON_KEY: anonJwt,
  });
  assert.equal(anonRes.configured, true);
  assert.equal(anonRes.publishableKey, anonJwt);
  assert.equal(anonRes.keyType, 'anon_jwt');
  assert.equal(anonRes.sourceVars.urlVar, 'VITE_SUPABASE_URL');
  assert.equal(anonRes.sourceVars.keyVar, 'VITE_SUPABASE_ANON_KEY');
});

test('normalizeResearchReadings & aggregateResearchDataset keep electricity and water strictly separate', () => {
  const zones = [
    { id: 'z-1', building_name: 'Science Block A' },
    { id: 'z-2', building_name: 'Library Wing' },
  ];
  const rawRows = [
    {
      id: 1,
      recorded_at: '2024-03-04 08:00:00+00',
      zone_id: 'z-1',
      resource_type: 'electricity',
      value: 120.5,
      unit: 'kWh',
      data_source: 'REAL_RESEARCH_MEASURED',
    },
    {
      id: 2,
      recorded_at: '2024-03-04 09:00:00+00',
      zone_id: 'z-1',
      resource_type: 'electricity',
      value: 79.5,
      unit: 'kWh',
      data_source: 'REAL_RESEARCH_MEASURED',
    },
    {
      id: 3,
      recorded_at: '2024-03-04 08:00:00+00',
      zone_id: 'z-1',
      resource_type: 'water',
      value: 450,
      unit: 'L',
      data_source: 'REAL_RESEARCH_MEASURED',
    },
    {
      id: 4,
      recorded_at: '2024-04-02T10:30:00Z',
      zone_id: 'z-2',
      resource_type: 'water',
      value: 300,
      unit: 'L',
      data_source: 'REAL_RESEARCH_MEASURED',
    },
    {
      id: 5,
      recorded_at: 'invalid-date',
      zone_id: 'z-2',
      resource_type: 'water',
      value: 999,
      unit: 'L',
      data_source: 'REAL_RESEARCH_MEASURED',
    },
  ];

  const normalized = normalizeResearchReadings(rawRows, zones);
  assert.equal(normalized.readings.length, 4);
  assert.equal(normalized.skippedRows, 1);
  assert.deepEqual(normalized.distinctSources, ['REAL_RESEARCH_MEASURED']);
  assert.deepEqual(normalized.distinctBuildings, ['Library Wing', 'Science Block A']);

  const daily = aggregateResearchDataset(normalized.readings, {
    building: 'all',
    source: 'REAL_RESEARCH_MEASURED',
    granularity: 'daily',
  });
  assert.equal(daily.electricity.count, 2);
  assert.equal(daily.electricity.total, 200);
  assert.equal(daily.electricity.average, 100);
  assert.equal(daily.electricity.unit, 'kWh');

  assert.equal(daily.water.count, 2);
  assert.equal(daily.water.total, 750);
  assert.equal(daily.water.average, 375);
  assert.equal(daily.water.unit, 'L');

  assert.equal(daily.electricityByBuilding.length, 1);
  assert.equal(daily.electricityByBuilding[0].building, 'Science Block A');
  assert.equal(daily.waterByBuilding.length, 2);
  assert.equal(daily.waterByBuilding[0].building, 'Science Block A');
  assert.equal(daily.waterByBuilding[1].building, 'Library Wing');

  const monthly = aggregateResearchDataset(normalized.readings, {
    building: 'all',
    source: 'all',
    granularity: 'monthly',
  });
  assert.deepEqual(
    monthly.waterTrend.map((p) => p.bucketKey),
    ['2024-03', '2024-04'],
  );

  const filteredBuilding = aggregateResearchDataset(normalized.readings, {
    building: 'Library Wing',
    source: 'all',
    granularity: 'weekly',
  });
  assert.equal(filteredBuilding.electricity.count, 0);
  assert.equal(filteredBuilding.water.count, 1);
  assert.equal(filteredBuilding.water.total, 300);
});

test('normalizeResearchReadings supports wide-format fallback without fabricating missing channels', () => {
  const wide = normalizeResearchReadings([
    {
      id: 'w1',
      timestamp: '2024-05-10T12:00:00Z',
      building: 'Engineering Hall',
      electricity_kwh: 55.25,
      source: 'REAL_RESEARCH_MEASURED',
    },
    {
      id: 'w2',
      timestamp: '2024-05-10T13:00:00Z',
      building: 'Engineering Hall',
      water_litres: 180,
      source: 'REAL_RESEARCH_MEASURED',
    },
  ]);

  assert.equal(wide.readings.length, 2);
  assert.equal(wide.skippedRows, 0);
  assert.equal(wide.readings[0].resourceType, 'electricity');
  assert.equal(wide.readings[0].value, 55.25);
  assert.equal(wide.readings[1].resourceType, 'water');
  assert.equal(wide.readings[1].value, 180);
});

test('normalizeResearchReadings maps metric column and preserves naive ISO timestamps', () => {
  const res = normalizeResearchReadings([
    {
      id: 1,
      dataset_name: 'Building Data Genome 2',
      source_type: 'REAL_RESEARCH_MEASURED',
      building_id: 'Bobcat_education_Toni',
      recorded_at: '2016-01-01T00:00:00',
      metric: 'electricity',
      value: 19.63,
      unit: 'kWh',
      timezone: 'US/Mountain',
    },
    {
      id: 2,
      dataset_name: 'Building Data Genome 2',
      source_type: 'REAL_RESEARCH_MEASURED',
      building_id: 'Bobcat_education_Toni',
      recorded_at: '2016-01-30T23:00:00',
      metric: 'water',
      value: 125.4,
      unit: 'litres',
      timezone: 'US/Mountain',
    },
  ]);

  assert.equal(res.skippedRows, 0);
  assert.equal(res.readings.length, 2);
  assert.equal(res.readings[0].resourceType, 'electricity');
  assert.equal(res.readings[0].timestamp, '2016-01-01T00:00:00.000Z');
  assert.equal(res.readings[1].resourceType, 'water');
  assert.equal(res.readings[1].timestamp, '2016-01-30T23:00:00.000Z');
  assert.deepEqual(res.distinctDatasets, ['Building Data Genome 2']);
  assert.deepEqual(res.distinctTimezones, ['US/Mountain']);
});
