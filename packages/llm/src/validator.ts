import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Locale, WorkflowFieldDefinition } from '@maia/domain';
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

const PLACEHOLDER_FIELD_VALUES = new Set([
  '',
  '-',
  '--',
  '...',
  'null',
  'none',
  'n/a',
  'na',
  'nd',
  'n/d',
  'tbd',
  'unknown',
  'unspecified',
  'not provided',
  'not specified',
  'not informed',
  'not requested',
  'not applicable',
  'missing',
  'pending',
  'desconhecido',
  'indefinido',
  'pendente',
  'a definir',
  'sem informacao',
  'sem informação',
  'nao informado',
  'não informado',
  'nao informada',
  'não informada',
  'nao especificado',
  'não especificado',
  'nao especificada',
  'não especificada',
  'nao solicitado',
  'não solicitado',
  'nao solicitada',
  'não solicitada',
  'nao mencionado',
  'não mencionado',
  'nao se aplica',
  'não se aplica',
  'nenhum',
  'nenhuma'
]);

/** Converts common LLM placeholder strings ("não solicitado", "N/A", etc.) deterministically to null. */
export function sanitizeExtractedFieldValue(
  val: string | number | null | undefined
): string | number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') return val;
  const trimmed = val.trim();
  if (!trimmed) return null;
  const normalized = trimmed.toLowerCase().replace(/[.!?]+$/, '').trim();
  if (PLACEHOLDER_FIELD_VALUES.has(normalized)) {
    return null;
  }
  return trimmed;
}

const DEFAULT_FIELD_LABELS: Readonly<Record<string, Record<Locale, string>>> = {
  quantity: { 'pt-BR': 'Quantidade', en: 'Quantity' },
  dimensions: { 'pt-BR': 'Dimensões', en: 'Dimensions' },
  application: { 'pt-BR': 'Aplicação/Superfície', en: 'Application/Surface' },
  temperature: { 'pt-BR': 'Temperatura', en: 'Temperature' },
  finish: { 'pt-BR': 'Acabamento/Material', en: 'Finish/Material' },
  artwork: { 'pt-BR': 'Arte pronta', en: 'Ready artwork' },
  desired_deadline: { 'pt-BR': 'Prazo desejado', en: 'Desired deadline' }
};

/**
 * Cleans accidental schema-key leaks from small models inside `answer`
 * (e.g. `handoff_reason: ...` or raw `- quantity: 15000\n- artwork: não solicitado` dumps).
 */
export function sanitizeCustomerAnswer(
  rawAnswer: string,
  extractedFields: Record<string, string | number | null>,
  customFields?: WorkflowFieldDefinition[],
  options: {
    collectedFields?: Record<string, string | number | null> | null;
    locale?: Locale;
  } = {}
): string {
  const locale: Locale = options.locale === 'en' ? 'en' : 'pt-BR';
  let cleaned = rawAnswer.trim();

  // Strip leaked JSON property prefixes like "handoff_reason:" or "answer:"
  cleaned = cleaned.replace(/^(?:handoff_reason|answer|reply|response)\s*:\s*/i, '').trim();

  // Detect raw technical key dumps (e.g. "- quantity: 15000\n- dimensions: 60x40mm")
  const knownKeys = new Set<string>([
    'quantity',
    'dimensions',
    'application',
    'temperature',
    'finish',
    'artwork',
    'desired_deadline',
    'handoff_reason',
    'evidence_ids',
    'error',
    ...(customFields?.map((f) => f.key) ?? []),
    ...Object.keys(extractedFields)
  ]);

  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let technicalKeyLines = 0;
  for (const line of lines) {
    const m = /^(?:[-*•]\s*)?([a-z][a-z0-9_]{1,40})\s*:/i.exec(line);
    if (m?.[1] && knownKeys.has(m[1].toLowerCase())) {
      technicalKeyLines += 1;
    }
  }

  if (technicalKeyLines >= 2) {
    // Synthesize a clean, polite customer-facing message using localized human labels
    const merged: Record<string, string | number | null> = {
      ...(options.collectedFields ?? {})
    };
    for (const [k, v] of Object.entries(extractedFields)) {
      if (v !== null && v !== undefined) {
        merged[k] = v;
      }
    }

    const fieldDefs: Array<{ key: string; label: string; required: boolean }> =
      customFields && customFields.length > 0
        ? customFields.map((f) => ({ key: f.key, label: f.label, required: f.required }))
        : Object.keys(DEFAULT_FIELD_LABELS).map((key) => ({
            key,
            label: DEFAULT_FIELD_LABELS[key]![locale],
            required: key !== 'temperature' && key !== 'desired_deadline'
          }));

    const missingLabels = fieldDefs
      .filter((f) => f.required && (merged[f.key] === null || merged[f.key] === undefined))
      .map((f) => f.label);

    const notedPairs = fieldDefs
      .filter((f) => merged[f.key] !== null && merged[f.key] !== undefined)
      .map((f) => `${f.label}: ${merged[f.key]}`);

    if (locale === 'en') {
      const prefix =
        notedPairs.length > 0
          ? `Got it! I have noted the following details: ${notedPairs.join('; ')}.`
          : 'Thanks for the update!';
      if (missingLabels.length > 0) {
        return `${prefix} To complete your request, could you please inform: ${missingLabels.join(', ')}?`;
      }
      return `${prefix} Let me know if you need anything else or would like to speak with our team.`;
    }

    const prefix =
      notedPairs.length > 0
        ? `Perfeito, já anotei os seguintes dados: ${notedPairs.join('; ')}.`
        : 'Obrigado pelas informações!';
    if (missingLabels.length > 0) {
      return `${prefix} Para concluir o seu atendimento, poderia informar também: ${missingLabels.join(', ')}?`;
    }
    return `${prefix} Posso encaminhar seu atendimento ou ajudar com mais alguma dúvida?`;
  }

  return cleaned;
}

/**
 * Validates raw LLM JSON against contracts/ai-response.schema.json (or a tenant workflow schema)
 * and deterministic rules. Any schema failure, empty answer, tool proposal, or handoff_reason routes to QUEUED.
 */
export function validateAndEvaluateAiOutput(
  rawText: string,
  customFields?: WorkflowFieldDefinition[],
  allowedEvidenceIds?: ReadonlySet<string>,
  options: {
    collectedFields?: Record<string, string | number | null> | null;
    locale?: Locale;
  } = {}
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

  // Deterministic field placeholder sanitization (prevents small models from completing workflows early with "não informado")
  const sanitizedFields: Record<string, string | number | null> = {};
  for (const [key, value] of Object.entries(parsed.fields)) {
    sanitizedFields[key] = sanitizeExtractedFieldValue(value);
  }
  parsed.fields = sanitizedFields;

  // Deterministic customer-facing answer cleanup (strips leaked JSON keys/prefixes from small models)
  parsed.answer = sanitizeCustomerAnswer(parsed.answer, parsed.fields, customFields, options);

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
