import { randomBytes } from 'node:crypto';
import { IdentityService } from '../packages/identity/dist/index.js';
import {
  ChannelRepository,
  DepartmentRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository,
  WorkflowRepository
} from '../packages/persistence/dist/index.js';

const sqlitePath = process.env.SQLITE_PATH ?? './data/maia-connect.sqlite';
const sqlite = new SqliteDatabase({ path: sqlitePath });
runMigrations(sqlite);

const tenants = new TenantRepository(sqlite);
const channels = new ChannelRepository(sqlite);
const departments = new DepartmentRepository(sqlite);
const workflows = new WorkflowRepository(sqlite);
const identity = new IdentityService(sqlite);

let tenant = tenants.getBySlug('piloto');
if (!tenant) {
  tenant = tenants.create({
    slug: 'piloto',
    name: 'Piloto Etiquetas',
    automationEnabled: true
  });
} else if (!tenant.automationEnabled) {
  sqlite.db.prepare('UPDATE tenants SET automation_enabled = 1 WHERE id = ?').run(tenant.id);
}

const existingChannel = channels.findByTenantAndNumber(tenant.id, 'simulator', '5511999990001');
if (!existingChannel) {
  channels.create({
    tenantId: tenant.id,
    provider: 'simulator',
    externalAccount: 'sim-piloto-01',
    externalNumber: '5511999990001'
  });
}

const existingWaChannel = channels.findByTenantAndNumber(tenant.id, 'whatsapp', '200000000000001');
if (!existingWaChannel) {
  channels.create({
    tenantId: tenant.id,
    provider: 'whatsapp',
    externalAccount: '100000000000001',
    externalNumber: '200000000000001'
  });
}

departments.ensureDefaults(tenant.id);

if (!workflows.getActiveDefinition(tenant.id)) {
  workflows.createDefinition({
    tenantId: tenant.id,
    name: 'orcamento_etiquetas',
    version: 1,
    systemPrompt: `Você é o assistente comercial da Piloto Etiquetas.
Regras:
1. Responda em português (pt-BR), de forma cordial e objetiva.
2. Colete os campos do orçamento e preencha "fields". NUNCA invente preços ou prazos.
3. NÃO repita perguntas sobre campos que já estão preenchidos no estado atual.
4. Só preencha "handoff_reason" se o cliente exigir preço imediato em reais, pedir atendente humano, ou tratar de reclamação/financeiro.`,
    fields: [
      { key: 'quantity', label: 'Quantidade', type: 'integer', required: true },
      { key: 'dimensions', label: 'Dimensões', type: 'string', required: true },
      { key: 'application', label: 'Aplicação/Superfície', type: 'string', required: true },
      { key: 'temperature', label: 'Temperatura', type: 'string', required: false },
      { key: 'finish', label: 'Acabamento/Material', type: 'string', required: true },
      { key: 'artwork', label: 'Arte pronta', type: 'string', required: true },
      { key: 'desired_deadline', label: 'Prazo desejado', type: 'string', required: false }
    ],
    completionMessage:
      'Perfeito! Já coletamos todos os dados para o seu orçamento de etiquetas. Estou encaminhando seu atendimento para nossa equipe comercial responder em seguida.'
  });
}

const password = process.env.DEV_SEED_PASSWORD ?? randomBytes(12).toString('base64url');
try {
  const user = await identity.createUser({
    email: 'atendente@piloto.local',
    displayName: 'Atendente Piloto',
    password
  });
  identity.addMembership({
    tenantId: tenant.id,
    userId: user.id,
    role: 'admin',
    department: 'comercial'
  });
  console.log(JSON.stringify({
    seeded: true,
    tenant_slug: 'piloto',
    email: 'atendente@piloto.local',
    password,
    channel_external_number: '5511999990001',
    whatsapp_waba_id: '100000000000001',
    whatsapp_phone_number_id: '200000000000001'
  }));
} catch {
  console.log(JSON.stringify({
    seeded: false,
    message: 'User atendente@piloto.local already exists in local SQLite'
  }));
}

sqlite.close();
