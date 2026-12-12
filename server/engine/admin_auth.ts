import crypto from 'node:crypto';
import type { ResourceControlAuthStatus } from '../../shared/types.ts';
import type { CampusDatabase } from './database.ts';

const ADMIN_HASH_STATE_KEY = 'resource_control_admin_hash_v1';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS_PER_WINDOW = 10;
const MIN_SETUP_PASSCODE_LENGTH = 8;
const MAX_PASSCODE_LENGTH = 256;

interface ActiveAdminSession {
  tokenDigestHex: string;
  actorLabel: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export class AdminAuthError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'AdminAuthError';
    this.statusCode = statusCode;
  }
}

function sha256Buffer(input: string): Buffer {
  return crypto.createHash('sha256').update(input, 'utf8').digest();
}

function hashPasscodeScrypt(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPasscodeScrypt(passcode: string, encoded: string): boolean {
  const parts = encoded.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, storedHex] = parts;
  if (!salt || !storedHex || storedHex.length !== 128) return false;
  try {
    const storedBuf = Buffer.from(storedHex, 'hex');
    const candidateBuf = crypto.scryptSync(passcode, salt, 64, { N: 16384, r: 8, p: 1 });
    if (storedBuf.length !== candidateBuf.length) return false;
    return crypto.timingSafeEqual(storedBuf, candidateBuf);
  } catch {
    return false;
  }
}

export class ResourceControlAdminAuth {
  private readonly db: CampusDatabase;
  private readonly signingSecret: Buffer;
  private readonly sessions = new Map<string, ActiveAdminSession>();
  private readonly failedAttempts = new Map<string, number[]>();

  constructor(db: CampusDatabase, signingSecretOverride?: string) {
    this.db = db;
    const configuredSecret = (signingSecretOverride ?? process.env.SESSION_SECRET ?? '').trim();
    this.signingSecret =
      configuredSecret.length >= 16
        ? Buffer.from(configuredSecret, 'utf8')
        : crypto.randomBytes(32);
  }

