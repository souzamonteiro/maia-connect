import { ChannelRepository, runMigrations, SqliteDatabase, TenantRepository } from '@maia/persistence';

const [tenantSlug] = process.argv.slice(2);
const account = process.env.TWILIO_ACCOUNT_SID;
const sender = process.env.TWILIO_SANDBOX_NUMBER;
if (!tenantSlug || !account || !/^AC[a-fA-F0-9]{32}$/.test(account) || !sender || !/^\+[1-9]\d{1,14}$/.test(sender)) {
  throw new Error('Expected tenant slug, TWILIO_ACCOUNT_SID and TWILIO_SANDBOX_NUMBER');
}
const sqlite = new SqliteDatabase({ path: process.env.SQLITE_PATH ?? './data/maia-connect.sqlite' });
try {
  runMigrations(sqlite);
  const tenant = new TenantRepository(sqlite).getBySlug(tenantSlug);
  if (tenant?.status !== 'active') throw new Error('The Sandbox requires an existing active tenant');
  sqlite.withImmediateTransaction((db) => {
    const channels = new ChannelRepository(sqlite);
    const existing = channels.findActiveWhatsAppRoute(account, sender, db, 'twilio');
    if (existing && existing.tenantId !== tenant.id) throw new Error('The Sandbox is registered to another tenant');
    if (!existing) channels.create({
      tenantId: tenant.id, provider: 'whatsapp', transport: 'twilio', externalAccount: account, externalNumber: sender
    });
  });
  console.log('Twilio Sandbox route registered.');
} finally {
  sqlite.close();
}
