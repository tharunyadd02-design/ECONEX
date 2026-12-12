import net from 'node:net';
import type { SyncStatusResponse } from '../../shared/types.ts';
import type { ResourceIsolationForest } from '../ml/isolation_forest.ts';
import type { CampusDatabase } from './database.ts';

const SYNC_TABLES = [
  { name: 'campus_zones', idField: 'zone_id' },
  { name: 'sensor_configurations', idField: 'sensor_id' },
  { name: 'sensor_readings', idField: 'id' },
  { name: 'anomaly_events', idField: 'id' },
  { name: 'prediction_records', idField: 'id' },
  { name: 'sustainability_metrics', idField: 'id' },
  { name: 'model_metadata', idField: 'model_key' },
] as const;

const ALLOWED_REST_TABLES = new Map<string, string>(SYNC_TABLES.map((t) => [t.name, t.idField]));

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

function getValidatedSupabaseConfig(): { url: string; serviceRoleKey: string } | null {
  const enabled = (process.env.SUPABASE_SYNC_ENABLED ?? 'false').toLowerCase() === 'true';
  const rawUrl = (process.env.SUPABASE_URL ?? '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!enabled || !rawUrl || !key) return null;

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    if (isPrivateOrLoopbackHost(parsed.hostname)) return null;
    return { url: `${parsed.protocol}//${parsed.host}`, serviceRoleKey: key };
  } catch {
    return null;
  }
}

export class SupabaseSyncManager {
  private lastReachable = false;
  private lastCheckedAt = new Date().toISOString();
  private lastMessage =
    'Running purely offline against local SQLite (data/campus.db). Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and SUPABASE_SYNC_ENABLED=true on the server to enable optional cloud backup.';

  async checkAvailability(): Promise<{ configured: boolean; reachable: boolean; message: string }> {
    this.lastCheckedAt = new Date().toISOString();
    const cfg = getValidatedSupabaseConfig();
    if (!cfg) {
      this.lastReachable = false;
      this.lastMessage =
        'Supabase cloud sync is disabled or not configured on the server. All features operate locally using SQLite as source of truth.';
      return { configured: false, reachable: false, message: this.lastMessage };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(`${cfg.url}/rest/v1/`, {
        method: 'GET',
        headers: {
          apikey: cfg.serviceRoleKey,
          Authorization: `Bearer ${cfg.serviceRoleKey}`,
        },
        signal: controller.signal,
      });
      this.lastReachable = res.ok;
      this.lastMessage = res.ok
        ? 'Backend reached configured Supabase PostgreSQL endpoint. Approved queued records can be synchronized.'
        : `Supabase endpoint responded with HTTP ${res.status}. Continuing safely in local offline mode.`;
      return { configured: true, reachable: this.lastReachable, message: this.lastMessage };
    } catch {
      this.lastReachable = false;
      this.lastMessage = 'No network reachability to Supabase endpoint. Continuing safely in OFFLINE LOCAL MODE; records remain queued.';
      return { configured: true, reachable: false, message: this.lastMessage };
    } finally {
      clearTimeout(timer);
    }
  }

  queueApprovedRecords(db: CampusDatabase): number {
    let queued = 0;
    for (const table of SYNC_TABLES) {
      const rows = db.getRawRowsForTable(table.name, 200);
      const batch = rows
        .map((row) => ({
          id: String(row[table.idField] ?? ''),
          payload: row,
        }))
        .filter((item) => item.id.length > 0);
      queued += db.enqueueSyncRecords(table.name, batch);
    }
    return queued;
  }

  async syncQueuedBatch(db: CampusDatabase): Promise<{ synced: number; failed: number; message: string }> {
    const availability = await this.checkAvailability();
    const cfg = getValidatedSupabaseConfig();
    if (!availability.configured || !availability.reachable || !cfg) {
      return {
        synced: 0,
        failed: 0,
        message: availability.message,
      };
    }

    const batch = db.getPendingSyncBatch(100);
    if (batch.length === 0) {
      return { synced: 0, failed: 0, message: 'No pending records in sync_queue.' };
    }

    let synced = 0;
    let failed = 0;
    for (const item of batch) {
      const conflictCol = ALLOWED_REST_TABLES.get(item.tableName);
      if (!conflictCol) {
        db.markSyncItem(item.id, 'failed', 'Table not in sync allowlist');
        failed++;
        continue;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(`${cfg.url}/rest/v1/${encodeURIComponent(item.tableName)}?on_conflict=${encodeURIComponent(conflictCol)}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: cfg.serviceRoleKey,
            Authorization: `Bearer ${cfg.serviceRoleKey}`,
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: item.payloadJson,
          signal: controller.signal,
        });
        if (res.ok) {
          db.markSyncItem(item.id, 'synced', null);
          synced++;
        } else {
          db.markSyncItem(item.id, 'failed', `HTTP ${res.status}`);
          failed++;
        }
      } catch {
        db.markSyncItem(item.id, 'failed', 'Network unreachable — retained in offline queue');
        failed++;
      } finally {
        clearTimeout(timer);
      }
    }

    if (synced > 0) {
      db.setState('last_sync_at', new Date().toISOString());
    }
    const msg = `Synchronized ${synced} record(s); ${failed} retained for retry. SQLite remains primary source of truth.`;
    this.lastMessage = msg;
    return { synced, failed, message: msg };
  }

  getStatus(db: CampusDatabase, forest: ResourceIsolationForest): SyncStatusResponse {
    const cfg = getValidatedSupabaseConfig();
    const counts = db.getSyncQueueCounts();
    return {
      operatingMode: cfg && this.lastReachable ? 'ONLINE SYNC AVAILABLE' : 'OFFLINE LOCAL MODE',
      supabaseConfigured: Boolean(cfg),
      reachable: Boolean(cfg && this.lastReachable),
      lastCheckedAt: this.lastCheckedAt,
      lastSyncAt: db.getState('last_sync_at'),
      pendingCount: counts.pending,
      syncedCount: counts.synced,
      failedCount: counts.failed,
      message: this.lastMessage,
      databasePath: 'data/campus.db',
      tableCounts: db.getTableCounts(),
      modelArtifacts: forest.listArtifactFiles(),
      recentQueue: db.getRecentSyncQueue(40),
    };
  }
}