  private getEnvPasscode(): string | null {
    const raw = process.env.ECONEX_ADMIN_PASSCODE;
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private getStoredHash(): string | null {
    const raw = this.db.getState(ADMIN_HASH_STATE_KEY);
    if (!raw || !raw.startsWith('scrypt$')) return null;
    return raw;
  }

  getAuthMode(): ResourceControlAuthStatus['authMode'] {
    if (this.getEnvPasscode()) return 'env_secret';
    if (this.getStoredHash()) return 'first_run_hash';
    return 'setup_required';
  }

  private assertNotRateLimited(clientKey: string): void {
    const now = Date.now();
    const cutoff = now - RATE_WINDOW_MS;
    const recent = (this.failedAttempts.get(clientKey) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= MAX_ATTEMPTS_PER_WINDOW) {
      this.failedAttempts.set(clientKey, recent);
      throw new AdminAuthError('Too many failed sign-in attempts. Wait a few minutes and try again.', 429);
    }
    this.failedAttempts.set(clientKey, recent);
  }

  private recordFailure(clientKey: string): void {
    const now = Date.now();
    const cutoff = now - RATE_WINDOW_MS;
    const recent = (this.failedAttempts.get(clientKey) ?? []).filter((ts) => ts > cutoff);
    recent.push(now);
    this.failedAttempts.set(clientKey, recent);
  }

  private clearFailures(clientKey: string): void {
    this.failedAttempts.delete(clientKey);
  }

  private digestToken(token: string): string {
    return crypto.createHmac('sha256', this.signingSecret).update(token, 'utf8').digest('hex');
  }

  private issueSession(actorLabel: string): { token: string; expiresAt: string; actorLabel: string } {
    this.pruneExpiredSessions();
    const token = `econex_adm_${crypto.randomBytes(32).toString('base64url')}`;
    const tokenDigestHex = this.digestToken(token);
    const now = Date.now();
    const expiresAtMs = now + SESSION_TTL_MS;
    const safeLabel = actorLabel.trim().slice(0, 64) || 'Campus Administrator';
    this.sessions.set(tokenDigestHex, {
      tokenDigestHex,
      actorLabel: safeLabel,
      createdAtMs: now,
      expiresAtMs,
    });
    return {
      token,
      expiresAt: new Date(expiresAtMs).toISOString(),
      actorLabel: safeLabel,
    };
  }

  private pruneExpiredSessions(): void {
    const now = Date.now();
    for (const [key, session] of this.sessions.entries()) {
      if (session.expiresAtMs <= now) {
        this.sessions.delete(key);
      }
    }
  }

  /**
   * One-time atomic first-run admin password claim.
   * Locked permanently once claimed in SQLite or whenever ECONEX_ADMIN_PASSCODE is configured.
   */
  setupFirstAdmin(passcode: unknown, actorLabel = 'Campus Administrator'): {
    token: string;
    expiresAt: string;
    actorLabel: string;
    status: ResourceControlAuthStatus;
  } {
    if (this.getEnvPasscode()) {
      throw new AdminAuthError('Administrator passcode is managed by the server environment secret.', 409);
    }
    if (typeof passcode !== 'string') {
      throw new AdminAuthError('Provide a valid administrator passcode.', 400);
    }
    const candidate = passcode.trim();
    if (candidate.length < MIN_SETUP_PASSCODE_LENGTH || candidate.length > MAX_PASSCODE_LENGTH) {
      throw new AdminAuthError(
        `Choose a passcode between ${MIN_SETUP_PASSCODE_LENGTH} and ${MAX_PASSCODE_LENGTH} characters.`,
        400,
      );
    }

    const encoded = hashPasscodeScrypt(candidate);
    const result = this.db.rawConnection
      .prepare('INSERT OR IGNORE INTO app_state (key, value) VALUES (?, ?)')
      .run(ADMIN_HASH_STATE_KEY, encoded);

    if (Number(result.changes ?? 0) === 0) {
      throw new AdminAuthError('Administrator passcode has already been claimed. Please sign in instead.', 409);
    }

    const session = this.issueSession(actorLabel);
    return {
      ...session,
      status: {
        authMode: this.getAuthMode(),
        authenticated: true,
        actorLabel: session.actorLabel,
        expiresAt: session.expiresAt,
      },
    };
  }

  login(passcode: unknown, clientKey: string, actorLabel = 'Campus Administrator'): {
    token: string;
    expiresAt: string;
    actorLabel: string;
    status: ResourceControlAuthStatus;
  } {
    this.assertNotRateLimited(clientKey);
    const mode = this.getAuthMode();
    if (mode === 'setup_required') {
      throw new AdminAuthError('No administrator passcode is set yet. Complete the one-time setup first.', 409);
    }
    if (typeof passcode !== 'string' || passcode.trim().length === 0 || passcode.length > MAX_PASSCODE_LENGTH) {
      this.recordFailure(clientKey);
      throw new AdminAuthError('Invalid administrator passcode.', 401);
    }

    const candidate = passcode.trim();
    const envPasscode = this.getEnvPasscode();
    let valid = false;

    if (envPasscode !== null) {
      valid = crypto.timingSafeEqual(sha256Buffer(candidate), sha256Buffer(envPasscode));
    } else {
      const storedHash = this.getStoredHash();
      valid = storedHash !== null && verifyPasscodeScrypt(candidate, storedHash);
    }

    if (!valid) {
      this.recordFailure(clientKey);
      throw new AdminAuthError('Invalid administrator passcode.', 401);
    }

    this.clearFailures(clientKey);
    const session = this.issueSession(actorLabel);
    return {
      ...session,
      status: {
        authMode: mode,
        authenticated: true,
        actorLabel: session.actorLabel,
        expiresAt: session.expiresAt,
      },
    };
  }

  extractBearerToken(authHeader: string | undefined): string | null {
    if (!authHeader || typeof authHeader !== 'string') return null;
    const match = authHeader.match(/^Bearer\s+([A-Za-z0-9._~+/-]+)$/);
    return match ? match[1] : null;
  }

  verifyToken(token: string | null): ActiveAdminSession | null {
    if (!token) return null;
    this.pruneExpiredSessions();
    const digest = this.digestToken(token);
    const session = this.sessions.get(digest);
    if (!session) return null;
    if (session.expiresAtMs <= Date.now()) {
      this.sessions.delete(digest);
      return null;
    }
    return session;
  }

  requireAuth(authHeader: string | undefined): ActiveAdminSession {
    const token = this.extractBearerToken(authHeader);
    const session = this.verifyToken(token);
    if (!session) {
      const mode = this.getAuthMode();
      throw new AdminAuthError(
        mode === 'setup_required'
          ? 'Administrator sign-in required. Set the one-time administrator passcode in the Intelligent Resource Control panel first.'
          : 'Administrator sign-in required to change automation settings or send actuator commands.',
        401,
      );
    }
    return session;
  }

  revokeToken(authHeader: string | undefined): void {
    const token = this.extractBearerToken(authHeader);
    if (!token) return;
    this.sessions.delete(this.digestToken(token));
  }

  getStatus(authHeader: string | undefined): ResourceControlAuthStatus {
    const session = this.verifyToken(this.extractBearerToken(authHeader));
    return {
      authMode: this.getAuthMode(),
      authenticated: session !== null,
      actorLabel: session?.actorLabel ?? null,
      expiresAt: session ? new Date(session.expiresAtMs).toISOString() : null,
    };
  }
}
