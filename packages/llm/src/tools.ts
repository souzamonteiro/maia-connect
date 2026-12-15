import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';

export interface ToolExecutionContext {
  tenantId: string;
  conversationId: string;
  actor: 'bot' | 'human';
}

export interface ReadOnlyToolDefinition<TArgs = Record<string, unknown>, TResult = unknown> {
  readonly name: string;
  readonly description: string;
  readonly access: 'read_only';
  readonly argsSchema: Record<string, unknown>;
  execute(args: TArgs, ctx: ToolExecutionContext): Promise<TResult> | TResult;
}

export type ToolInvocationOutcome<TResult = unknown> =
  | { allowed: true; result: TResult }
  | {
      allowed: false;
      code:
        | 'TOOL_NOT_ALLOWED'
        | 'TOOL_WRITE_DENIED'
        | 'TOOL_INVALID_ARGS'
        | 'TOOL_LIMIT_EXCEEDED'
        | 'TOOL_EXECUTION_FAILED';
      reason: string;
    };

export interface ToolAuditEntry {
  tenantId: string;
  conversationId: string;
  toolName: string;
  allowed: boolean;
  code: string;
}

/**
 * Strict deny-by-default allowlist for read-only LLM tools (docs/05-AI.md, T17).
 * Rejects unregistered tools, write tools, invalid argument schemas, and per-conversation abuse.
 * Never executes SQL, shell commands, or arbitrary HTTP requests.
 */
export class ReadOnlyToolRegistry {
  private readonly ajv = new Ajv2020({ allErrors: true, removeAdditional: false });
  private readonly tools = new Map<
    string,
    { def: ReadOnlyToolDefinition; validate: ValidateFunction }
  >();
  private readonly callsByConversation = new Map<string, number>();

  constructor(
    private readonly options: {
      maxCallsPerConversation?: number;
      onAudit?: (entry: ToolAuditEntry) => void;
    } = {}
  ) {}

  register<TArgs = Record<string, unknown>, TResult = unknown>(
    tool: ReadOnlyToolDefinition<TArgs, TResult>
  ): void {
    if (!/^[a-z][a-z0-9_]{1,48}$/.test(tool.name)) {
      throw new Error(`Invalid tool name "${tool.name}"`);
    }
    if (tool.access !== 'read_only') {
      throw new Error(`Tool "${tool.name}" must be declared read_only`);
    }
    const validate = this.ajv.compile(tool.argsSchema);
    this.tools.set(tool.name, {
      def: tool as unknown as ReadOnlyToolDefinition,
      validate
    });
  }

  listAllowedNames(): string[] {
    return [...this.tools.keys()].sort();
  }

  async invoke(
    toolName: string,
    rawArgs: unknown,
    ctx: ToolExecutionContext
  ): Promise<ToolInvocationOutcome> {
    const audit = (allowed: boolean, code: string) => {
      this.options.onAudit?.({
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        toolName,
        allowed,
        code
      });
    };

    const entry = this.tools.get(toolName);
    if (!entry) {
      audit(false, 'TOOL_NOT_ALLOWED');
      return {
        allowed: false,
        code: 'TOOL_NOT_ALLOWED',
        reason: `Tool "${toolName}" is not on the read-only allowlist`
      };
    }

    if (entry.def.access !== 'read_only') {
      audit(false, 'TOOL_WRITE_DENIED');
      return {
        allowed: false,
        code: 'TOOL_WRITE_DENIED',
        reason: 'Write tools require explicit human approval and are denied in MVP'
      };
    }

    const limit = this.options.maxCallsPerConversation ?? 5;
    const convKey = `${ctx.tenantId}:${ctx.conversationId}`;
    const used = this.callsByConversation.get(convKey) ?? 0;
    if (used >= limit) {
      audit(false, 'TOOL_LIMIT_EXCEEDED');
      return {
        allowed: false,
        code: 'TOOL_LIMIT_EXCEEDED',
        reason: `Conversation exceeded maximum read-only tool calls (${limit})`
      };
    }

    if (!entry.validate(rawArgs)) {
      audit(false, 'TOOL_INVALID_ARGS');
      return {
        allowed: false,
        code: 'TOOL_INVALID_ARGS',
        reason: 'Tool arguments failed strict JSON schema validation'
      };
    }

    this.callsByConversation.set(convKey, used + 1);
    try {
      const result = await entry.def.execute(rawArgs as Record<string, unknown>, ctx);
      audit(true, 'OK');
      return { allowed: true, result };
    } catch {
      audit(false, 'TOOL_EXECUTION_FAILED');
      return {
        allowed: false,
        code: 'TOOL_EXECUTION_FAILED',
        reason: 'Read-only tool execution failed safely'
      };
    }
  }
}
