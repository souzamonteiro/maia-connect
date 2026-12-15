import { runMigrations, SqliteDatabase } from '@maia/persistence';
import { resolveMetaWhatsAppConfig } from '@maia/whatsapp';
import { buildApp, type AppWhatsAppMode } from './app.js';

const port = Number(process.env.PORT ?? 3210);
const host = process.env.HOST ?? '127.0.0.1';
const sqlitePath = process.env.SQLITE_PATH ?? './data/maia-connect.sqlite';
const rawMode = process.env.WHATSAPP_MODE;
const whatsappMode: AppWhatsAppMode =
  rawMode === 'whatsapp' || rawMode === 'whatsapp_simulator' || rawMode === 'twilio'
    ? rawMode
    : 'simulator';
const cookieSecure = process.env.COOKIE_SECURE === 'true';
const rawTrustProxy = process.env.TRUST_PROXY?.trim();
const trustProxy: boolean | string =
  rawTrustProxy === 'true'
    ? true
    : rawTrustProxy && rawTrustProxy !== 'false'
      ? rawTrustProxy
      : false;

const sqlite = new SqliteDatabase({ path: sqlitePath });
runMigrations(sqlite);

const metaWhatsApp =
  whatsappMode === 'whatsapp' || whatsappMode === 'whatsapp_simulator'
    ? resolveMetaWhatsAppConfig(process.env, {
        simulatorMode: whatsappMode === 'whatsapp_simulator',
        defaultLocalOrigin: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`
      })
    : undefined;

const app = await buildApp({
  sqlite,
  whatsappMode,
  ...(metaWhatsApp ? { metaWhatsApp } : {}),
  cookieSecure,
  trustProxy
});

await app.listen({ port, host });
