import assert from 'node:assert/strict';
import test from 'node:test';
import {
  APP_ZONE_TO_SUPABASE_ZONE_ID,
  SUPABASE_ZONE_ID_TO_APP_ZONE,
  buildWokwiTimelineSeries,
  buildWokwiZoneComparison,
  groupLatestWokwiTelemetry,
  parseWokwiSensorType,
} from '../src/lib/wokwiTelemetry.ts';

const ZONES = [
  { id: 1, zone_name: 'Classroom' },
  { id: 2, zone_name: 'Computer Laboratory' },
  { id: 3, zone_name: 'Washroom' },
  { id: 4, zone_name: 'Seminar Hall' },
  { id: 5, zone_name: 'Canteen' },
];

test('zone ID mappings cover all five campus zones cleanly', () => {
  assert.deepEqual(SUPABASE_ZONE_ID_TO_APP_ZONE, {
    1: 'classroom',
    2: 'lab',
    3: 'washroom',
    4: 'seminar',
    5: 'canteen',
  });
  assert.deepEqual(APP_ZONE_TO_SUPABASE_ZONE_ID, {
    classroom: 1,
    lab: 2,
    washroom: 3,
    seminar: 4,
    canteen: 5,
  });
});

test('parseWokwiSensorType maps all 25 configured ESP32 zone-prefixed sensor names', () => {
  const prefixes: Array<[string, number]> = [
    ['Classroom', 1],
    ['Laboratory', 2],
    ['Washroom', 3],
    ['SeminarHall', 4],
    ['Canteen', 5],
  ];
  const metrics = [
    'temperature',
    'humidity',
    'light_level',
    'electricity_usage',
    'water_flow',
  ] as const;

  for (const [prefix, expectedZone] of prefixes) {
    for (const metric of metrics) {
      const parsed = parseWokwiSensorType(`${prefix}_${metric}`);
      assert.deepEqual(parsed, { metric, inferredZoneId: expectedZone }, `Failed for ${prefix}_${metric}`);
    }
  }

  // Case-insensitive and alternate spellings + unprefixed names
  assert.deepEqual(parseWokwiSensorType('computer_laboratory_electricity_usage'), {
    metric: 'electricity_usage',
    inferredZoneId: 2,
  });
  assert.deepEqual(parseWokwiSensorType('Seminar_Hall_water_flow'), {
    metric: 'water_flow',
    inferredZoneId: 4,
  });
  assert.deepEqual(parseWokwiSensorType('temperature'), {
    metric: 'temperature',
    inferredZoneId: null,
  });
  assert.equal(parseWokwiSensorType('Classroom_unknown_metric'), null);
});

test('groupLatestWokwiTelemetry returns empty waiting state without fabricating readings', () => {
  const snap = groupLatestWokwiTelemetry({
    zoneRows: ZONES,
    readingRows: [],
    alertRows: [],
    totalReadingCount: 0,
    totalAlertCount: 0,
  });
  assert.equal(snap.zones.length, 5);
  assert.equal(snap.activeZoneCount, 0);
  assert.equal(snap.readingRowsLoaded, 0);
  assert.equal(snap.samples.length, 0);
  assert.equal(snap.alerts.length, 0);
  assert.equal(snap.latestRecordedAt, null);
  assert.equal(snap.zonesTableUsed, 'campus_zones');
  assert.equal(snap.byAppZone.classroom?.hasData, false);
  assert.equal(snap.byAppZone.classroom?.temperature, null);
  assert.equal(snap.byAppZone.classroom?.lightLevel, null);
  assert.deepEqual(snap.unmappedSensorTypes, []);
});

