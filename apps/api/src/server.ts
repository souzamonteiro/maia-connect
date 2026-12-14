import { runMigrations, SqliteDatabase } from '@maia/persistence';
import { buildApp } from './app.js';

const port = Number(process.env.PORT ?? 3080);
const host = process.env.HOST ?? '127.0.0.1';
const sqlitePath = process.env.SQLITE_PATH ?? './data/maia-connect.sqlite';
const mode = process.env.WHATSAPP_MODE;
const whatsappMode = mode === 'whatsapp' || mode === 'twilio' ? mode : 'simulator';
const cookieSecure = process.env.COOKIE_SECURE === 'true';

const sqlite = new SqliteDatabase({ path: sqlitePath });
runMigrations(sqlite);

const app = await buildApp({
  sqlite,
  whatsappMode,
  ...(whatsappMode === 'whatsapp' ? {
    whatsappWebhook: {
      appSecret: process.env.WHATSAPP_APP_SECRET ?? '',
      verifyToken: process.env.WHATSAPP_VERIFY_TOKEN ?? ''
    }
  } : {}),
  cookieSecure
});

await app.listen({ port, host });
