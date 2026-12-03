import { http } from '@/lib/http';
import type { ChatResult, ConversationDetail, ConversationListItem, ConversationStatus, Gap } from '@/lib/types';

const base = (tenantId: string) => `/admin/tenants/${tenantId}`;

export const conversationsService = {
  list: (tenantId: string, status?: ConversationStatus) =>
    http.get<ConversationListItem[]>(`${base(tenantId)}/conversations`, { params: status ? { status } : undefined }).then((r) => r.data),
  get: (tenantId: string, convId: string) => http.get<ConversationDetail>(`${base(tenantId)}/conversations/${convId}`).then((r) => r.data),
  reply: (tenantId: string, convId: string, content: string) => http.post(`${base(tenantId)}/conversations/${convId}/agent-reply`, { content }).then((r) => r.data),
  setStatus: (tenantId: string, convId: string, status: 'active' | 'closed') => http.patch(`${base(tenantId)}/conversations/${convId}`, { status }).then(() => undefined),
  resendHandoff: (tenantId: string, convId: string) => http.post(`${base(tenantId)}/conversations/${convId}/resend-handoff`).then(() => undefined),
  /** The playground: the full pipeline with every intermediate result visible. */
  chat: (tenantId: string, message: string, conversationId?: string) =>
    http.post<ChatResult>(`${base(tenantId)}/chat`, { message, conversation_id: conversationId }).then((r) => r.data),
  gaps: (tenantId: string, status: Gap['status']) => http.get<Gap[]>(`${base(tenantId)}/gaps`, { params: { status } }).then((r) => r.data),
  setGapStatus: (tenantId: string, gapId: string, status: Gap['status']) => http.patch(`${base(tenantId)}/gaps/${gapId}`, { status }).then(() => undefined),
};
