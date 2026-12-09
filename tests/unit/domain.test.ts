import { describe, expect, it } from 'vitest';
import {
  assertExpectedEpoch,
  assertValidTransition,
  canTransitionState,
  ConflictError,
  hasPermission,
  initialConversationState,
  ValidationError
} from '@maia/domain';
import { validateSimulatorInbound } from '@maia/contracts';

describe('Domain invariants', () => {
  it('enforces valid conversation state transitions', () => {
    expect(canTransitionState('BOT', 'QUEUED')).toBe(true);
    expect(canTransitionState('QUEUED', 'HUMAN')).toBe(true);
    expect(canTransitionState('HUMAN', 'BOT')).toBe(true);
    expect(canTransitionState('BOT', 'HUMAN')).toBe(false);
    expect(() => assertValidTransition('BOT', 'HUMAN')).toThrow(ValidationError);
  });

  it('enforces epoch fencing', () => {
    expect(() => assertExpectedEpoch(2, 2)).not.toThrow();
    expect(() => assertExpectedEpoch(2, 1)).toThrow(ConflictError);
    expect(() => assertExpectedEpoch(1, 0)).toThrow(ValidationError);
  });

  it('computes initial conversation state from automation policy', () => {
    expect(initialConversationState(true)).toBe('BOT');
    expect(initialConversationState(false)).toBe('QUEUED');
  });

  it('enforces RBAC deny-by-default', () => {
    expect(hasPermission('attendant', 'conversation:claim')).toBe(true);
    expect(hasPermission('attendant', 'conversation:resume_bot')).toBe(false);
    expect(hasPermission('attendant', 'audit:read')).toBe(false);
    expect(hasPermission('auditor', 'audit:read')).toBe(true);
    expect(hasPermission('auditor', 'conversation:read')).toBe(false);
    expect(hasPermission('auditor', 'message:send_manual')).toBe(false);
    expect(hasPermission('supervisor', 'conversation:resume_bot')).toBe(true);
  });

  it('validates simulator inbound schema strictly', () => {
    const valid = validateSimulatorInbound({
      event_key: 'evt-1',
      channel_external_number: '+5511999990001',
      contact_identity: {
        type: 'simulator_id',
        value: 'sim-client-1',
        display_name: 'Cliente Teste'
      },
      body: 'Olá'
    });
    expect(valid.valid).toBe(true);

    const invalid = validateSimulatorInbound({
      event_key: 'evt-1',
      extra_field: true
    });
    expect(invalid.valid).toBe(false);
  });
});
