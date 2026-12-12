import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseBrowserConfig {
  configured: boolean;
  url: string | null;
  publishableKey: string | null;
  keyType: 'publishable' | 'anon_jwt' | null;
  sourceVars: {
    urlVar: string | null;
    keyVar: string | null;
  };
  blockedReason: string | null;
}

export interface SupabaseClientResolution {
  client: SupabaseClient | null;
  config: SupabaseBrowserConfig;
}

function isBrowserKeySafe(key: string): { safe: true; keyType: 'publishable' | 'anon_jwt' } | { safe: false; reason: string } {
  const trimmed = key.trim();
  if (!trimmed) {
    return { safe: false, reason: 'Supabase publishable key is empty.' };
  }
  if (trimmed.startsWith('sb_secret_')) {
    return {
      safe: false,
      reason: 'A private Supabase secret key (sb_secret_...) was blocked in the browser. Use the public publishable key (sb_publishable_...) or legacy public anon key.',
    };
  }
  if (trimmed.startsWith('sb_publishable_')) {
    return { safe: true, keyType: 'publishable' };
  }
  const parts = trimmed.split('.');
  if (parts.length === 3) {
    try {
      const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
      const payload = JSON.parse(atob(padded)) as { role?: unknown };
      const role = typeof payload.role === 'string' ? payload.role.toLowerCase() : '';
      if (role === 'service_role' || role === 'supabase_admin' || role === 'postgres') {
        return {
          safe: false,
          reason: `A privileged "${role}" key was blocked from browser use. Configure only the public publishable or anon key.`,
        };
      }
      if (role === 'anon') {
        return { safe: true, keyType: 'anon_jwt' };
      }
    } catch {
      return {
        safe: false,
        reason: 'Configured Supabase public key could not be verified. Check that the full publishable or anon key is set.',
      };
    }
  }
  return {
    safe: false,
    reason: 'Unrecognized Supabase public key format. Expected a publishable key (sb_publishable_...) or legacy public anon JWT key.',
  };
}

function isValidHttpsSupabaseUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '::1' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      h.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
    ) {
      return false;
    }
    return h.includes('.');
  } catch {
    return false;
  }
}

function readViteBuildConfig(): SupabaseBrowserConfig | null {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const rawUrl = (env.VITE_SUPABASE_URL ?? '').trim();
  const keyVar = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
    ? 'VITE_SUPABASE_PUBLISHABLE_KEY'
    : env.VITE_SUPABASE_ANON_KEY?.trim()
      ? 'VITE_SUPABASE_ANON_KEY'
      : null;
  const rawKey = keyVar ? (env[keyVar] ?? '').trim() : '';

  if (!rawUrl && !rawKey) return null;
  if (!rawUrl || !rawKey) {
    return {
      configured: false,
      url: null,
      publishableKey: null,
      keyType: null,
      sourceVars: { urlVar: rawUrl ? 'VITE_SUPABASE_URL' : null, keyVar },
      blockedReason: `Incomplete Vite Supabase configuration: missing ${!rawUrl ? 'VITE_SUPABASE_URL' : 'VITE_SUPABASE_PUBLISHABLE_KEY'}.`,
    };
  }
  if (!isValidHttpsSupabaseUrl(rawUrl)) {
    return {
      configured: false,
      url: null,
      publishableKey: null,
      keyType: null,
      sourceVars: { urlVar: 'VITE_SUPABASE_URL', keyVar },
      blockedReason: 'VITE_SUPABASE_URL must be a valid public https:// Supabase URL.',
    };
  }
  const check = isBrowserKeySafe(rawKey);
  if (check.safe === false) {
    return {
      configured: false,
      url: null,
      publishableKey: null,
      keyType: null,
      sourceVars: { urlVar: 'VITE_SUPABASE_URL', keyVar },
      blockedReason: check.reason,
    };
  }
  const parsed = new URL(rawUrl);
  return {
    configured: true,
    url: `${parsed.protocol}//${parsed.host}`,
    publishableKey: rawKey,
    keyType: check.keyType,
    sourceVars: { urlVar: 'VITE_SUPABASE_URL', keyVar },
    blockedReason: null,
  };
}

let cachedResolution: SupabaseClientResolution | null = null;
let inflightPromise: Promise<SupabaseClientResolution> | null = null;

function buildClientFromConfig(config: SupabaseBrowserConfig): SupabaseClientResolution {
  if (!config.configured || !config.url || !config.publishableKey) {
    return { client: null, config };
  }
  if (!isValidHttpsSupabaseUrl(config.url)) {
    return {
      client: null,
      config: {
        ...config,
        configured: false,
        url: null,
        publishableKey: null,
        blockedReason: 'SUPABASE_URL must be a valid public https:// URL.',
      },
    };
  }
  const keyCheck = isBrowserKeySafe(config.publishableKey);
  if (keyCheck.safe === false) {
    return {
      client: null,
      config: {
        ...config,
        configured: false,
        url: null,
        publishableKey: null,
        blockedReason: keyCheck.reason,
      },
    };
  }
  const client = createClient(config.url, config.publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return { client, config };
}

/**
 * Returns the cached reusable browser Supabase client, resolving configuration from
 * Vite VITE_* variables first and falling back to the server's public-only runtime
 * endpoint (/api/supabase/public-config) so AI Studio Secrets (SUPABASE_URL +
 * SUPABASE_PUBLISHABLE_KEY) work without exposing any service_role key.
 */
export async function getSupabaseClient(forceRefresh = false): Promise<SupabaseClientResolution> {
  if (!forceRefresh && cachedResolution) {
    return cachedResolution;
  }
  if (!forceRefresh && inflightPromise) {
    return inflightPromise;
  }

  inflightPromise = (async () => {
    const viteCfg = readViteBuildConfig();
    if (viteCfg) {
      cachedResolution = buildClientFromConfig(viteCfg);
      return cachedResolution;
    }

    let res: Response;
    try {
      res = await fetch('/api/supabase/public-config', {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
    } catch {
      res = new Response(null, { status: 503 });
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || !contentType.includes('application/json')) {
      cachedResolution = {
        client: null,
        config: {
          configured: false,
          url: null,
          publishableKey: null,
          keyType: null,
          sourceVars: { urlVar: null, keyVar: null },
          blockedReason:
            'No runtime backend detected and VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY were not provided at build time. Add those public values to your static host build variables (never use a service_role key).',
        },
      };
      return cachedResolution;
    }
    const serverCfg = (await res.json()) as SupabaseBrowserConfig;
    cachedResolution = buildClientFromConfig(serverCfg);
    return cachedResolution;
  })();

  try {
    return await inflightPromise;
  } finally {
    inflightPromise = null;
  }
}

export function getCachedSupabaseClient(): SupabaseClient | null {
  return cachedResolution?.client ?? null;
}

export function resetSupabaseClient(): void {
  cachedResolution = null;
  inflightPromise = null;
}
