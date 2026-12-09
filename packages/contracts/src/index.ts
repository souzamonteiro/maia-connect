import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
  instance?: string;
  correlation_id?: string;
}

export function createProblemDetails(params: {
  status: number;
  title: string;
  detail: string;
  code: string;
  instance?: string;
  correlationId?: string;
}): ProblemDetails {
  const result: ProblemDetails = {
    type: `https://maia-connect.local/errors/${params.code.toLowerCase()}`,
    title: params.title,
    status: params.status,
    detail: params.detail,
    code: params.code
  };
  if (params.instance !== undefined) {
    result.instance = params.instance;
  }
  if (params.correlationId !== undefined) {
    result.correlation_id = params.correlationId;
  }
  return result;
}

export const simulatorInboundSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['event_key', 'channel_external_number', 'contact_identity', 'body'],
  properties: {
    event_key: { type: 'string', minLength: 1, maxLength: 128 },
    channel_external_number: { type: 'string', minLength: 1, maxLength: 64 },
    contact_identity: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'value'],
      properties: {
        type: { type: 'string', enum: ['phone_e164', 'bsuid', 'username', 'simulator_id'] },
        value: { type: 'string', minLength: 1, maxLength: 128 },
        scope: { type: 'string', minLength: 1, maxLength: 64 },
        display_name: { type: 'string', minLength: 1, maxLength: 120 }
      }
    },
    body: { type: 'string', minLength: 1, maxLength: 4096 },
    occurred_at: { type: 'string', format: 'date-time' }
  }
} as const;

export interface SimulatorInboundPayload {
  event_key: string;
  channel_external_number: string;
  contact_identity: {
    type: 'phone_e164' | 'bsuid' | 'username' | 'simulator_id';
    value: string;
    scope?: string;
    display_name?: string;
  };
  body: string;
  occurred_at?: string;
}

const ajv = new Ajv({ allErrors: true, removeAdditional: false });
addFormats.default(ajv);

const validateSimulatorInboundFn = ajv.compile<SimulatorInboundPayload>(simulatorInboundSchema);

export function validateSimulatorInbound(data: unknown): {
  valid: boolean;
  errors: string[];
} {
  const valid = validateSimulatorInboundFn(data);
  if (valid) {
    return { valid: true, errors: [] };
  }
  const errors = (validateSimulatorInboundFn.errors ?? []).map(
    (err) => `${err.instancePath || '/'} ${err.message ?? 'invalid'}`
  );
  return { valid: false, errors };
}
