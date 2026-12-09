import { randomBytes } from 'node:crypto';
import { IdentityService } from '../packages/identity/dist/index.js';
import {
  ChannelRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository
} from '../packages/persistence/dist/index.js';

const sqlitePath = process.env.SQLITE_PATH ?? './data/maia-connect.sqlite';
const sqlite = new SqliteDatabase({ path: sqlitePath });
runMigrations(sqlite);

const tenants = new TenantRepository(sqlite);
const channels = new ChannelRepository(sqlite);
const identity = new IdentityService(sqlite);

let tenant = tenants.getBySlug('piloto');
if (!tenant) {
  tenant = tenants.create({
    slug: 'piloto',
    name: 'Piloto Etiquetas',
    automationEnabled: true
  });
} else if (!tenant.automationEnabled) {
  sqlite.db.prepare('UPDATE tenants SET automation_enabled = 1 WHERE id = ?').run(tenant.id);
}

const existingChannel = channels.findByTenantAndNumber(tenant.id, 'simulator', '5511999990001');
if (!existingChannel) {
  channels.create({
    tenantId: tenant.id,
    provider: 'simulator',
    externalAccount: 'sim-piloto-01',
    externalNumber: '5511999990001'
  });
}

const password = process.env.DEV_SEED_PASSWORD ?? randomBytes(12).toString('base64url');
try {
  const user = await identity.createUser({
    email: 'atendente@piloto.local',
    displayName: 'Atendente Piloto',
    password
  });
  identity.addMembership({
    tenantId: tenant.id,
    userId: user.id,
    role: 'supervisor'
  });
  console.log(JSON.stringify({
    seeded: true,
    tenant_slug: 'piloto',
    email: 'atendente@piloto.local',
    password,
    channel_external_number: '5511999990001'
  }));
} catch {
  console.log(JSON.stringify({
    seeded: false,
    message: 'User atendente@piloto.local already exists in local SQLite'
  }));
}

sqlite.close();
