import assert from 'node:assert/strict';
import test from 'node:test';
import { SmartAlertError } from '../server/engine/smart_alert_network.ts';
import { GreenCampusRuntime } from '../server/runtime.ts';

const ALL_TEN_SCENARIOS = [
  'empty_classroom_fan',
  'empty_classroom_lights',
  'lab_after_hours',
  'washroom_water_leak',
  'seminar_elec_waste',
  'no_available_recipient',
  'duplicate_prevention',
  'offline_delivery_queue',
  'acknowledge_and_resolve',
  'simulated_off_action',
] as const;

test('All 10 ECONEX Smart Alert & Action Network scenarios pass offline with SIMULATED labels', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    for (const scenarioId of ALL_TEN_SCENARIOS) {
      const result = runtime.runSmartAlertScenario(scenarioId, 'usr-admin-01');
      assert.equal(result.scenarioId, scenarioId);
      assert.equal(result.dataSourceLabel, 'SIMULATED');
      assert.equal(
        result.passed,
        true,
        `Scenario "${scenarioId}" failed: ${result.summary} | ${result.details.join(' ; ')}`,
      );
      assert.ok(result.alertId, `Scenario "${scenarioId}" should produce an alertId`);
    }

    const dash = runtime.getSmartAlertDashboard('usr-admin-01');
    assert.ok(dash.settings.pushServiceConfigured === false, 'External push should report NOT configured by default');
    assert.equal(dash.savingsSummary.measured.electricityKwh, 0, 'Simulated runs must never record measured electricity savings');
    assert.equal(dash.savingsSummary.measured.waterLitres, 0, 'Simulated runs must never record measured water savings');
    assert.ok(dash.savingsSummary.simulated.electricityKwh > 0, 'Simulated actions should accumulate simulated electricity savings');
  } finally {
    runtime.db.close();
  }
});

test('Offline notification queue stays queued_offline until explicitly flushed', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    const res = runtime.runSmartAlertScenario('offline_delivery_queue', 'usr-admin-01');
    assert.equal(res.passed, true);
    assert.ok(res.alertId);

    const queuedRows = runtime.db.rawConnection
      .prepare(`SELECT status, delivered_at FROM alert_deliveries WHERE alert_id = ?`)
      .all(res.alertId) as Array<{ status: string; delivered_at: string | null }>;
    assert.ok(queuedRows.length > 0);
    for (const row of queuedRows) {
      assert.equal(row.status, 'queued_offline');
      assert.equal(row.delivered_at, null);
    }

    const flushed = runtime.alerts.flushOfflineQueue(runtime.getSnapshot().simulationClock, true);
    assert.ok(flushed.deliveredCount >= queuedRows.length);
    assert.equal(flushed.remainingCount, 0);

    const deliveredRows = runtime.db.rawConnection
      .prepare(`SELECT status, delivered_at FROM alert_deliveries WHERE alert_id = ?`)
      .all(res.alertId) as Array<{ status: string; delivered_at: string | null }>;
    for (const row of deliveredRows) {
      assert.equal(row.status, 'delivered_in_app');
      assert.ok(row.delivered_at, 'Flushed notification should record delivered_at timestamp');
    }
    assert.equal(runtime.alerts.getSettings().simulateOfflineDelivery, false);
  } finally {
    runtime.db.close();
  }
});

test('Cooldown suppression prevents recreating an identical alert immediately after resolution', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    const first = runtime.runSmartAlertScenario('acknowledge_and_resolve', 'usr-admin-01');
    assert.equal(first.passed, true);

    // Re-turn fan ON within the default 180-minute cooldown window
    const nextClock = new Date(Date.parse(runtime.getSnapshot().simulationClock) + 15 * 60_000).toISOString();
    runtime.alerts.setVirtualDeviceStateRaw('dev-cls-fans', 'ON', nextClock, 'Cooldown probe', 'scenario_injection');
    const evalRes = runtime.evaluateSmartAlerts({ overridePersistenceMinutes: 90, skipDeviceSync: true });
    assert.equal(
      evalRes.createdAlertIds.length,
      0,
      `Expected cooldown suppression to prevent immediate re-creation, got: ${evalRes.createdAlertIds.join(', ')}`,
    );
  } finally {
    runtime.db.close();
  }
});

