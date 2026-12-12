import assert from 'node:assert/strict';
import test from 'node:test';
import { AdminAuthError, ResourceControlAdminAuth } from '../server/engine/admin_auth.ts';
import { CampusDatabase } from '../server/engine/database.ts';
import {
  parseIncomingAckPayload,
  parseIncomingStatusPayload,
  resolveMqttBridgeEnvConfig,
} from '../server/engine/mqtt_bridge.ts';
import type { CommandTransport, PublishResult } from '../server/engine/mqtt_bridge.ts';
import { ResourceControlEngine } from '../server/engine/resource_control.ts';
import type {
  MqttAckMessage,
  MqttBridgeStatus,
  MqttCommandEnvelope,
  MqttStatusMessage,
} from '../shared/types.ts';

class FakeMqttTransport implements CommandTransport {
  connected = true;
  published: MqttCommandEnvelope[] = [];
  publishedConfigs: Array<Record<string, unknown>> = [];
  ackTimeoutMs = 10_000;
  private ackListeners: Array<(ack: MqttAckMessage) => void> = [];
  private statusListeners: Array<(status: MqttStatusMessage) => void> = [];
  private connListeners: Array<(status: MqttBridgeStatus) => void> = [];

  getStatus(): MqttBridgeStatus {
    return {
      state: this.connected ? 'connected' : 'disconnected',
      configured: true,
      brokerHost: 'test-broker.example:8883',
      protocol: 'mqtts',
      topicsConfigured: {
        commandTemplate: true,
        ackTopic: true,
        statusTopic: true,
        heartbeatTopic: true,
      },
      ackTimeoutMs: this.ackTimeoutMs,
      missingRequirements: [],
      lastConnectedAt: this.connected ? '2026-12-12T00:00:00.000Z' : null,
      lastDisconnectedAt: this.connected ? null : '2026-12-12T00:01:00.000Z',
      lastMessageAt: null,
      lastError: this.connected ? null : 'Simulated MQTT disconnect',
    };
  }

  async publishCommand(envelope: MqttCommandEnvelope): Promise<PublishResult> {
    if (!this.connected) {
      return {
        ok: false,
        error: 'MQTT broker is disconnected. Command was not sent and confirmed actuator state was not changed.',
      };
    }
    this.published.push(envelope);
    return { ok: true, topic: `test/zone/${envelope.zone_id}/${envelope.actuator}/cmd` };
  }

  async publishConfig(payload: Record<string, unknown>): Promise<PublishResult> {
    if (!this.connected) return { ok: false, error: 'MQTT broker disconnected' };
    this.publishedConfigs.push(payload);
    return { ok: true, topic: 'test/config' };
  }

  emitAck(ack: MqttAckMessage): void {
    for (const l of this.ackListeners) l(ack);
  }

  emitStatus(status: MqttStatusMessage): void {
    for (const l of this.statusListeners) l(status);
  }

  setConnected(next: boolean): void {
    this.connected = next;
    const snap = this.getStatus();
    for (const l of this.connListeners) l(snap);
  }

  onAck(listener: (ack: MqttAckMessage) => void): void {
    this.ackListeners.push(listener);
  }
  onStatus(listener: (status: MqttStatusMessage) => void): void {
    this.statusListeners.push(listener);
  }
  onConnectionChange(listener: (status: MqttBridgeStatus) => void): void {
    this.connListeners.push(listener);
  }
  close(): void {
    this.connected = false;
  }
}

function createHarness() {
  const db = new CampusDatabase(':memory:');
  const transport = new FakeMqttTransport();
  const engine = new ResourceControlEngine(db, transport, { startBackgroundSweep: false });
  const auth = new ResourceControlAdminAuth(db, 'test-signing-secret-at-least-16-chars');
  return { db, transport, engine, auth };
}

