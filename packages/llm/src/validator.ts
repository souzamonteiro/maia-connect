import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { AiStructuredResponse, LlmDecision } from './types.js';

const SCHEMA_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'contracts',
  'ai-response.schema.json'
);

export const aiResponseSchema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as Record<string, unknown>;

const ajv = new Ajv2020({ allErrors: true, removeAdditional: false });
const validateFn = ajv.compile<AiStructuredResponse>(aiResponseSchema);

/**
 * Validates raw LLM JSON against contracts/ai-response.schema.json and deterministic rules.
 * Any schema failure, empty answer, tool proposal, or explicit handoff_reason routes to human queue.
 */
export function validateAndEvaluateAiOutput(rawText: string): LlmDecision {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { kind: 'handoff', reason: 'INVALID_LLM_JSON' };
  }

  if (!validateFn(parsed)) {
    return { kind: 'handoff', reason: 'SCHEMA_VALIDATION_FAILED' };
  }

  if (parsed.handoff_reason && parsed.handoff_reason.trim().length > 0) {
    return {
      kind: 'handoff',
      reason: parsed.handoff_reason.trim(),
      response: parsed
    };
  }

  if (parsed.proposed_tool) {
    return {
      kind: 'handoff',
      reason: `TOOL_APPROVAL_REQUIRED:${parsed.proposed_tool.name}`,
      response: parsed
    };
  }

  if (parsed.answer.trim().length === 0) {
    return { kind: 'handoff', reason: 'EMPTY_LLM_ANSWER' };
  }

  return { kind: 'reply', response: parsed };
}
