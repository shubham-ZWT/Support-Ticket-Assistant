export const ROLES = ['super_admin', 'tenant_admin', 'agent'] as const;
export type Role = (typeof ROLES)[number];

export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

/** Who is calling. Set by `authenticate`; `tenantId` is null only for a super admin. */
export interface AuthContext {
  userId: string;
  email: string;
  name: string;
  role: Role;
  tenantId: string | null;
  sessionId: string;
}

/** Roles that run the tenant itself: configuration, knowledge base, keys, playground, users. */
export const TENANT_MANAGERS: readonly Role[] = ['super_admin', 'tenant_admin'];

/** Roles that may work conversations. Agents only see conversations a person has to handle. */
export const CONVERSATION_WORKERS: readonly Role[] = ['super_admin', 'tenant_admin', 'agent'];

/** What an agent may see. Bot-only (active) chats stay with the tenant's managers. */
export const AGENT_VISIBLE_STATUSES = ['escalated', 'closed'] as const;