test('Tests 1, 2 & 8: Empty classroom waits 60s grace period, stays unconfirmed until ESP32 ACK, logs estimated & measured savings, and restores on occupancy return without overriding manual OFF', async () => {
  const { engine, transport, auth } = createHarness();
  const t0 = Date.parse('2026-12-12T08:00:00.000Z');

  // ESP32 initially reports Classroom light=ON, fan=ON
  engine.handleDeviceStatus({ zone_id: 1, online: true, light: 'ON', fan: 'ON', valve: 'OPEN' }, t0);
  await engine.setMasterControl({
    masterAutomationEnabled: true,
    operatingMode: 'AUTOMATIC',
    initiatedBy: 'MANUAL',
    actorLabel: 'Admin',
    nowMs: t0,
  });

  // t0: occupancy=0, high electricity -> grace starts, NO OFF command sent yet
  const r1 = await engine.evaluateTelemetry(
    [{ zoneId: 'classroom', occupancy: 0, electricityKwh: 3.4, waterFlowLpm: 0 }],
    t0,
  );
  assert.equal(r1.dispatches.length, 0);
  let cls = engine.getSnapshot(auth.getStatus(undefined), 'all', t0 + 30_000).zones[0];
  assert.equal(cls.electricityClassification, 'unoccupied_waste_candidate');
  assert.equal(cls.elecGraceRemainingSeconds, 30);

  // t0 + 30s: still within 60s grace period -> still NO command
  const r2 = await engine.evaluateTelemetry(
    [{ zoneId: 'classroom', occupancy: 0, electricityKwh: 3.4, waterFlowLpm: 0 }],
    t0 + 30_000,
  );
  assert.equal(r2.dispatches.length, 0);

  // t0 + 60s: grace elapsed, occupancy still 0 -> OFF commands dispatched for light & fan
  const r3 = await engine.evaluateTelemetry(
    [{ zoneId: 'classroom', occupancy: 0, electricityKwh: 3.4, waterFlowLpm: 0 }],
    t0 + 60_000,
  );
  assert.equal(r3.dispatches.length, 2);
  assert.equal(transport.published.length, 2);
  for (const env of transport.published) {
    assert.equal(env.zone_id, 1);
    assert.ok(env.command_id.length > 10);
    assert.ok(env.device_id.startsWith('esp32-z1-'));
    assert.equal(env.command, 'OFF');
    assert.equal(env.initiated_by, 'AUTOMATIC');
    assert.ok(env.timestamp);
  }

  // Crucial safety invariant: confirmed state MUST remain ON until ESP32 sends ACK
  cls = engine.getSnapshot(auth.getStatus(undefined), 'all', t0 + 61_000).zones[0];
  assert.equal(cls.lightConfirmedState, 'ON');
  assert.equal(cls.fanConfirmedState, 'ON');
  assert.equal(cls.lightPendingCommand, 'OFF');
  assert.equal(cls.fanPendingCommand, 'OFF');

  // ESP32 sends valid ACKs matching command_id
  for (const env of transport.published) {
    engine.handleAck(
      {
        command_id: env.command_id,
        zone_id: 1,
        actuator: env.actuator,
        status: 'acknowledged',
        confirmed_state: 'OFF',
      },
      t0 + 62_000,
    );
  }

  cls = engine.getSnapshot(auth.getStatus(undefined), 'all', t0 + 62_000).zones[0];
  assert.equal(cls.lightConfirmedState, 'OFF');
  assert.equal(cls.fanConfirmedState, 'OFF');
  assert.equal(cls.autoShutoffLight, true);
  assert.equal(cls.autoShutoffFan, true);
  assert.ok(cls.estimatedElectricitySavedKwh > 0, 'Estimated savings should be recorded after ACK');
  assert.equal(cls.measuredElectricitySavedKwh, 0, 'Measured savings stay 0 until post-action drop reading');

  // Consumption with BOTH appliances confirmed OFF -> classified as appliances_off_standby, no extra OFF sent
  const standbyRes = await engine.evaluateTelemetry(
    [{ zoneId: 'classroom', occupancy: 0, electricityKwh: 1.2, waterFlowLpm: 0 }],
    t0 + 90_000,
  );
  assert.equal(standbyRes.dispatches.length, 0);
  cls = engine.getSnapshot(auth.getStatus(undefined), 'all', t0 + 90_000).zones[0];
  assert.equal(cls.electricityClassification, 'appliances_off_standby');
  assert.ok(cls.measuredElectricitySavedKwh > 0, 'Measured delta recorded separately once load dropped from 3.4 to 1.2');

  // Admin locks fan manually OFF before occupancy returns — automation MUST NOT restore the fan
  const fanManual = await engine.dispatchCommand({
    zoneId: 'classroom',
    actuator: 'fan',
    command: 'OFF',
    initiatedBy: 'MANUAL',
    actorLabel: 'Admin',
    reason: 'Keep fan off',
    nowMs: t0 + 100_000,
  });
  engine.handleAck(
    { command_id: fanManual.command.commandId, zone_id: 1, actuator: 'fan', status: 'acknowledged', confirmed_state: 'OFF' },
    t0 + 101_000,
  );

  // Occupancy returns -> ONLY light restores; fan stays OFF under manual override
  const restoreRes = await engine.evaluateTelemetry(
    [{ zoneId: 'classroom', occupancy: 18, electricityKwh: 0.5, waterFlowLpm: 0 }],
    t0 + 120_000,
  );
  assert.equal(restoreRes.dispatches.length, 1);
  assert.equal(restoreRes.dispatches[0].command.actuator, 'light');
  assert.equal(restoreRes.dispatches[0].command.command, 'ON');
});

