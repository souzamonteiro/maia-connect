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

  it('deterministically converts LLM placeholder strings like "não solicitado" or "N/A" into null', () => {
    const decision = validateAndEvaluateAiOutput(
      JSON.stringify({
        intent: 'collect_quote',
        answer: 'Anotado! Você já possui a arte pronta e qual o prazo desejado?',
        evidence_ids: [],
        fields: {
          quantity: 15000,
          dimensions: '60x40mm',
          application: 'embalagem congelada',
          temperature: '-20°C',
          finish: 'BOPP Adesivo Freezer',
          artwork: 'não solicitado',
          desired_deadline: 'N/A'
        },
        handoff_reason: null
      })
    );
    expect(decision.kind).toBe('reply');
    if (decision.kind === 'reply') {
      expect(decision.response.fields.quantity).toBe(15000);
      expect(decision.response.fields.artwork).toBeNull();
      expect(decision.response.fields.desired_deadline).toBeNull();
    }
  });

  it('replaces raw technical key dumps and strips handoff_reason prefix from customer-facing answer', () => {
    const dumpDecision = validateAndEvaluateAiOutput(
      JSON.stringify({
        intent: 'collect_quote',
        answer: '- quantity: 15000\n- dimensions: 60x40mm\n- artwork: não solicitado\n- error: não',
        evidence_ids: [],
        fields: {
          quantity: 15000,
          dimensions: '60x40mm',
          application: 'freezer',
          temperature: '-20°C',
          finish: 'BOPP Fosco',
          artwork: 'não solicitado',
          desired_deadline: '15 dias'
        },
        handoff_reason: null
      })
    );
    expect(dumpDecision.kind).toBe('reply');
    if (dumpDecision.kind === 'reply') {
      expect(dumpDecision.response.answer).not.toContain('quantity:');
      expect(dumpDecision.response.answer).not.toContain('error:');
      expect(dumpDecision.response.answer).toContain('Arte pronta');
    }

    const handoffDecision = validateAndEvaluateAiOutput(
      JSON.stringify({
        intent: 'handoff',
        answer: 'handoff_reason: Obrigado! Vou transferir você para um atendente humano.',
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
        handoff_reason: 'CUSTOMER_REQUESTED_HUMAN'
      })
    );
    expect(handoffDecision.kind).toBe('handoff');
    if (handoffDecision.kind === 'handoff') {
      expect(handoffDecision.response?.answer).toBe('Obrigado! Vou transferir você para um atendente humano.');
    }
  });
});
