#!/usr/bin/env node
/**
 * F5 Load & Contention Benchmark Harness (T18 / docs/10-TESTING.md):
 * Simulates concurrent authenticated attendants and high-volume inbound/outbound/API operations
 * against real SQLite WAL + Fastify API + PollingWorker, measuring P50/P95/P99 latency and error rate.
 *
 * Usage:
 *   node scripts/load-test-t18.mjs --attendants=100 --events=10000
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { IdentityService } from '../packages/identity/dist/index.js';
import {
  ChannelRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository
} from '../packages/persistence/dist/index.js';
import { LocalSimulatorService } from '../packages/simulator/dist/index.js';
import { buildApp } from '../apps/api/dist/app.js';

function parseArg(name, fallback) {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  if (!found) return fallback;
  const n = Number(found.slice(prefix.length));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
}

export async function runLoadBenchmark({ attendants = 100, events = 10000 } = {}) {
  const workDir = mkdtempSync(join(tmpdir(), 'maia-connect-t18-'));
  const dbPath = join(workDir, 't18.sqlite');
  const sqlite = new SqliteDatabase({ path: dbPath });

  try {
    runMigrations(sqlite);
    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const identity = new IdentityService(sqlite);
    const simulator = new LocalSimulatorService(sqlite);

    const tenant = tenants.create({ slug: 'load-t18', name: 'Load Test T18', automationEnabled: false });
    channels.create({
      tenantId: tenant.id,
      provider: 'simulator',
      externalAccount: 'sim-load',
      externalNumber: '551100001800'
    });

    const app = await buildApp({
      sqlite,
      whatsappMode: 'simulator',
      rateLimitMax: 100_000
    });

    try {
      // 1. Provision N attendants with active sessions
      const cookies = [];
      const pwd = 'LoadTestPassword123!';
      for (let i = 0; i < attendants; i++) {
        const email = `att-${i}@load.local`;
        const user = await identity.createUser({ email, displayName: `Attendant ${i}`, password: pwd });
        identity.addMembership({ tenantId: tenant.id, userId: user.id, role: 'attendant' });
        const login = await app.inject({
          method: 'POST',
          url: '/v1/auth/login',
          payload: { tenant_slug: 'load-t18', email, password: pwd }
        });
        if (login.statusCode !== 200) {
          throw new Error(`Failed to login attendant ${i}: ${login.statusCode}`);
        }
        cookies.push(String(login.headers['set-cookie']));
      }

      // 2. Seed initial conversations across attendants
      const seedConversations = Math.min(attendants, 200);
      const convIds = [];
      for (let i = 0; i < seedConversations; i++) {
        const res = simulator.injectInbound(tenant.id, {
          event_key: `seed-evt-${i}`,
          channel_external_number: '551100001800',
          contact_identity: { type: 'simulator_id', value: `cust-${i}`, display_name: `Customer ${i}` },
          body: `Pedido inicial #${i}`
        });
        if (!res.duplicated) {
          const claimed = sqlite.db
            .prepare(`SELECT * FROM inbox WHERE id = ?`)
            .get(res.inboxId);
          const processed = simulator.processInboxItem({
            id: String(claimed.id),
            tenantId: String(claimed.tenant_id),
            provider: String(claimed.provider),
            account: String(claimed.account),
            eventKey: String(claimed.event_key),
            payloadJson: String(claimed.payload_json),
            state: 'PROCESSING',
            attempts: 1,
            nextAttemptAt: String(claimed.next_attempt_at),
            leaseOwner: 't18-seed',
            leaseUntil: String(claimed.next_attempt_at),
            errorCode: null,
            createdAt: String(claimed.created_at)
          });
          convIds.push(processed.conversationId);
        }
      }

      // 3. Execute total events concurrently across N simulated attendants
      const latenciesMs = [];
      let serverErrors = 0;
      let completedOps = 0;
      const startedAt = performance.now();

      const perAttendant = Math.ceil(events / attendants);
      await Promise.all(
        cookies.map(async (cookie, idx) => {
          const cid = convIds[idx % convIds.length];
          for (let step = 0; step < perAttendant; step++) {
            const opIndex = idx * perAttendant + step;
            if (opIndex >= events) break;

            const t0 = performance.now();
            let res;
            const mod = step % 4;
            if (mod === 0) {
              res = await app.inject({
                method: 'GET',
                url: '/v1/conversations?limit=25',
                headers: { cookie }
              });
            } else if (mod === 1) {
              res = await app.inject({
                method: 'GET',
                url: `/v1/conversations/${cid}/messages?after=0`,
                headers: { cookie }
              });
            } else if (mod === 2) {
              res = await app.inject({
                method: 'POST',
                url: `/v1/conversations/${cid}/notes`,
                headers: { cookie },
                payload: { body: `Nota T18 op=${opIndex}` }
              });
            } else {
              res = await app.inject({
                method: 'POST',
                url: '/v1/simulator/inbound',
                headers: { cookie },
                payload: {
                  event_key: `t18-evt-${opIndex}`,
                  channel_external_number: '551100001800',
                  contact_identity: {
                    type: 'simulator_id',
                    value: `cust-${idx % seedConversations}`,
                    display_name: `Customer ${idx % seedConversations}`
                  },
                  body: `Mensagem carga #${opIndex}`
                }
              });
            }
            const elapsed = performance.now() - t0;
            latenciesMs.push(elapsed);
            completedOps += 1;
            if (res.statusCode >= 500) {
              serverErrors += 1;
            }
          }
        })
      );

      const totalMs = performance.now() - startedAt;
      latenciesMs.sort((a, b) => a - b);

      return {
        attendants,
        events: completedOps,
        totalMs: Number(totalMs.toFixed(1)),
        opsPerSec: Number(((completedOps / totalMs) * 1000).toFixed(1)),
        serverErrors,
        p50Ms: percentile(latenciesMs, 50),
        p95Ms: percentile(latenciesMs, 95),
        p99Ms: percentile(latenciesMs, 99),
        maxMs: percentile(latenciesMs, 100),
        sloPassed: serverErrors === 0 && percentile(latenciesMs, 95) < 200
      };
    } finally {
      await app.close();
    }
  } finally {
    sqlite.close();
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === `file://${resolve(process.argv[1])}`) {
  const attendants = parseArg('attendants', 100);
  const events = parseArg('events', 10000);
  const report = await runLoadBenchmark({ attendants, events });
  console.log(JSON.stringify(report, null, 2));
  if (!report.sloPassed) {
    process.exit(1);
  }
}