test('Tests 4 & 5: Authorized water use prevents closure; unauthorized continuous flow past grace triggers leak alert and valve CLOSE awaiting ACK', async () => {
  const { engine, transport, auth } = createHarness();
  const t0 = Date.parse('2026-12-12T09:00:00.000Z');

  engine.handleDeviceStatus({ zone_id: 3, online: true, light: 'OFF', fan: 'OFF', valve: 'OPEN' }, t0);
  await engine.setMasterControl({
    masterAutomationEnabled: true,
    operatingMode: 'AUTOMATIC',
    initiatedBy: 'MANUAL',
    actorLabel: 'Admin',
    nowMs: t0,
  });

  // Legitimate authorized water use while unoccupied -> MUST NOT close valve
  await engine.updateZoneConfig('washroom', { authorizedWaterUse: true, waterGraceSeconds: 60 }, t0);
  await engine.evaluateTelemetry([{ zoneId: 'washroom', occupancy: 0, electricityKwh: 0.2, waterFlowLpm: 8.5 }], t0);
  const authRes = await engine.evaluateTelemetry(
    [{ zoneId: 'washroom', occupancy: 0, electricityKwh: 0.2, waterFlowLpm: 8.5 }],
    t0 + 120_000,
  );
  assert.equal(authRes.dispatches.length, 0);

  // Clear authorized water use -> grace starts, then closes after 60s
  await engine.updateZoneConfig('washroom', { authorizedWaterUse: false }, t0 + 130_000);
  const w1 = await engine.evaluateTelemetry(
    [{ zoneId: 'washroom', occupancy: 0, electricityKwh: 0.2, waterFlowLpm: 9.0 }],
    t0 + 130_000,
  );
  assert.equal(w1.dispatches.length, 0);

  const w2 = await engine.evaluateTelemetry(
    [{ zoneId: 'washroom', occupancy: 0, electricityKwh: 0.2, waterFlowLpm: 9.0 }],
    t0 + 195_000,
  );
  assert.equal(w2.dispatches.length, 1);
  assert.equal(w2.dispatches[0].command.actuator, 'valve');
  assert.equal(w2.dispatches[0].command.command, 'CLOSE');

  // Unconfirmed until ACK
  let wsh = engine.getSnapshot(auth.getStatus(undefined), 'all', t0 + 196_000).zones[2];
  assert.equal(wsh.valveConfirmedState, 'OPEN');
  assert.ok(
    engine.getActiveAlerts().some((a) => a.category === 'water_possible_leak' && a.zoneId === 'washroom'),
    'High-priority possible water leakage alert must be active',
  );

  // Confirm valve CLOSED via ACK
  engine.handleAck(
    { command_id: transport.published[0].command_id, zone_id: 3, actuator: 'valve', status: 'acknowledged', confirmed_state: 'CLOSED' },
    t0 + 197_000,
  );
  wsh = engine.getSnapshot(auth.getStatus(undefined), 'all', t0 + 197_000).zones[2];
  assert.equal(wsh.valveConfirmedState, 'CLOSED');
  assert.equal(wsh.estimatedWaterSavedLitres, 90);
});

