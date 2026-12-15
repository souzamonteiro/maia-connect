import { MaiaChatGateway, OllamaGateway } from '@maia/llm';
import { runMigrations, SqliteDatabase } from '@maia/persistence';
import { MaiaRagClient } from '@maia/rag';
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

const ragBaseUrl = (process.env.MAIA_RAG_BASE_URL ?? 'http://127.0.0.1:4310').trim();
const ragTimeoutMs = Number(process.env.MAIA_RAG_TIMEOUT_MS ?? 10000);
const llmProvider = process.env.LLM_PROVIDER ?? 'disabled';

const sqlite = new SqliteDatabase({ path: sqlitePath });
runMigrations(sqlite);

const metaWhatsApp =
  whatsappMode === 'whatsapp' || whatsappMode === 'whatsapp_simulator'
    ? resolveMetaWhatsAppConfig(process.env, {
        simulatorMode: whatsappMode === 'whatsapp_simulator',
        defaultLocalOrigin: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`
      })
    : undefined;

const ragClient = ragBaseUrl ? new MaiaRagClient({ baseUrl: ragBaseUrl, timeoutMs: ragTimeoutMs }) : undefined;
const copilotLlm =
  llmProvider === 'ollama'
    ? new OllamaGateway({
        baseUrl: process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434',
        model: process.env.OLLAMA_MODEL ?? 'qwen2.5:3b',
        timeoutMs: Number(process.env.OLLAMA_TIMEOUT_MS ?? 45000),
        maxTokens: Number(process.env.OLLAMA_MAX_TOKENS ?? 1024)
      })
    : llmProvider === 'maia-chat'
      ? new MaiaChatGateway({
          baseUrl: process.env.MAIA_CHAT_BASE_URL ?? 'http://127.0.0.1:3080',
          model: process.env.MAIA_CHAT_MODEL ?? process.env.OLLAMA_MODEL ?? 'qwen2.5:3b',
          apiKey: process.env.MAIA_CHAT_API_KEY || null,
          timeoutMs: Number(process.env.OLLAMA_TIMEOUT_MS ?? 45000),
          maxTokens: Number(process.env.OLLAMA_MAX_TOKENS ?? 1024)
        })
      : undefined;

const app = await buildApp({
  sqlite,
  whatsappMode,
  ...(metaWhatsApp ? { metaWhatsApp } : {}),
  ...(ragClient ? { ragClient } : {}),
  ...(copilotLlm ? { copilotLlm } : {}),
  cookieSecure,
  trustProxy
});

await app.listen({ port, host });
