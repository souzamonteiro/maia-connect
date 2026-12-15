export type Role = 'attendant' | 'supervisor' | 'admin' | 'auditor';

export type Locale = 'pt-BR' | 'en';

export type ConversationState = 'BOT' | 'QUEUED' | 'HUMAN' | 'CLOSED';

export type InboxState = 'PENDING' | 'PROCESSING' | 'PROCESSED' | 'QUARANTINED' | 'FAILED';

export type OutboxState = 'PENDING' | 'SENDING' | 'ACCEPTED' | 'UNKNOWN' | 'FAILED' | 'CANCELLED';

export type Provider = 'whatsapp' | 'simulator';

export type TransportProvider = Provider | 'twilio';

export type IdentityType = 'phone_e164' | 'bsuid' | 'username' | 'simulator_id';

export type MessageDirection = 'inbound' | 'outbound';

export type MessageActor = 'customer' | 'bot' | 'human' | 'system' | 'app_echo';

export type PermissionAction =
  | 'tenant:read'
  | 'tenant:manage'
  | 'user:read'
  | 'user:manage'
  | 'channel:read'
  | 'channel:manage'
  | 'contact:read'
  | 'contact:write'
  | 'conversation:read'
  | 'conversation:claim'
  | 'conversation:handoff'
  | 'conversation:release'
  | 'conversation:resume_bot'
  | 'conversation:close'
  | 'conversation:reopen'
  | 'conversation:transfer'
  | 'conversation:reassign'
  | 'note:read'
  | 'note:write'
  | 'workflow:edit'
  | 'workflow:manage'
  | 'workflow:export'
  | 'media:read'
  | 'media:upload'
  | 'department:manage'
  | 'message:send_manual'
  | 'audit:read'
  | 'metrics:read'
  | 'simulator:use';

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended';
  automationEnabled: boolean;
  createdAt: string;
}

export interface User {
  id: string;
  email: string;
  displayName: string;
  active: boolean;
  createdAt: string;
}

export interface Membership {
  id: string;
  tenantId: string;
  userId: string;
  role: Role;
  department: string | null;
  active: boolean;
  createdAt: string;
}

export interface Channel {
  id: string;
  tenantId: string;
  provider: Provider;
  externalAccount: string;
  externalNumber: string;
  secretRef: string | null;
  active: boolean;
  createdAt: string;
}

export interface Contact {
  id: string;
  tenantId: string;
  displayName: string | null;
  createdAt: string;
}

export interface ContactIdentity {
  id: string;
  tenantId: string;
  contactId: string;
  provider: Provider;
  scope: string;
  type: IdentityType;
  value: string;
  verified: boolean;
  createdAt: string;
}

export interface Conversation {
  id: string;
  tenantId: string;
  channelId: string;
  contactId: string;
  state: ConversationState;
  epoch: number;
  seq: number;
  assignedUserId: string | null;
  department: string | null;
  lastCustomerAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Department {
  id: string;
  tenantId: string;
  slug: string;
  name: string;
  slaMinutes: number;
  active: boolean;
  createdAt: string;
}

export interface InternalNote {
  id: string;
  tenantId: string;
  conversationId: string;
  authorUserId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface EnrichedConversation extends Conversation {
  contactName: string | null;
  contactIdentity: string | null;
  assignedUserName: string | null;
  channelProvider: Provider;
  workflowState: WorkflowInstance['state'] | null;
  lastMessagePreview: string | null;
  windowOpen: boolean;
  waitingSeconds: number;
  slaMinutes: number;
  slaBreached: boolean;
}

export interface TenantMetrics {
  countsByState: Record<ConversationState, number>;
  waitingCount: number;
  breachedSlaCount: number;
  avgWaitSeconds: number;
  outboxByState: Record<OutboxState, number>;
  deliveryFailedCount: number;
}

export interface TenantRagConfig {
  tenantId: string;
  enabled: boolean;
  collectionId: string | null;
  collectionName: string | null;
  topK: number;
  minScore: number;
  updatedAt: string;
}

export interface RagEvidenceItem {
  evidenceId: string;
  documentId: string | null;
  filename: string;
  score: number;
  snippet: string;
  startLine: number | null;
  endLine: number | null;
  collectionId?: string | null;
}

export interface StoredMessageEvidence extends RagEvidenceItem {
  id: string;
  tenantId: string;
  conversationId: string;
  messageId: string;
  createdAt: string;
}

export interface Message {
  id: string;
  tenantId: string;
  conversationId: string;
  seq: number;
  direction: MessageDirection;
  actor: MessageActor;
  body: string;
  providerMessageId: string | null;
  clientRequestId: string | null;
  delivery?: { state: OutboxState; status: string | null; failed: boolean; errorCode: string | null };
  createdAt: string;
}

export interface OutboundDispatchRequest {
  outboxId: string;
  tenantId: string;
  conversationId: string;
  messageId: string;
  expectedEpoch: number;
  provider: TransportProvider;
  leaseOwner?: string;
  payloadJson: string;
}

export interface OutboundDispatchResult {
  state: 'ACCEPTED' | 'CANCELLED' | 'UNKNOWN' | 'FAILED';
  providerMessageId: string | null;
  errorCode?: string;
}

export interface ChannelOutboundTransport {
  readonly provider: TransportProvider;
  dispatch(request: OutboundDispatchRequest): Promise<OutboundDispatchResult> | OutboundDispatchResult;
}

export interface WorkflowFieldDefinition {
  key: string;
  label: string;
  type: 'integer' | 'string';
  required: boolean;
}

export interface WorkflowStageDefinition {
  key: string;
  title: string;
  instructions: string;
  fields: string[];
}

export interface WorkflowDefinition {
  id: string;
  tenantId: string;
  name: string;
  version: number;
  systemPrompt: string;
  fields: WorkflowFieldDefinition[];
  stages: WorkflowStageDefinition[];
  completionMessage: string | null;
  targetDepartment: string | null;
  handoffDepartment: string | null;
  exportOnComplete: boolean;
  active: boolean;
  createdAt: string;
}

export interface WorkflowInstance {
  id: string;
  tenantId: string;
  conversationId: string;
  definitionId: string;
  definitionVersion: number;
  fields: Record<string, string | number | null>;
  state: 'COLLECTING' | 'COMPLETED' | 'HANDOFF';
  revision: number;
  exportedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowExportDestination {
  id: string;
  tenantId: string;
  name: string;
  targetUrl: string;
  hasSigningSecret: boolean;
  triggerOnComplete: boolean;
  triggerOnHandoff: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowExportDelivery {
  id: string;
  tenantId: string;
  destinationId: string | null;
  conversationId: string;
  workflowInstanceId: string;
  eventType: 'workflow.completed' | 'workflow.handoff' | 'workflow.manual_export';
  idempotencyKey: string;
  payloadJson: string;
  state: 'PENDING' | 'DELIVERED' | 'FAILED';
  attempts: number;
  httpStatus: number | null;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
  deliveredAt: string | null;
}

export type MediaScanStatus = 'PENDING' | 'CLEAN' | 'INFECTED' | 'QUARANTINED' | 'SCAN_FAILED';

export interface MediaAttachment {
  id: string;
  tenantId: string;
  conversationId: string;
  messageId: string | null;
  provider: TransportProvider;
  providerMediaId: string | null;
  filename: string;
  declaredMime: string | null;
  detectedMime: string | null;
  sizeBytes: number;
  sha256: string;
  storageRelPath: string;
  scanStatus: MediaScanStatus;
  scanDetail: string | null;
  quarantineReason: string | null;
  createdAt: string;
  updatedAt: string;
}