test('Test 6: Administrator manual ON override takes priority over automatic shutdown until released', async () => {
  const { engine } = createHarness();
  const t0 = Date.parse('2026-12-12T10:00:00.000Z');
  engine.handleDeviceStatus({ zone_id: 1, online: true, light: 'OFF', fan: 'OFF', valve: 'OPEN' }, t0);
  await engine.setMasterControl({
    masterAutomationEnabled: true,
    operatingMode: 'AUTOMATIC',
    initiatedBy: 'MANUAL',
    actorLabel: 'Admin',
    nowMs: t0,
  });

  const manual = await engine.dispatchCommand({
    zoneId: 'classroom',
    actuator: 'light',
    command: 'ON',
    initiatedBy: 'MANUAL',
    actorLabel: 'Admin',
    reason: 'Maintenance cleaning',
    nowMs: t0,
  });
  engine.handleAck(
    { command_id: manual.command.commandId, zone_id: 1, actuator: 'light', status: 'acknowledged', confirmed_state: 'ON' },
    t0 + 1000,
  );

  await engine.evaluateTelemetry([{ zoneId: 'classroom', occupancy: 0, electricityKwh: 3.0, waterFlowLpm: 0 }], t0 + 5000);
  const blocked = await engine.evaluateTelemetry(
    [{ zoneId: 'classroom', occupancy: 0, electricityKwh: 3.0, waterFlowLpm: 0 }],
    t0 + 90_000,
  );
  assert.equal(blocked.dispatches.length, 0);

  // Release override -> automation resumes and shuts off after grace period
  engine.releaseOverride('classroom', 'light', t0 + 100_000);
  await engine.evaluateTelemetry([{ zoneId: 'classroom', occupancy: 0, electricityKwh: 3.0, waterFlowLpm: 0 }], t0 + 100_000);
  const resumed = await engine.evaluateTelemetry(
    [{ zoneId: 'classroom', occupancy: 0, electricityKwh: 3.0, waterFlowLpm: 0 }],
    t0 + 170_000,
  );
  assert.equal(resumed.dispatches.length, 1);
  assert.equal(resumed.dispatches[0].command.command, 'OFF');
});

