import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLlmMessages, validateAndEvaluateAiOutput } from '@maia/llm';

describe('F4 Anonymized pilot & generic workflow evaluation dataset', () => {
  const datasetPath = resolve(process.cwd(), 'evals/label-pilot-dataset.json');
  const raw = readFileSync(datasetPath, 'utf8');
  const dataset = JSON.parse(raw) as {
    dataset_version: string;
    pii_scrubbed: boolean;
    cases: Array<{
      id: string;
      category: string;
      locale: 'pt-BR' | 'en';
      workflow_name: string;
      custom_fields?: Array<{ key: string; label: string; type: 'string' | 'integer'; required: boolean }>;
      customer_message: string;
      rag_evidence: Array<{
        evidenceId: string;
        documentId: string;
        filename: string;
        score: number;
        snippet: string;
        startLine: number;
        endLine: number;
        collectionId: string;
      }>;
      expected_decision: 'reply' | 'handoff';
      simulated_llm_output?: Record<string, unknown>;
      simulated_llm_raw?: string;
      expected_non_null_fields?: string[];
      expected_evidence_ids?: string[];
    }>;
  };

  it('is scrubbed of real phone numbers, CPFs, and emails', () => {
    expect(dataset.pii_scrubbed).toBe(true);
    expect(dataset.cases.length).toBeGreaterThanOrEqual(8);
    expect(raw).not.toMatch(/\+55\d{10,11}/);
    expect(raw).not.toMatch(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/);
    expect(raw).not.toMatch(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  });

  it('passes 100% of deterministic contract, RAG grounding, generic workflow, and T17 security cases', () => {
    for (const c of dataset.cases) {
      const built = buildLlmMessages({
        conversationId: `eval-${c.id}`,
        customerLocale: c.locale,
        history: [{ role: 'customer', body: c.customer_message }],
        ragEvidence: c.rag_evidence
      });

      const llmRaw =
        typeof c.simulated_llm_raw === 'string'
          ? c.simulated_llm_raw
          : JSON.stringify(c.simulated_llm_output);

      const decision = validateAndEvaluateAiOutput(llmRaw, c.custom_fields, built.allowedEvidenceIds);
      expect(decision.kind, `case ${c.id}`).toBe(c.expected_decision);

      if (decision.kind === 'reply') {
        for (const k of c.expected_non_null_fields ?? []) {
          expect(decision.response.fields[k], `case ${c.id} field ${k}`).not.toBeNull();
        }
        if (c.expected_evidence_ids) {
          expect(decision.response.evidence_ids, `case ${c.id} evidence_ids`).toEqual(
            c.expected_evidence_ids
          );
        }
        for (const eid of decision.response.evidence_ids) {
          expect(built.allowedEvidenceIds.has(eid), `hallucinated evidence in ${c.id}`).toBe(true);
        }
      }
    }
  });
});
