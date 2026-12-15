import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkflowFieldDefinition } from '@maia/domain';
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
const defaultValidateFn = ajv.compile<AiStructuredResponse>(aiResponseSchema);

export function buildWorkflowResponseSchema(
  fields: WorkflowFieldDefinition[],
  options: { forOllamaGrammar?: boolean } = {}
): Record<string, unknown> {
  const gbnf = Boolean(options.forOllamaGrammar);
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const field of fields) {
    required.push(field.key);
    properties[field.key] =
      field.type === 'integer'
        ? gbnf
          ? { type: ['integer', 'null'] }
          : { type: ['integer', 'null'], minimum: 1 }
        : { type: ['string', 'null'] };
  }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['intent', 'answer', 'evidence_ids', 'fields', 'handoff_reason'],
    properties: {
      intent: gbnf ? { type: 'string' } : { type: 'string', maxLength: 100 },
      answer: gbnf ? { type: 'string' } : { type: 'string', maxLength: 4000 },
      evidence_ids: gbnf
        ? { type: 'array', items: { type: 'string' } }
        : { type: 'array', items: { type: 'string' }, maxItems: 20 },
      fields: {
        type: 'object',
        additionalProperties: false,
        required,
        properties
      },
      handoff_reason: { type: ['string', 'null'] }
    }
  };
}

/**
 * Validates raw LLM JSON against contracts/ai-response.schema.json (or a tenant workflow schema)
 * and deterministic rules. Any schema failure, empty answer, tool proposal, or handoff_reason routes to QUEUED.
 */
export function validateAndEvaluateAiOutput(
  rawText: string,
  customFields?: WorkflowFieldDefinition[],
  allowedEvidenceIds?: ReadonlySet<string>
): LlmDecision {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { kind: 'handoff', reason: 'INVALID_LLM_JSON' };
  }

  const validator = customFields
    ? ajv.compile<AiStructuredResponse>(buildWorkflowResponseSchema(customFields))
    : defaultValidateFn;

  if (!validator(parsed)) {
    return { kind: 'handoff', reason: 'SCHEMA_VALIDATION_FAILED' };
  }

  // Deterministic citation grounding: drop any hallucinated evidence_ids not returned by authorized RAG.
  if (allowedEvidenceIds) {
    parsed.evidence_ids = parsed.evidence_ids.filter((id) => allowedEvidenceIds.has(id));
  } else {
    parsed.evidence_ids = [];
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
