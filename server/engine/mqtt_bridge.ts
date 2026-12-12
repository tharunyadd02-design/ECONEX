import crypto from 'node:crypto';
import net from 'node:net';
import mqtt from 'mqtt';
import type { MqttClient } from 'mqtt';
import type {
  ActuatorKind,
  ControlOperatingMode,
  MqttAckMessage,
  MqttBridgeStatus,
  MqttCommandEnvelope,
  MqttConnectionState,
  MqttStatusMessage,
} from '../../shared/types.ts';

const MAX_INCOMING_PAYLOAD_BYTES = 16 * 1024;
const ALLOWED_ZONE_NUMS = new Set([1, 2, 3, 4, 5]);
const ALLOWED_ACTUATORS = new Set<string>(['light', 'fan', 'valve']);
const ALLOWED_CONFIRMED_STATES = new Set<string>(['ON', 'OFF', 'OPEN', 'CLOSED']);
const ALLOWED_MODES = new Set<string>(['MANUAL', 'AUTOMATIC', 'SAFE']);
const DEFAULT_ACK_TIMEOUT_MS = 10_000;

export interface PublishResult {
  ok: boolean;
  topic?: string;
  error?: string;
}

export interface CommandTransport {
  getStatus(): MqttBridgeStatus;
  publishCommand(envelope: MqttCommandEnvelope): Promise<PublishResult>;
  publishConfig?(payload: Record<string, unknown>): Promise<PublishResult>;
  onAck(listener: (ack: MqttAckMessage) => void): void;
  onStatus(listener: (status: MqttStatusMessage) => void): void;
  onConnectionChange(listener: (status: MqttBridgeStatus) => void): void;
  close(): void;
}

interface ParsedMqttConfig {
  brokerUrl: string;
  brokerHost: string;
  protocol: string;
  username?: string;
  password?: string;
  clientId: string;
  commandTopicTemplate: string;
  ackTopic: string;
  statusTopic?: string;
  heartbeatTopic?: string;
  configTopic?: string;
  ackTimeoutMs: number;
}

function isDisallowedHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')) {
    return true;
  }
  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const octets = lower.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n))) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
    return false;
  }
  return false;
}

