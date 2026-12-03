'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTrackedQuery } from '@/lib/query';
import { qk } from '@/lib/queryKeys';
import type { ConversationStatus, Gap } from '@/lib/types';
import { conversationsService } from '@/services/conversations.service';

const POLL_MS = 5000;

/** `status` undefined means all. The list refreshes every few seconds so new hand-offs appear without a reload. */
export const useConversations = (tenantId: string, status?: ConversationStatus) =>
  useTrackedQuery({ queryKey: qk.conversations(tenantId, status ?? 'all'), queryFn: () => conversationsService.list(tenantId, status), refetchInterval: POLL_MS });

export const useConversation = (tenantId: string, convId: string) =>
  useTrackedQuery({ queryKey: qk.conversation(tenantId, convId), queryFn: () => conversationsService.get(tenantId, convId), refetchInterval: POLL_MS });

/** Anything that changes a conversation refreshes the open thread and every list. */
function useRefreshConversations(tenantId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: qk.conversationsAll(tenantId) });
}

export function useReplyToConversation(tenantId: string, convId: string) {
  const refresh = useRefreshConversations(tenantId);
  return useMutation({ mutationFn: (content: string) => conversationsService.reply(tenantId, convId, content), onSuccess: refresh });
}

export function useSetConversationStatus(tenantId: string, convId: string) {
  const refresh = useRefreshConversations(tenantId);
  return useMutation({ mutationFn: (status: 'active' | 'closed') => conversationsService.setStatus(tenantId, convId, status), onSuccess: refresh });
}

export function useResendHandoff(tenantId: string, convId: string) {
  const refresh = useRefreshConversations(tenantId);
  return useMutation({ mutationFn: () => conversationsService.resendHandoff(tenantId, convId), onSuccess: refresh });
}

/** The playground's chat turn. Keeps no cache: each call is a fresh, fully inspectable run. */
export const usePlaygroundChat = (tenantId: string) =>
  useMutation({ mutationFn: (v: { message: string; conversationId?: string }) => conversationsService.chat(tenantId, v.message, v.conversationId) });

export const useGaps = (tenantId: string, status: Gap['status']) => useTrackedQuery({ queryKey: qk.gaps(tenantId, status), queryFn: () => conversationsService.gaps(tenantId, status) });

export function useSetGapStatus(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { gapId: string; status: Gap['status'] }) => conversationsService.setGapStatus(tenantId, v.gapId, v.status),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.gapsAll(tenantId) }),
  });
}

/** Playground variants: the conversation id is only known after the first turn, so it is passed per call. */
export const usePlaygroundAgentReply = (tenantId: string) =>
  useMutation({ mutationFn: (v: { convId: string; content: string }) => conversationsService.reply(tenantId, v.convId, v.content) });

export const usePlaygroundHandBack = (tenantId: string) =>
  useMutation({ mutationFn: (convId: string) => conversationsService.setStatus(tenantId, convId, 'active') });