test('groupLatestWokwiTelemetry maps prefixed ESP32 rows, keeps latest value, and builds timeline/comparison series', () => {
  const snap = groupLatestWokwiTelemetry({
    zoneRows: ZONES,
    readingRows: [
      { id: 1, zone_id: 1, sensor_type: 'Classroom_temperature', value: 24.0, unit: '°C', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:00:00Z' },
      { id: 2, zone_id: 2, sensor_type: 'Laboratory_temperature', value: 22.0, unit: '°C', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:00:10Z' },
      { id: 3, zone_id: 1, sensor_type: 'Classroom_temperature', value: 26.5, unit: '°C', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:05:00Z' },
      { id: 4, zone_id: 1, sensor_type: 'Classroom_humidity', value: 55.2, unit: '%', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:05:00Z' },
      { id: 5, zone_id: 1, sensor_type: 'Classroom_light_level', value: 420, unit: 'lux', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:05:00Z' },
      { id: 6, zone_id: 1, sensor_type: 'Classroom_electricity_usage', value: 3.2, unit: 'kWh', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:05:00Z' },
      { id: 7, zone_id: 2, sensor_type: 'Laboratory_electricity_usage', value: 6.8, unit: 'kWh', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:05:15Z' },
      { id: 8, zone_id: 3, sensor_type: 'Washroom_water_flow', value: 9.4, unit: 'L/min', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:05:20Z' },
      { id: 9, zone_id: 4, sensor_type: 'SeminarHall_electricity_usage', value: 1.5, unit: 'kWh', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:05:25Z' },
      { id: 10, zone_id: 5, sensor_type: 'Canteen_water_flow', value: 4.6, unit: 'L/min', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:05:30Z' },
      // Unmapped column reported transparently
      { id: 11, zone_id: 1, sensor_type: 'Classroom_co2_ppm', value: 610, unit: 'ppm', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:05:30Z' },
    ],
    alertRows: [
      {
        id: 'a1',
        zone_id: 3,
        alert_type: 'washroom_continuous_water_flow',
        message: '[SIMULATED] Elevated washroom flow 9.4 L/min.',
        severity: 'high',
        source_type: 'SIMULATED',
        created_at: '2026-12-11T16:05:20Z',
      },
    ],
    totalReadingCount: 11,
    totalAlertCount: 1,
  });

  assert.equal(snap.activeZoneCount, 5);
  assert.equal(snap.readingRowsLoaded, 10);
  assert.deepEqual(snap.unmappedSensorTypes, ['Classroom_co2_ppm']);

  const classroom = snap.byAppZone.classroom!;
  assert.equal(classroom.temperature?.value, 26.5);
  assert.equal(classroom.humidity?.value, 55.2);
  assert.equal(classroom.lightLevel?.value, 420);
  assert.equal(classroom.electricityUsage?.value, 3.2);
  assert.equal(classroom.sourceLabel, 'SIMULATED');

  // All-zones temperature timeline averages across zones (24 + 22) / 2 = 23
  const tempSeries = buildWokwiTimelineSeries(snap.samples, {
    scope: 'all',
    metric: 'temperature',
    windowHours: 'all',
  });
  assert.equal(tempSeries.aggregation, 'average');
  assert.equal(tempSeries.points.length, 2);
  assert.equal(tempSeries.points[0].value, 23);
  assert.equal(tempSeries.points[1].value, 26.5);

  // All-zones electricity timeline sums across zones (3.2 + 6.8 + 1.5 = 11.5)
  const elecSeries = buildWokwiTimelineSeries(snap.samples, {
    scope: 'all',
    metric: 'electricity_usage',
    windowHours: 'all',
  });
  assert.equal(elecSeries.aggregation, 'sum');
  assert.equal(elecSeries.points.length, 1);
  assert.equal(elecSeries.points[0].value, 11.5);

  // Single-zone scope filters strictly to Classroom
  const classTemp = buildWokwiTimelineSeries(snap.samples, {
    scope: 'classroom',
    metric: 'temperature',
    windowHours: 'all',
  });
  assert.deepEqual(
    classTemp.points.map((p) => p.value),
    [24, 26.5],
  );

  // Zone comparison preserves nulls for zones without that metric (no fabricated zeros)
  const waterCmp = buildWokwiZoneComparison(snap.zones, 'water_flow');
  assert.equal(waterCmp.hasAnyValue, true);
  assert.equal(waterCmp.points.find((p) => p.appZoneId === 'classroom')?.value, null);
  assert.equal(waterCmp.points.find((p) => p.appZoneId === 'washroom')?.value, 9.4);
  assert.equal(waterCmp.points.find((p) => p.appZoneId === 'canteen')?.value, 4.6);

  assert.equal(snap.alerts.length, 1);
  assert.equal(snap.alerts[0].appZoneId, 'washroom');
});

test('groupLatestWokwiTelemetry remains compatible with unprefixed occupancy/light_status/fan_status payloads', () => {
  const snap = groupLatestWokwiTelemetry({
    zoneRows: ZONES,
    readingRows: [
      { id: 1, zone_id: 1, sensor_type: 'occupancy', value: 14, unit: 'count', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:10:00Z' },
      { id: 2, zone_id: 1, sensor_type: 'light_status', value: 1, unit: 'state', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:10:00Z' },
      { id: 3, zone_id: 1, sensor_type: 'fan_status', value: 0, unit: 'state', source_type: 'SIMULATED', recorded_at: '2026-12-11T16:10:00Z' },
    ],
    alertRows: [],
  });
  assert.equal(snap.byAppZone.classroom?.occupancy, 14);
  assert.equal(snap.byAppZone.classroom?.lightStatus, true);
  assert.equal(snap.byAppZone.classroom?.fanStatus, false);
});