function isSafePublishTopicTemplate(raw: string): boolean {
  if (!raw || raw.length > 200) return false;
  if (/[+#\r\n\0]/.test(raw)) return false;
  return true;
}

function isSafeSubscribeTopic(raw: string): boolean {
  if (!raw || raw.length > 200) return false;
  if (/[\r\n\0]/.test(raw)) return false;
  return true;
}

function clampAckTimeout(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_ACK_TIMEOUT_MS;
  return Math.max(1500, Math.min(60_000, Math.floor(n)));
}

/**
 * Resolves MQTT broker configuration strictly from server-side environment variables.
 * Never invents broker URLs or MQTT topics when configuration has not been supplied.
 */
export function resolveMqttBridgeEnvConfig(
  env: Record<string, string | undefined> = process.env,
): { config: ParsedMqttConfig | null; missingRequirements: string[]; validationError: string | null; topicsConfigured: MqttBridgeStatus['topicsConfigured']; ackTimeoutMs: number } {
  const brokerUrl = (env.MQTT_BROKER_URL ?? '').trim();
  const commandTopicTemplate = (env.MQTT_COMMAND_TOPIC_TEMPLATE ?? '').trim();
  const ackTopic = (env.MQTT_ACK_TOPIC ?? '').trim();
  const statusTopic = (env.MQTT_STATUS_TOPIC ?? '').trim();
  const heartbeatTopic = (env.MQTT_HEARTBEAT_TOPIC ?? '').trim();
  const configTopic = (env.MQTT_CONFIG_TOPIC ?? '').trim();
  const username = (env.MQTT_USERNAME ?? '').trim();
  const password = env.MQTT_PASSWORD ?? '';
  const allowInsecure = env.MQTT_ALLOW_INSECURE === 'true';
  const ackTimeoutMs = clampAckTimeout(env.MQTT_ACK_TIMEOUT_MS);

  const topicsConfigured = {
    commandTemplate: commandTopicTemplate.length > 0,
    ackTopic: ackTopic.length > 0,
    statusTopic: statusTopic.length > 0,
    heartbeatTopic: heartbeatTopic.length > 0,
  };

  const missingRequirements: string[] = [];
  if (!brokerUrl) {
    missingRequirements.push('MQTT_BROKER_URL (TLS broker URI, e.g. mqtts://<broker-host>:8883)');
  }
  if (!commandTopicTemplate) {
    missingRequirements.push('MQTT_COMMAND_TOPIC_TEMPLATE (your existing ESP32 command topic; supports optional {zone_id} and {device_id})');
  }
  if (!ackTopic) {
    missingRequirements.push('MQTT_ACK_TOPIC (your existing ESP32 acknowledgement topic or wildcard)');
  }

  if (missingRequirements.length > 0) {
    return { config: null, missingRequirements, validationError: null, topicsConfigured, ackTimeoutMs };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(brokerUrl);
  } catch {
    return {
      config: null,
      missingRequirements: [],
      validationError: 'MQTT_BROKER_URL is not a valid URL.',
      topicsConfigured,
      ackTimeoutMs,
    };
  }

  const secureProtocols = new Set(['mqtts:', 'wss:']);
  const insecureProtocols = new Set(['mqtt:', 'ws:']);
  const protocolOk =
    secureProtocols.has(parsedUrl.protocol) ||
    (allowInsecure && insecureProtocols.has(parsedUrl.protocol));

  if (!protocolOk) {
    return {
      config: null,
      missingRequirements: [],
      validationError: 'MQTT_BROKER_URL must use mqtts:// or wss:// (TLS required).',
      topicsConfigured,
      ackTimeoutMs,
    };
  }

  if (isDisallowedHost(parsedUrl.hostname)) {
    return {
      config: null,
      missingRequirements: [],
      validationError: 'MQTT_BROKER_URL cannot target localhost, loopback, or private network hosts.',
      topicsConfigured,
      ackTimeoutMs,
    };
  }

  if (!isSafePublishTopicTemplate(commandTopicTemplate)) {
    return {
      config: null,
      missingRequirements: [],
      validationError: 'MQTT_COMMAND_TOPIC_TEMPLATE cannot contain MQTT wildcards (+ or #) or control characters.',
      topicsConfigured,
      ackTimeoutMs,
    };
  }

  if (!isSafeSubscribeTopic(ackTopic)) {
    return {
      config: null,
      missingRequirements: [],
      validationError: 'MQTT_ACK_TOPIC contains invalid characters.',
      topicsConfigured,
      ackTimeoutMs,
    };
  }

  const clientIdBase = (env.MQTT_CLIENT_ID ?? 'econex-server').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'econex-server';
  const clientId = `${clientIdBase}-${crypto.randomBytes(4).toString('hex')}`;

  return {
    config: {
      brokerUrl,
      brokerHost: parsedUrl.host,
      protocol: parsedUrl.protocol.replace(/:$/, ''),
      username: username || undefined,
      password: password || undefined,
      clientId,
      commandTopicTemplate,
      ackTopic,
      statusTopic: statusTopic && isSafeSubscribeTopic(statusTopic) ? statusTopic : undefined,
      heartbeatTopic: heartbeatTopic && isSafeSubscribeTopic(heartbeatTopic) ? heartbeatTopic : undefined,
      configTopic: configTopic && isSafePublishTopicTemplate(configTopic) ? configTopic : undefined,
      ackTimeoutMs,
    },
    missingRequirements: [],
    validationError: null,
    topicsConfigured,
    ackTimeoutMs,
  };
}

export function renderCommandTopic(template: string, envelope: MqttCommandEnvelope): string {
  const safeDevice = envelope.device_id.replace(/[^A-Za-z0-9_-]/g, '');
  return template
    .replaceAll('{zone_id}', String(envelope.zone_id))
    .replaceAll('{zone_key}', envelope.zone_key)
    .replaceAll('{device_id}', safeDevice)
    .replaceAll('{actuator}', envelope.actuator);
}

export function parseIncomingAckPayload(raw: string): MqttAckMessage | null {
  if (Buffer.byteLength(raw, 'utf8') > MAX_INCOMING_PAYLOAD_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  const commandId = typeof obj.command_id === 'string' ? obj.command_id.trim() : '';
  const zoneNum = Number(obj.zone_id);
  if (!commandId || commandId.length > 128 || !ALLOWED_ZONE_NUMS.has(zoneNum)) return null;

  const rawStatus = String(obj.status ?? '').trim().toLowerCase();
  let status: MqttAckMessage['status'] | null = null;
  if (rawStatus === 'acknowledged' || rawStatus === 'ack' || rawStatus === 'ok' || rawStatus === 'confirmed' || rawStatus === 'success') {
    status = 'acknowledged';
  } else if (rawStatus === 'rejected' || rawStatus === 'invalid') {
    status = 'rejected';
  } else if (rawStatus === 'failed' || rawStatus === 'error') {
    status = 'failed';
  }
  if (!status) return null;

  const rawActuator = typeof obj.actuator === 'string' ? obj.actuator.trim().toLowerCase() : undefined;
  const actuator = rawActuator && ALLOWED_ACTUATORS.has(rawActuator) ? (rawActuator as ActuatorKind) : undefined;

  const stateCandidate = obj.confirmed_state ?? obj.state;
  const rawState = typeof stateCandidate === 'string' ? stateCandidate.trim().toUpperCase() : undefined;
  const confirmedState =
    rawState && ALLOWED_CONFIRMED_STATES.has(rawState)
      ? (rawState as MqttAckMessage['confirmed_state'])
      : undefined;

  const errorMessage =
    typeof obj.error_message === 'string'
      ? obj.error_message.trim().slice(0, 240)
      : typeof obj.error === 'string'
        ? obj.error.trim().slice(0, 240)
        : undefined;

  return {
    command_id: commandId,
    zone_id: zoneNum as 1 | 2 | 3 | 4 | 5,
    device_id: typeof obj.device_id === 'string' ? obj.device_id.trim().slice(0, 64) : undefined,
    actuator,
    status,
    confirmed_state: confirmedState,
    error_message: errorMessage,
    timestamp: typeof obj.timestamp === 'string' ? obj.timestamp.trim().slice(0, 48) : undefined,
  };
}

export function parseIncomingStatusPayload(raw: string): MqttStatusMessage | null {
  if (Buffer.byteLength(raw, 'utf8') > MAX_INCOMING_PAYLOAD_BYTES) return null;
  const trimmed = raw.trim();
  if (trimmed.toLowerCase() === 'online' || trimmed.toLowerCase() === 'offline') {
    return { online: trimmed.toLowerCase() === 'online', timestamp: new Date().toISOString() };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  const msg: MqttStatusMessage = {};
  if (obj.zone_id !== undefined) {
    const z = Number(obj.zone_id);
    if (!ALLOWED_ZONE_NUMS.has(z)) return null;
    msg.zone_id = z as 1 | 2 | 3 | 4 | 5;
  }
  if (typeof obj.online === 'boolean') msg.online = obj.online;
  else if (typeof obj.status === 'string') {
    const s = obj.status.trim().toLowerCase();
    if (s === 'online') msg.online = true;
    else if (s === 'offline') msg.online = false;
  }
  if (typeof obj.boot === 'boolean') msg.boot = obj.boot;

  const normBinary = (v: unknown): 'ON' | 'OFF' | undefined => {
    if (v === 'ON' || v === 'on' || v === 1 || v === true) return 'ON';
    if (v === 'OFF' || v === 'off' || v === 0 || v === false) return 'OFF';
    return undefined;
  };
  const normValve = (v: unknown): 'OPEN' | 'CLOSED' | undefined => {
    if (v === 'OPEN' || v === 'open' || v === 1 || v === true) return 'OPEN';
    if (v === 'CLOSED' || v === 'closed' || v === 'CLOSE' || v === 0 || v === false) return 'CLOSED';
    return undefined;
  };

  msg.light = normBinary(obj.light ?? obj.light_state ?? obj.light_status);
  msg.fan = normBinary(obj.fan ?? obj.fan_state ?? obj.fan_status);
  msg.valve = normValve(obj.valve ?? obj.valve_state ?? obj.valve_status);

  if (typeof obj.operating_mode === 'string') {
    const m = obj.operating_mode.trim().toUpperCase();
    if (ALLOWED_MODES.has(m)) msg.operating_mode = m as ControlOperatingMode;
  }
  if (typeof obj.sensor_error === 'boolean') msg.sensor_error = obj.sensor_error;
  if (typeof obj.sensor_error_message === 'string') {
    msg.sensor_error_message = obj.sensor_error_message.trim().slice(0, 240);
  }
  if (typeof obj.timestamp === 'string') {
    msg.timestamp = obj.timestamp.trim().slice(0, 48);
  }

  return msg;
}

function topicMatchesFilter(topic: string, filter: string): boolean {
  if (topic === filter) return true;
  const topicParts = topic.split('/');
  const filterParts = filter.split('/');
  for (let i = 0; i < filterParts.length; i++) {
    const fp = filterParts[i];
    if (fp === '#') return true;
    if (i >= topicParts.length) return false;
    if (fp !== '+' && fp !== topicParts[i]) return false;
  }
  return topicParts.length === filterParts.length;
}

export class ServerMqttBridge implements CommandTransport {
  private readonly config: ParsedMqttConfig | null;
  private readonly missingRequirements: string[];
  private readonly topicsConfigured: MqttBridgeStatus['topicsConfigured'];
  private readonly ackTimeoutMs: number;
  private client: MqttClient | null = null;
  private state: MqttConnectionState = 'not_configured';
  private lastConnectedAt: string | null = null;
  private lastDisconnectedAt: string | null = null;
  private lastMessageAt: string | null = null;
  private lastError: string | null = null;

  private readonly ackListeners: Array<(ack: MqttAckMessage) => void> = [];
  private readonly statusListeners: Array<(status: MqttStatusMessage) => void> = [];
  private readonly connListeners: Array<(status: MqttBridgeStatus) => void> = [];

  constructor(env: Record<string, string | undefined> = process.env, autoConnect = true) {
    const resolved = resolveMqttBridgeEnvConfig(env);
    this.config = resolved.config;
    this.missingRequirements = resolved.missingRequirements;
    this.topicsConfigured = resolved.topicsConfigured;
    this.ackTimeoutMs = resolved.ackTimeoutMs;
    if (resolved.validationError) {
      this.state = 'error';
      this.lastError = resolved.validationError;
    } else if (!resolved.config) {
      this.state = 'not_configured';
    } else if (autoConnect) {
      this.connect();
    } else {
      this.state = 'disconnected';
    }
  }

  private emitConnectionChange(): void {
    const snap = this.getStatus();
    for (const listener of this.connListeners) {
      try {
        listener(snap);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  connect(): void {
    if (!this.config || this.client) return;
    this.state = 'connecting';
    this.lastError = null;
    this.emitConnectionChange();

    const cfg = this.config;
    const client = mqtt.connect(cfg.brokerUrl, {
      clientId: cfg.clientId,
      username: cfg.username,
      password: cfg.password,
      clean: true,
      connectTimeout: 10_000,
      reconnectPeriod: 8_000,
      keepalive: 30,
      rejectUnauthorized: true,
    });
    this.client = client;

    client.on('connect', () => {
      this.state = 'connected';
      this.lastConnectedAt = new Date().toISOString();
      this.lastError = null;
      const topics = Array.from(
        new Set([cfg.ackTopic, cfg.statusTopic, cfg.heartbeatTopic].filter((t): t is string => Boolean(t))),
      );
      if (topics.length > 0) {
        client.subscribe(topics, { qos: 1 }, (err) => {
          if (err) {
            this.lastError = `Subscribed with error: ${err.message}`;
            this.emitConnectionChange();
          }
        });
      }
      this.emitConnectionChange();
    });

    client.on('reconnect', () => {
      if (this.state !== 'error') this.state = 'connecting';
      this.emitConnectionChange();
    });

    client.on('close', () => {
      if (this.state === 'connected' || this.state === 'connecting') {
        this.state = 'disconnected';
        this.lastDisconnectedAt = new Date().toISOString();
        this.emitConnectionChange();
      }
    });

    client.on('offline', () => {
      this.state = 'disconnected';
      this.lastDisconnectedAt = new Date().toISOString();
      this.emitConnectionChange();
    });

    client.on('error', (err) => {
      this.state = 'error';
      this.lastError = err?.message ? String(err.message).slice(0, 240) : 'MQTT broker connection error.';
      this.emitConnectionChange();
    });

    client.on('message', (topic, payloadBuf) => {
      this.lastMessageAt = new Date().toISOString();
      if (payloadBuf.length > MAX_INCOMING_PAYLOAD_BYTES) return;
      const raw = payloadBuf.toString('utf8');

      if (topicMatchesFilter(topic, cfg.ackTopic)) {
        const ack = parseIncomingAckPayload(raw);
        if (ack) {
          for (const listener of this.ackListeners) {
            try {
              listener(ack);
            } catch {
              // isolate listener error
            }
          }
          return;
        }
      }

      if (
        (cfg.statusTopic && topicMatchesFilter(topic, cfg.statusTopic)) ||
        (cfg.heartbeatTopic && topicMatchesFilter(topic, cfg.heartbeatTopic))
      ) {
        const statusMsg = parseIncomingStatusPayload(raw);
        if (statusMsg) {
          for (const listener of this.statusListeners) {
            try {
              listener(statusMsg);
            } catch {
              // isolate listener error
            }
          }
        }
      }
    });
  }

  getStatus(): MqttBridgeStatus {
    return {
      state: this.state,
      configured: this.config !== null,
      brokerHost: this.config?.brokerHost ?? null,
      protocol: this.config?.protocol ?? null,
      topicsConfigured: { ...this.topicsConfigured },
      ackTimeoutMs: this.ackTimeoutMs,
      missingRequirements: [...this.missingRequirements],
      lastConnectedAt: this.lastConnectedAt,
      lastDisconnectedAt: this.lastDisconnectedAt,
      lastMessageAt: this.lastMessageAt,
      lastError: this.lastError,
    };
  }

  async publishCommand(envelope: MqttCommandEnvelope): Promise<PublishResult> {
    if (!this.config) {
      return {
        ok: false,
        error:
          this.lastError ??
          'MQTT broker and existing ESP32 topics are not configured yet. Confirmed actuator state was not changed.',
      };
    }
    if (!this.client || !this.client.connected || this.state !== 'connected') {
      return {
        ok: false,
        error: `MQTT broker (${this.config.brokerHost}) is currently ${this.state}. Command was not sent and confirmed actuator state was not changed.`,
      };
    }
    const topic = renderCommandTopic(this.config.commandTopicTemplate, envelope);
    const payload = JSON.stringify(envelope);
    return new Promise<PublishResult>((resolve) => {
      this.client!.publish(topic, payload, { qos: 1, retain: false }, (err) => {
        if (err) {
          this.lastError = err.message.slice(0, 240);
          resolve({
            ok: false,
            topic,
            error: `MQTT publish failed: ${this.lastError}. Confirmed actuator state was not changed.`,
          });
          return;
        }
        resolve({ ok: true, topic });
      });
    });
  }

  async publishConfig(payload: Record<string, unknown>): Promise<PublishResult> {
    if (!this.config?.configTopic) {
      return { ok: false, error: 'MQTT_CONFIG_TOPIC is not configured.' };
    }
    if (!this.client || !this.client.connected || this.state !== 'connected') {
      return { ok: false, error: 'MQTT broker is disconnected.' };
    }
    return new Promise<PublishResult>((resolve) => {
      this.client!.publish(this.config!.configTopic!, JSON.stringify(payload), { qos: 1, retain: true }, (err) => {
        if (err) {
          resolve({ ok: false, error: err.message.slice(0, 240) });
          return;
        }
        resolve({ ok: true, topic: this.config!.configTopic });
      });
    });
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
    if (this.client) {
      this.client.end(true);
      this.client = null;
    }
    if (this.config) {
      this.state = 'disconnected';
    }
  }
}
