import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  ConflictError,
  ForbiddenError,
  hasPermission,
  UnauthorizedError,
  type Membership,
  type PermissionAction,
  type Role,
  type User
} from '@maia/domain';
import type { SqliteDatabase } from '@maia/persistence';
import { hashPassword, verifyPassword } from './password.js';

export interface AuthContext {
  sessionId: string;
  userId: string;
  tenantId: string;
  role: Role;
  department: string | null;
  email: string;
  displayName: string;
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export class IdentityService {
  constructor(
    private readonly sqlite: SqliteDatabase,
    private readonly sessionTtlSeconds: number = 28800
  ) {}

  async createUser(params: {
    email: string;
    displayName: string;
    password: string;
  }): Promise<User> {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const passwordHash = await hashPassword(params.password);
    const normalizedEmail = params.email.trim().toLowerCase();

    try {
      this.sqlite.db
        .prepare(
          `INSERT INTO users (id, email, display_name, password_hash, active, created_at)
           VALUES (?, ?, ?, ?, 1, ?)`
        )
        .run(id, normalizedEmail, params.displayName, passwordHash, createdAt);
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
        throw new ConflictError('User email already exists', 'USER_EXISTS');
      }
      throw err;
    }

    return {
      id,
      email: normalizedEmail,
      displayName: params.displayName,
      active: true,
      createdAt
    };
  }

  addMembership(params: {
    tenantId: string;
    userId: string;
    role: Role;
    department?: string | null;
  }): Membership {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    try {
      this.sqlite.db
        .prepare(
          `INSERT INTO memberships (id, tenant_id, user_id, role, department, active, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)`
        )
        .run(id, params.tenantId, params.userId, params.role, params.department ?? null, createdAt);
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
        throw new ConflictError('Membership already exists for tenant', 'MEMBERSHIP_EXISTS');
      }
      throw err;
    }
    return {
      id,
      tenantId: params.tenantId,
      userId: params.userId,
      role: params.role,
      department: params.department ?? null,
      active: true,
      createdAt
    };
  }

  async login(params: {
    email: string;
    password: string;
    tenantSlug: string;
  }): Promise<{ rawToken: string; context: AuthContext; expiresAt: string }> {
    const normalizedEmail = params.email.trim().toLowerCase();
    const row = this.sqlite.db
      .prepare(
        `SELECT u.id AS user_id, u.email, u.display_name, u.password_hash, u.active AS user_active,
                m.tenant_id, m.role, m.department, m.active AS membership_active,
                t.status AS tenant_status
         FROM users u
         JOIN memberships m ON m.user_id = u.id
         JOIN tenants t ON t.id = m.tenant_id
         WHERE u.email = ? AND t.slug = ?`
      )
      .get(normalizedEmail, params.tenantSlug) as Record<string, unknown> | undefined;

    if (!row) {
      throw new UnauthorizedError('Invalid credentials', 'INVALID_CREDENTIALS');
    }
    const valid = await verifyPassword(params.password, String(row.password_hash));
    if (!valid) {
      throw new UnauthorizedError('Invalid credentials', 'INVALID_CREDENTIALS');
    }
    if (!row.user_active || !row.membership_active || row.tenant_status !== 'active') {
      throw new ForbiddenError('Account or tenant is inactive', 'ACCOUNT_INACTIVE');
    }

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(rawToken);
    const sessionId = randomUUID();
    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + this.sessionTtlSeconds * 1000).toISOString();

    this.sqlite.db
      .prepare(
        `INSERT INTO sessions (id, tenant_id, user_id, token_hash, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(sessionId, String(row.tenant_id), String(row.user_id), tokenHash, expiresAt, createdAt);

    return {
      rawToken,
      expiresAt,
      context: {
        sessionId,
        userId: String(row.user_id),
        tenantId: String(row.tenant_id),
        role: row.role as Role,
        department: row.department === null ? null : String(row.department),
        email: String(row.email),
        displayName: String(row.display_name)
      }
    };
  }

  authenticateSession(rawToken: string): AuthContext {
    if (!rawToken) {
      throw new UnauthorizedError('Missing session token', 'UNAUTHORIZED');
    }
    const tokenHash = hashSessionToken(rawToken);
    const nowIso = new Date().toISOString();

    const row = this.sqlite.db
      .prepare(
        `SELECT s.id AS session_id, s.tenant_id, s.user_id, s.expires_at, s.revoked_at,
                u.email, u.display_name, u.active AS user_active,
                m.role, m.department, m.active AS membership_active,
                t.status AS tenant_status
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         JOIN memberships m ON m.tenant_id = s.tenant_id AND m.user_id = s.user_id
         JOIN tenants t ON t.id = s.tenant_id
         WHERE s.token_hash = ?`
      )
      .get(tokenHash) as Record<string, unknown> | undefined;

    if (!row) {
      throw new UnauthorizedError('Invalid session', 'INVALID_SESSION');
    }
    if (row.revoked_at !== null) {
      throw new UnauthorizedError('Session revoked', 'SESSION_REVOKED');
    }
    if (String(row.expires_at) <= nowIso) {
      throw new UnauthorizedError('Session expired', 'SESSION_EXPIRED');
    }
    if (!row.user_active || !row.membership_active || row.tenant_status !== 'active') {
      throw new ForbiddenError('Account or tenant is inactive', 'ACCOUNT_INACTIVE');
    }

    return {
      sessionId: String(row.session_id),
      userId: String(row.user_id),
      tenantId: String(row.tenant_id),
      role: row.role as Role,
      department: row.department === null ? null : String(row.department),
      email: String(row.email),
      displayName: String(row.display_name)
    };
  }

  revokeSession(sessionId: string): void {
    this.sqlite.db
      .prepare(`UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
      .run(new Date().toISOString(), sessionId);
  }

  assertPermission(context: AuthContext, action: PermissionAction): void {
    if (!hasPermission(context.role, action)) {
      throw new ForbiddenError(`Role "${context.role}" cannot perform "${action}"`, 'FORBIDDEN');
    }
  }
}
