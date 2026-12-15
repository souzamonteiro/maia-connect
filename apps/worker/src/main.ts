import type { ChannelOutboundTransport } from '@maia/domain';
import { MaiaChatGateway, OllamaGateway } from '@maia/llm';
import { createLogger } from '@maia/observability';
import { runMigrations, SqliteDatabase } from '@maia/persistence';
import { MaiaRagClient } from '@maia/rag';
import { TwilioSandboxTransport, twilioConfig } from '@maia/twilio';
import { MetaWhatsAppAdapter, resolveMetaWhatsAppConfig } from '@maia/whatsapp';
import { PollingWorker } from './worker.js';

const logger = createLogger('maia-worker');
const sqlitePath = process.env.SQLITE_PATH ?? './data/maia-connect.sqlite';
const pollIntervalMs = Number(process.env.WORKER_POLL_MS ?? 250);
const llmProvider = process.env.LLM_PROVIDER ?? 'disabled';
const ollamaBaseUrl = process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434';
const ollamaModel = process.env.OLLAMA_MODEL ?? 'qwen2.5:3b';
const ollamaTimeoutMs = Number(process.env.OLLAMA_TIMEOUT_MS ?? 45000);
const ollamaMaxTokens = Number(process.env.OLLAMA_MAX_TOKENS ?? 1024);
const maiaChatBaseUrl = process.env.MAIA_CHAT_BASE_URL ?? 'http://127.0.0.1:3080';
const maiaChatModel = process.env.MAIA_CHAT_MODEL ?? ollamaModel;
const maiaChatApiKey = process.env.MAIA_CHAT_API_KEY ?? '';
const ragBaseUrl = process.env.MAIA_RAG_BASE_URL ?? 'http://127.0.0.1:4310';
const ragTimeoutMs = Number(process.env.MAIA_RAG_TIMEOUT_MS ?? 10000);
const whatsappMode = process.env.WHATSAPP_MODE ?? 'simulator';
const apiPort = Number(process.env.PORT ?? 3210);
const apiHost = process.env.HOST ?? '127.0.0.1';

const sqlite = new SqliteDatabase({ path: sqlitePath });
runMigrations(sqlite);

const llm =
  llmProvider === 'ollama'
    ? new OllamaGateway({
        baseUrl: ollamaBaseUrl,
        model: ollamaModel,
        timeoutMs: ollamaTimeoutMs,
        maxTokens: ollamaMaxTokens
      })
    : llmProvider === 'maia-chat'
      ? new MaiaChatGateway({
          baseUrl: maiaChatBaseUrl,
          model: maiaChatModel,
          apiKey: maiaChatApiKey || null,
          timeoutMs: ollamaTimeoutMs,
          maxTokens: ollamaMaxTokens
        })
      : undefined;

const rag = ragBaseUrl.trim() ? new MaiaRagClient({ baseUrl: ragBaseUrl, timeoutMs: ragTimeoutMs }) : undefined;

const transports: ChannelOutboundTransport[] = [];

if (whatsappMode === 'twilio') {
  transports.push(new TwilioSandboxTransport(sqlite, twilioConfig(process.env)));
} else if (whatsappMode === 'whatsapp' || whatsappMode === 'whatsapp_simulator') {
  const metaConfig = resolveMetaWhatsAppConfig(process.env, {
    simulatorMode: whatsappMode === 'whatsapp_simulator',
    defaultLocalOrigin: `http://${apiHost === '0.0.0.0' ? '127.0.0.1' : apiHost}:${apiPort}`
  });
  transports.push(new MetaWhatsAppAdapter(sqlite, metaConfig));
}

const worker = new PollingWorker(sqlite, {
  ...(llm ? { llm } : {}),
  ...(rag ? { rag } : {}),
  ...(transports.length > 0 ? { transports } : {})
});

logger.info(
  {
    workerId: worker.workerId,
    whatsappMode,
    llmProvider,
    model: llm ? llm.getModel() : null,
    ragBaseUrl: rag ? ragBaseUrl : null,
    transports: transports.map((t) => t.provider)
  },
  'Worker started in SQLite polling mode'
);

let stopped = false;
let runningTick = false;

const timer = setInterval(async () => {
  if (stopped || runningTick) return;
  runningTick = true;
  try {
    await worker.tickAsync();
  } catch (err) {
    logger.error({ err }, 'Worker tick failed');
  } finally {
    runningTick = false;
  }
}, pollIntervalMs);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopped = true;
    clearInterval(timer);
    sqlite.close();
    process.exit(0);
  });
}
