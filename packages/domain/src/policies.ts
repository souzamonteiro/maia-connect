import { ConflictError, ValidationError } from './errors.js';
import type { ConversationState, PermissionAction, Role } from './types.js';

const ALLOWED_TRANSITIONS: Readonly<Record<ConversationState, readonly ConversationState[]>> = {
  BOT: ['QUEUED', 'CLOSED'],
  QUEUED: ['HUMAN', 'CLOSED'],
  HUMAN: ['QUEUED', 'BOT', 'CLOSED'],
  CLOSED: ['QUEUED', 'BOT']
};

/** Validates whether a conversation state transition is allowed by the deterministic state machine. */
export function canTransitionState(from: ConversationState, to: ConversationState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** Asserts that a conversation state transition is valid, throwing ValidationError otherwise. */
export function assertValidTransition(from: ConversationState, to: ConversationState): void {
  if (!canTransitionState(from, to)) {
    throw new ValidationError(
      `Invalid conversation state transition from ${from} to ${to}`,
      'INVALID_STATE_TRANSITION'
    );
  }
}

/** Enforces optimistic epoch fencing for authority-changing or outbox-creating operations. */
export function assertExpectedEpoch(actualEpoch: number, expectedEpoch: number): void {
  if (!Number.isInteger(expectedEpoch) || expectedEpoch < 1) {
    throw new ValidationError('expected_epoch must be a positive integer', 'INVALID_EPOCH');
  }
  if (actualEpoch !== expectedEpoch) {
    throw new ConflictError(
      `Stale epoch: expected ${expectedEpoch}, actual ${actualEpoch}`,
      'STALE_EPOCH'
    );
  }
}

/** Computes initial state for a new conversation based on tenant automation policy. */
export function initialConversationState(automationEnabled: boolean): ConversationState {
  return automationEnabled ? 'BOT' : 'QUEUED';
}

/**
 * RBAC deny-by-default matrix per docs/08-SECURITY.md:
 * - attendant: authorized queue conversations, claim, release, handoff, close, manual messages
 * - supervisor: attendant + metrics, resume_bot, channel/contact read
 * - admin: full configuration + simulator, without bypassing audit append-only
 * - auditor: audit logs and metrics only, no automatic access to conversation content
 */
const ROLE_PERMISSIONS: Readonly<Record<Role, ReadonlySet<PermissionAction>>> = {
  attendant: new Set<PermissionAction>([
    'tenant:read',
    'channel:read',
    'contact:read',
    'contact:write',
    'conversation:read',
    'conversation:claim',
    'conversation:handoff',
    'conversation:release',
    'conversation:close',
    'conversation:reopen',
    'conversation:transfer',
    'note:read',
    'note:write',
    'workflow:edit',
    'workflow:export',
    'media:read',
    'media:upload',
    'message:send_manual',
    'simulator:use'
  ]),
  supervisor: new Set<PermissionAction>([
    'tenant:read',
    'user:read',
    'channel:read',
    'contact:read',
    'contact:write',
    'conversation:read',
    'conversation:claim',
    'conversation:handoff',
    'conversation:release',
    'conversation:resume_bot',
    'conversation:close',
    'conversation:reopen',
    'conversation:transfer',
    'conversation:reassign',
    'note:read',
    'note:write',
    'workflow:edit',
    'workflow:manage',
    'workflow:export',
    'media:read',
    'media:upload',
    'department:manage',
    'message:send_manual',
    'metrics:read',
    'simulator:use'
  ]),
  admin: new Set<PermissionAction>([
    'tenant:read',
    'tenant:manage',
    'user:read',
    'user:manage',
    'channel:read',
    'channel:manage',
    'contact:read',
    'contact:write',
    'conversation:read',
    'conversation:claim',
    'conversation:handoff',
    'conversation:release',
    'conversation:resume_bot',
    'conversation:close',
    'conversation:reopen',
    'conversation:transfer',
    'conversation:reassign',
    'note:read',
    'note:write',
    'workflow:edit',
    'workflow:manage',
    'workflow:export',
    'media:read',
    'media:upload',
    'department:manage',
    'message:send_manual',
    'metrics:read',
    'simulator:use'
  ]),
  auditor: new Set<PermissionAction>([
    'tenant:read',
    'audit:read',
    'metrics:read'
  ])
};

/** Checks whether a role is explicitly granted a permission action (deny-by-default). */
export function hasPermission(role: Role, action: PermissionAction): boolean {
  return ROLE_PERMISSIONS[role]?.has(action) ?? false;
}
