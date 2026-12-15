import type { SqliteDatabase } from '@maia/persistence';

export interface RealtimeSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RealtimeEvent {
  type:
    | 'connected'
    | 'sync'
    | 'conversation.updated'
    | 'message.created'
    | 'note.created'
    | 'workflow.updated';
  tenantId: string;
  cursor: number;
  conversationId?: string;
  epoch?: number;
  seq?: number;
  serverTime: string;
}

interface TenantSubscriber {
  socket: RealtimeSocket;
  userId: string;
  sessionId: string;
}

/**
 * Tenant-isolated WebSocket hub.
 * Broadcasts only lightweight cursor/resource notifications (never raw message bodies)
 * so clients reconcile state via authenticated REST endpoints (T16).
 */
export class RealtimeHub {
  private readonly subscribersByTenant = new Map<string, Set<TenantSubscriber>>();
  private readonly lastFingerprintByTenant = new Map<string, string>();
  private cursor = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly sqlite: SqliteDatabase, private readonly pollMs = 750) {}

  start(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      this.pollConnectedTenants();
    }, this.pollMs);
    this.pollTimer.unref();
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const set of this.subscribersByTenant.values()) {
      for (const sub of set) {
        try {
          sub.socket.close(1001, 'Server shutting down');
        } catch {
          // ignore close errors
        }
      }
      set.clear();
    }
    this.subscribersByTenant.clear();
  }

  subscribe(tenantId: string, subscriber: TenantSubscriber): () => void {
    let set = this.subscribersByTenant.get(tenantId);
    if (!set) {
      set = new Set();
      this.subscribersByTenant.set(tenantId, set);
      this.lastFingerprintByTenant.set(tenantId, this.computeTenantFingerprint(tenantId));
    }
    set.add(subscriber);

    const welcome: RealtimeEvent = {
      type: 'connected',
      tenantId,
      cursor: this.cursor,
      serverTime: new Date().toISOString()
    };
    this.safeSend(subscriber.socket, welcome);

    return () => {
      const current = this.subscribersByTenant.get(tenantId);
      if (!current) return;
      current.delete(subscriber);
      if (current.size === 0) {
        this.subscribersByTenant.delete(tenantId);
        this.lastFingerprintByTenant.delete(tenantId);
      }
    };
  }

  publish(
    tenantId: string,
    payload: Omit<RealtimeEvent, 'tenantId' | 'cursor' | 'serverTime'>
  ): void {
    this.cursor += 1;
    const set = this.subscribersByTenant.get(tenantId);
    if (!set || set.size === 0) return;

    const event: RealtimeEvent = {
      ...payload,
      tenantId,
      cursor: this.cursor,
      serverTime: new Date().toISOString()
    };
    this.lastFingerprintByTenant.set(tenantId, this.computeTenantFingerprint(tenantId));
    for (const sub of set) {
      this.safeSend(sub.socket, event);
    }
  }

  private computeTenantFingerprint(tenantId: string): string {
    try {
      const row = this.sqlite.db
        .prepare(
          `SELECT
             (SELECT COALESCE(MAX(updated_at), '') || ':' || COUNT(*) || ':' || COALESCE(SUM(seq + epoch), 0)
              FROM conversations WHERE tenant_id = ?) AS conv_fp,
             (SELECT COALESCE(MAX(updated_at), '') || ':' || COUNT(*)
              FROM outbox WHERE tenant_id = ?) AS out_fp,
             (SELECT COUNT(*) FROM internal_notes WHERE tenant_id = ?) AS note_fp`
        )
        .get(tenantId, tenantId, tenantId) as
        | { conv_fp: string; out_fp: string; note_fp: number }
        | undefined;
      return `${row?.conv_fp ?? ''}|${row?.out_fp ?? ''}|${row?.note_fp ?? 0}`;
    } catch {
      return '';
    }
  }

  private pollConnectedTenants(): void {
    for (const [tenantId, subs] of this.subscribersByTenant.entries()) {
      if (subs.size === 0) continue;
      const fp = this.computeTenantFingerprint(tenantId);
      const prev = this.lastFingerprintByTenant.get(tenantId);
      if (prev !== undefined && fp !== prev) {
        this.lastFingerprintByTenant.set(tenantId, fp);
        this.cursor += 1;
        const event: RealtimeEvent = {
          type: 'sync',
          tenantId,
          cursor: this.cursor,
          serverTime: new Date().toISOString()
        };
        for (const sub of subs) {
          this.safeSend(sub.socket, event);
        }
      }
    }
  }

  private safeSend(socket: RealtimeSocket, event: RealtimeEvent): void {
    if (socket.readyState === 1) {
      try {
        socket.send(JSON.stringify(event));
      } catch {
        // ignore broken socket
      }
    }
  }
}
