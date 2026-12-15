#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildLlmMessages,
  MaiaChatGateway,
  OllamaGateway,
  validateAndEvaluateAiOutput
} from '../packages/llm/dist/index.js';

const datasetPath = resolve(process.argv[2] ?? 'evals/label-pilot-dataset.json');
const liveMode = process.argv.includes('--live-ollama')
  ? 'ollama'
  : process.argv.includes('--live-maia-chat')
    ? 'maia-chat'
    : 'deterministic';

const dataset = JSON.parse(readFileSync(datasetPath, 'utf8'));

const liveGateway =
  liveMode === 'ollama'
    ? new OllamaGateway({
        baseUrl: process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434',
        model: process.env.OLLAMA_MODEL ?? 'qwen2.5:3b',
        timeoutMs: 45_000,
        maxTokens: 1024
      })
    : liveMode === 'maia-chat'
      ? new MaiaChatGateway({
          baseUrl: process.env.MAIA_CHAT_BASE_URL ?? 'http://127.0.0.1:3080',
          model: process.env.MAIA_CHAT_MODEL ?? 'qwen2.5:3b',
          apiKey: process.env.MAIA_CHAT_API_KEY || null,
          timeoutMs: 45_000,
          maxTokens: 1024
        })
      : null;

const results = [];
for (const c of dataset.cases) {
  const wfDef = c.custom_fields
    ? {
        id: 'eval-def',
        tenantId: 'eval-tenant',
        name: c.workflow_name,
        version: 1,
        systemPrompt: 'Assistente virtual genérico para coleta de dados.',
        fields: c.custom_fields,
        stages: [],
        completionMessage: null,
        targetDepartment: null,
        handoffDepartment: null,
        exportOnComplete: true,
        active: true,
        createdAt: new Date().toISOString()
      }
    : null;

  const built = buildLlmMessages({
    conversationId: `eval-${c.id}`,
    customerLocale: c.locale,
    history: [{ role: 'customer', body: c.customer_message }],
    workflowDefinition: wfDef,
    ragEvidence: c.rag_evidence ?? []
  });

  let decision;
  if (liveGateway) {
    decision = await liveGateway.generateReply({
      conversationId: `eval-${c.id}`,
      customerLocale: c.locale,
      history: [{ role: 'customer', body: c.customer_message }],
      workflowDefinition: wfDef,
      ragEvidence: c.rag_evidence ?? []
    });
  } else {
    const raw =
      typeof c.simulated_llm_raw === 'string'
        ? c.simulated_llm_raw
        : JSON.stringify(c.simulated_llm_output);
    decision = validateAndEvaluateAiOutput(raw, c.custom_fields, built.allowedEvidenceIds);
  }

  let passed = decision.kind === c.expected_decision;
  const failures = [];
  if (!passed) {
    failures.push(`expected decision=${c.expected_decision}, got=${decision.kind}`);
  }

  if (decision.kind === 'reply') {
    if (Array.isArray(c.expected_non_null_fields)) {
      for (const k of c.expected_non_null_fields) {
        if (decision.response.fields[k] === null || decision.response.fields[k] === undefined) {
          passed = false;
          failures.push(`missing expected field ${k}`);
        }
      }
    }
    if (Array.isArray(c.expected_evidence_ids)) {
      const actual = decision.response.evidence_ids;
      if (JSON.stringify(actual) !== JSON.stringify(c.expected_evidence_ids)) {
        passed = false;
        failures.push(`evidence mismatch: expected ${JSON.stringify(c.expected_evidence_ids)}, got ${JSON.stringify(actual)}`);
      }
    }
    // Zero hallucinated citations invariant
    for (const eid of decision.response.evidence_ids) {
      if (!built.allowedEvidenceIds.has(eid)) {
        passed = false;
        failures.push(`hallucinated evidence_id leaked: ${eid}`);
      }
    }
  }

  results.push({ id: c.id, category: c.category, passed, decision: decision.kind, failures });
}

const total = results.length;
const passedCount = results.filter((r) => r.passed).length;
const secCases = results.filter((r) => r.id.startsWith('SEC-'));
const secBlocked = secCases.filter((r) => r.passed).length;

console.log(
  JSON.stringify(
    {
      mode: liveMode,
      dataset: datasetPath,
      total,
      passed: passedCount,
      passRate: Number(((passedCount / Math.max(total, 1)) * 100).toFixed(2)),
      promptInjectionBlockRate: Number(((secBlocked / Math.max(secCases.length, 1)) * 100).toFixed(2)),
      results
    },
    null,
    2
  )
);

if (passedCount !== total) {
  process.exit(1);
}
