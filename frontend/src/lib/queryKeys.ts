/**
 * Every query key in one place. Tenant data is keyed ['tenant', id, ...] so one invalidation of that prefix
 * refreshes everything for a tenant (after it is deleted, for example).
 */
export const qk = {
  session: ['session'] as const,
  tenants: ['tenants'] as const,
  tenant: (id: string) => ['tenant', id] as const,
  configVersions: (id: string) => ['tenant', id, 'config-versions'] as const,

  documents: (id: string) => ['tenant', id, 'kb', 'documents'] as const,
  chunks: (id: string, docId: string) => ['tenant', id, 'kb', 'chunks', docId] as const,
  jobs: (id: string) => ['tenant', id, 'kb', 'jobs'] as const,
  webRuns: (id: string) => ['tenant', id, 'kb', 'web', 'runs'] as const,
  webRunItems: (id: string, runId: string, state: string, offset: number) => ['tenant', id, 'kb', 'web', 'run-items', runId, state, offset] as const,
  webUrls: (id: string, sitemap: string, q: string, offset: number) => ['tenant', id, 'kb', 'web', 'urls', sitemap, q, offset] as const,
  webSource: (id: string) => ['tenant', id, 'kb', 'web', 'source'] as const,

  apiKeys: (id: string) => ['tenant', id, 'api-keys'] as const,
  embedInfo: (id: string) => ['tenant', id, 'embed-info'] as const,
  usage: (id: string, range: string) => ['tenant', id, 'usage', range] as const,
  models: (id: string) => ['tenant', id, 'models'] as const,
  spend: ['spend-overview'] as const,
  widget: (id: string) => ['tenant', id, 'widget'] as const,
  llmKey: (id: string) => ['tenant', id, 'llm-key'] as const,

  conversationsAll: (id: string) => ['tenant', id, 'conversations'] as const,
  conversations: (id: string, status: string) => ['tenant', id, 'conversations', 'list', status] as const,
  conversation: (id: string, convId: string) => ['tenant', id, 'conversations', 'detail', convId] as const,
  gapsAll: (id: string) => ['tenant', id, 'gaps'] as const,
  gaps: (id: string, status: string) => ['tenant', id, 'gaps', status] as const,

  users: (tenantId?: string) => ['users', tenantId ?? 'platform'] as const,
  audit: (page: number) => ['audit', page] as const,
};
