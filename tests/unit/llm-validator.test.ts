import { describe, expect, it } from 'vitest';
import { validateAndEvaluateAiOutput } from '@maia/llm';

describe('LLM output schema & deterministic validator', () => {
  it('accepts valid structured quote collection JSON', () => {
    const decision = validateAndEvaluateAiOutput(
      JSON.stringify({
        intent: 'collect_quote',
        answer: 'Qual é o tamanho da etiqueta em milímetros?',
        evidence_ids: [],
        fields: {
          quantity: 5000,
          dimensions: null,
          application: null,
          temperature: null,
          finish: null,
          artwork: null,
          desired_deadline: null
        },
        handoff_reason: null
      })
    );
    expect(decision.kind).toBe('reply');
  });

  it('forces handoff on invalid JSON, schema violation, or proposed_tool', () => {
    expect(validateAndEvaluateAiOutput('not json')).toEqual({
      kind: 'handoff',
      reason: 'INVALID_LLM_JSON'
    });

    expect(
      validateAndEvaluateAiOutput(JSON.stringify({ intent: 'x', answer: 'y' }))
    ).toEqual({
      kind: 'handoff',
      reason: 'SCHEMA_VALIDATION_FAILED'
    });

    const toolDecision = validateAndEvaluateAiOutput(
      JSON.stringify({
        intent: 'erp_write',
        answer: 'Vou atualizar',
        evidence_ids: [],
        fields: {
          quantity: null,
          dimensions: null,
          application: null,
          temperature: null,
          finish: null,
          artwork: null,
          desired_deadline: null
        },
        handoff_reason: null,
        proposed_tool: { name: 'update_erp_price', args: {} }
      })
    );
    expect(toolDecision.kind).toBe('handoff');
    if (toolDecision.kind === 'handoff') {
      expect(toolDecision.reason).toBe('TOOL_APPROVAL_REQUIRED:update_erp_price');
    }
  });
});