test('Server-side student privacy redaction prevents leaking peer student PII across roles and exports', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    runtime.runSmartAlertScenario('empty_classroom_fan', 'usr-admin-01');
    runtime.runSmartAlertScenario('acknowledge_and_resolve', 'usr-admin-01');

    const forbiddenPeerTokens = [
      'Neha Verma',
      'neha.verma@student.econex.local',
      '555-0187',
      'STU-2026-1087',
    ];

    for (const viewerId of ['usr-stu-01', 'usr-fac-cls-01', 'usr-mnt-01', 'usr-admin-01']) {
      const payload = JSON.stringify(runtime.getSmartAlertDashboard(viewerId));
      const exportPayload = JSON.stringify(runtime.alerts.getAllAlertsForExport(viewerId));
      for (const token of forbiddenPeerTokens) {
        assert.equal(
          payload.includes(token),
          false,
          `Dashboard for viewer ${viewerId} leaked student token "${token}"`,
        );
        assert.equal(
          exportPayload.includes(token),
          false,
          `Export for viewer ${viewerId} leaked student token "${token}"`,
        );
      }
    }

    // Non-student viewers also must not see the first student's personal details
    const stu1Tokens = ['Aarav Kulkarni', 'aarav.kulkarni@student.econex.local', '555-0142', 'STU-2026-1042'];
    for (const viewerId of ['usr-stu-02', 'usr-fac-cls-01', 'usr-mnt-01', 'usr-admin-01']) {
      const payload = JSON.stringify(runtime.getSmartAlertDashboard(viewerId));
      for (const token of stu1Tokens) {
        assert.equal(
          payload.includes(token),
          false,
          `Dashboard for viewer ${viewerId} leaked student #1 token "${token}"`,
        );
      }
    }
  } finally {
    runtime.db.close();
  }
});

test('Role-based authorization blocks student accounts from admin settings, routing, manual verify, and resolve', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    const scenario = runtime.runSmartAlertScenario('empty_classroom_fan', 'usr-admin-01');
    assert.ok(scenario.alertId);
    const rules = runtime.alerts.getRoutingRules();
    assert.ok(rules.length > 0);
    const nowIso = runtime.getSnapshot().simulationClock;

    const assertForbidden = (fn: () => unknown, label: string) => {
      assert.throws(
        fn,
        (err: unknown) => err instanceof SmartAlertError && err.statusCode === 403,
        `Expected 403 SmartAlertError for ${label}`,
      );
    };

    assertForbidden(
      () => runtime.alerts.updateSettings({ cooldownMinutes: 30 }, 'usr-stu-01'),
      'student updating global settings',
    );
    assertForbidden(
      () => runtime.alerts.updateRoutingRule(rules[0].id, { enabled: false }, 'usr-stu-01'),
      'student updating routing rule',
    );
    assertForbidden(
      () =>
        runtime.alerts.addRecipient(
          {
            fullName: 'Unauthorized User',
            role: 'faculty',
            building: 'West Academic Wing',
            floor: 'Floor 1',
            assignedZones: ['classroom'],
            responsibility: 'Test',
          },
          'usr-stu-01',
        ),
      'student adding recipient',
    );

    // Student CAN acknowledge and report action
    runtime.alerts.acknowledgeAlert(scenario.alertId, 'usr-stu-01', 'Checking room now.', nowIso);
    runtime.alerts.reportAction(scenario.alertId, 'usr-stu-01', 'Fan turned off.', nowIso, true);

    assertForbidden(
      () => runtime.alerts.verifyAlert(scenario.alertId!, 'usr-stu-01', 'manual', 'Manual attempt', null, nowIso, false),
      'student performing manual verification',
    );
    assertForbidden(
      () => runtime.alerts.resolveAlert(scenario.alertId!, 'usr-stu-01', 'Resolve attempt', nowIso),
      'student resolving alert',
    );
  } finally {
    runtime.db.close();
  }
});

test('Physical hardware actuation is permanently rejected and protected critical loads cannot be turned OFF', () => {
  const runtime = new GreenCampusRuntime(':memory:');
  try {
    assert.throws(
      () =>
        runtime.simulateVirtualDevice({
          deviceId: 'dev-cls-fans',
          targetState: 'OFF',
          viewerId: 'usr-admin-01',
          targetHardware: 'physical',
        }),
      (err: unknown) => err instanceof SmartAlertError && err.statusCode === 403,
      'Physical relay toggle must be hard-rejected with 403',
    );

    for (const protectedId of ['dev-lab-server', 'dev-cnt-fridge']) {
      assert.throws(
        () =>
          runtime.simulateVirtualDevice({
            deviceId: protectedId,
            targetState: 'OFF',
            viewerId: 'usr-admin-01',
            targetHardware: 'virtual',
          }),
        (err: unknown) => err instanceof SmartAlertError && err.statusCode === 400,
        `Protected device ${protectedId} must not be allowed to switch OFF`,
      );
    }
  } finally {
    runtime.db.close();
  }
});