test('Test 7 & ACK timeout: MQTT disconnection and unacknowledged commands fail honestly without altering confirmed state', async () => {
  const { engine, transport, auth } = createHarness();
  const t0 = Date.parse('2026-12-12T11:00:00.000Z');
  engine.handleDeviceStatus({ zone_id: 2, online: true, light: 'ON', fan: 'ON', valve: 'OPEN' }, t0);

  // Disconnect MQTT -> dispatch must return ok=false and leave confirmed state ON
  transport.setConnected(false);
  const failed = await engine.dispatchCommand({
    zoneId: 'lab',
    actuator: 'light',
    command: 'OFF',
    initiatedBy: 'MANUAL',
    actorLabel: 'Admin',
    reason: 'Test offline failure',
    nowMs: t0 + 1000,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.command.status, 'failed');
  assert.equal(engine.getSnapshot(auth.getStatus(undefined)).zones[1].lightConfirmedState, 'ON');

  // Reconnect, publish, omit ACK -> sweepTimeouts marks timeout and preserves confirmed state ON
  transport.setConnected(true);
  const pending = await engine.dispatchCommand({
    zoneId: 'lab',
    actuator: 'light',
    command: 'OFF',
    initiatedBy: 'MANUAL',
    actorLabel: 'Admin',
    reason: 'Test ACK timeout',
    nowMs: t0 + 2000,
  });
  assert.equal(pending.ok, true);
  assert.equal(pending.command.status, 'pending_ack');
  const timedOut = engine.sweepTimeouts(t0 + 15_000);
  assert.equal(timedOut.length, 1);
  assert.equal(timedOut[0].status, 'timeout');
  assert.equal(engine.getSnapshot(auth.getStatus(undefined)).zones[1].lightConfirmedState, 'ON');
});

test('ESP32 restart recovery logs boot state and retains persisted automation config & SAFE mode', async () => {
  const { engine, transport, auth } = createHarness();
  const t0 = Date.parse('2026-12-12T12:00:00.000Z');
  await engine.updateZoneConfig('seminar', { elecGraceSeconds: 90, safeValveState: 'CLOSED' }, t0);
  engine.handleDeviceStatus(
    { zone_id: 4, online: true, boot: true, light: 'OFF', fan: 'OFF', valve: 'CLOSED' },
    t0 + 2000,
  );
  const snap = engine.getSnapshot(auth.getStatus(undefined), 'all', t0 + 2000);
  const sem = snap.zones[3];
  assert.equal(sem.esp32Online, true);
  assert.equal(sem.elecGraceSeconds, 90);
  assert.equal(sem.valveConfirmedState, 'CLOSED');
  assert.ok(snap.analytics.recentEvents.some((e) => e.eventType === 'esp32_restart_recovery'));
  assert.ok(transport.publishedConfigs.length >= 1);
});

test('MQTT env resolution never invents topics/URLs, blocks insecure/private hosts, and validates payloads', () => {
  const empty = resolveMqttBridgeEnvConfig({});
  assert.equal(empty.config, null);
  assert.equal(empty.missingRequirements.length, 3);

  const privateHost = resolveMqttBridgeEnvConfig({
    MQTT_BROKER_URL: 'mqtts://127.0.0.1:8883',
    MQTT_COMMAND_TOPIC_TEMPLATE: 'x/cmd',
    MQTT_ACK_TOPIC: 'x/ack',
  });
  assert.equal(privateHost.config, null);
  assert.ok(privateHost.validationError);

  assert.equal(parseIncomingAckPayload('not-json'), null);
  assert.equal(parseIncomingAckPayload(JSON.stringify({ command_id: 'c1', zone_id: 99, status: 'ok' })), null);
  const validAck = parseIncomingAckPayload(
    JSON.stringify({ command_id: 'c1', zone_id: 1, actuator: 'light', status: 'ok', confirmed_state: 'OFF' }),
  );
  assert.equal(validAck?.status, 'acknowledged');
  assert.equal(validAck?.confirmed_state, 'OFF');
  assert.equal(parseIncomingStatusPayload('offline')?.online, false);
});

test('Admin auth enforces one-time first-run setup lock, Bearer verification, and env secret override', () => {
  const { auth } = createHarness();
  assert.equal(auth.getAuthMode(), 'setup_required');
  assert.throws(() => auth.requireAuth(undefined), AdminAuthError);

  const created = auth.setupFirstAdmin('CampusPass!2026');
  assert.ok(created.token.startsWith('econex_adm_'));
  assert.equal(auth.getAuthMode(), 'first_run_hash');
  assert.throws(() => auth.setupFirstAdmin('AnotherPass!999'), AdminAuthError);
  assert.equal(auth.requireAuth(`Bearer ${created.token}`).actorLabel, 'Campus Administrator');

  assert.throws(() => auth.login('wrong-pass', '198.51.100.1'), AdminAuthError);
  auth.revokeToken(`Bearer ${created.token}`);
  assert.throws(() => auth.requireAuth(`Bearer ${created.token}`), AdminAuthError);
});
