import net from 'node:net';

export interface PublicSupabaseConfigResponse {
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

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) return true;
  if (net.isIPv4(lower)) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    return false;
  }
  if (net.isIPv6(lower)) {
    return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
  }
  return false;
}

export function validatePublicSupabaseUrl(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: 'SUPABASE_URL is empty.' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return { ok: false, reason: 'SUPABASE_URL must start with https://.' };
    }
    if (isPrivateOrLoopbackHost(parsed.hostname) || !parsed.hostname.includes('.')) {
      return { ok: false, reason: 'SUPABASE_URL must point to a public Supabase project hostname (e.g., https://<project-ref>.supabase.co).' };
    }
    return { ok: true, url: `${parsed.protocol}//${parsed.host}` };
  } catch {
    return { ok: false, reason: 'SUPABASE_URL is not a valid URL.' };
  }
}

export function classifyBrowserSupabaseKey(
  raw: string,
): { safe: true; keyType: 'publishable' | 'anon_jwt' } | { safe: false; reason: string } {
  const key = raw.trim();
  if (!key) {
    return { safe: false, reason: 'SUPABASE_PUBLISHABLE_KEY is empty.' };
  }

  // Block modern Supabase server-only secret keys (sb_secret_*)
  if (key.startsWith('sb_secret_')) {
    return {
      safe: false,
      reason: 'A private Supabase secret key (sb_secret_...) was blocked from browser use. Configure SUPABASE_PUBLISHABLE_KEY with your public publishable key (sb_publishable_...) or legacy public anon key instead.',
    };
  }

  // Modern publishable browser key
  if (key.startsWith('sb_publishable_')) {
    return { safe: true, keyType: 'publishable' };
  }

  // Legacy JWT key: decode payload strictly to verify it is NOT a privileged role
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
      const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as { role?: unknown };
      const role = typeof payload.role === 'string' ? payload.role.toLowerCase() : '';
      if (role === 'service_role' || role === 'supabase_admin' || role === 'postgres') {
        return {
          safe: false,
          reason: `A privileged "${role}" key was blocked from browser exposure. Use only the public publishable key or legacy public anon key.`,
        };
      }
      if (role === 'anon') {
        return { safe: true, keyType: 'anon_jwt' };
      }
    } catch {
      return {
        safe: false,
        reason: 'The configured Supabase key could not be validated. Double-check that you copied the full public publishable or anon key.',
      };
    }
  }

  return {
    safe: false,
    reason: 'Unrecognized Supabase public key format. Expected a publishable key (sb_publishable_...) or legacy anon public JWT key.',
  };
}

/**
 * Resolves ONLY browser-safe Supabase settings from process.env.
 * Deliberately never reads SUPABASE_SERVICE_ROLE_KEY or any secret key variable.
 */
export function resolvePublicSupabaseConfig(
  env: Record<string, string | undefined> = process.env,
): PublicSupabaseConfigResponse {
  const urlCandidates = ['SUPABASE_URL', 'VITE_SUPABASE_URL'] as const;
  const keyCandidates = [
    'SUPABASE_PUBLISHABLE_KEY',
    'VITE_SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_ANON_KEY',
    'VITE_SUPABASE_ANON_KEY',
  ] as const;

  let urlVar: string | null = null;
  let rawUrl = '';
  for (const name of urlCandidates) {
    const val = (env[name] ?? '').trim();
    if (val) {
      urlVar = name;
      rawUrl = val;
      break;
    }
  }

  let keyVar: string | null = null;
  let rawKey = '';
  for (const name of keyCandidates) {
    const val = (env[name] ?? '').trim();
    if (val) {
      keyVar = name;
      rawKey = val;
      break;
    }
  }

  if (!rawUrl && !rawKey) {
    return {
      configured: false,
      url: null,
      publishableKey: null,
      keyType: null,
      sourceVars: { urlVar: null, keyVar: null },
      blockedReason: null,
    };
  }

  if (!rawUrl || !rawKey) {
    const missing = !rawUrl ? 'SUPABASE_URL' : 'SUPABASE_PUBLISHABLE_KEY (or legacy anon key)';
    return {
      configured: false,
      url: null,
      publishableKey: null,
      keyType: null,
      sourceVars: { urlVar, keyVar },
      blockedReason: `Incomplete Supabase configuration: missing ${missing}.`,
    };
  }

  const urlCheck = validatePublicSupabaseUrl(rawUrl);
  if (urlCheck.ok === false) {
    return {
      configured: false,
      url: null,
      publishableKey: null,
      keyType: null,
      sourceVars: { urlVar, keyVar },
      blockedReason: urlCheck.reason,
    };
  }

  const keyCheck = classifyBrowserSupabaseKey(rawKey);
  if (keyCheck.safe === false) {
    return {
      configured: false,
      url: null,
      publishableKey: null,
      keyType: null,
      sourceVars: { urlVar, keyVar },
      blockedReason: keyCheck.reason,
    };
  }

  return {
    configured: true,
    url: urlCheck.url,
    publishableKey: rawKey,
    keyType: keyCheck.keyType,
    sourceVars: { urlVar, keyVar },
    blockedReason: null,
  };
}
