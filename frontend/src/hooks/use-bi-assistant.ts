import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BiBillDetailDTO, BiConversationDTO, BiConversationSummaryDTO, BiEvidencePageDTO, BiMessageDTO } from "@ai-sales/shared";
import { apiGet, apiPost } from "@/lib/api-client";

/** Business assistant (rule-based, read-only). ADMIN / MANAGER only — enforced by the server. */
export function useBiConversations(enabled = true) {
  return useQuery({
    queryKey: ["bi-assistant", "conversations"],
    queryFn: () => apiGet<BiConversationSummaryDTO[]>("/bi-assistant/conversations"),
    enabled,
  });
}

export function useBiConversation(id: string | null) {
  return useQuery({
    queryKey: ["bi-assistant", "conversation", id],
    queryFn: () => apiGet<BiConversationDTO>(`/bi-assistant/conversations/${id}`),
    enabled: !!id,
  });
}

export function useBiAsk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { question: string; conversationId: string | null }) => apiPost<BiMessageDTO>("/bi-assistant/ask", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["bi-assistant", "conversations"] }),
  });
}

export function useBiEvidence(messageId: string, page: number, pageSize: number, enabled: boolean) {
  return useQuery({
    queryKey: ["bi-assistant", "evidence", messageId, page, pageSize],
    queryFn: () => apiGet<BiEvidencePageDTO>(`/bi-assistant/messages/${messageId}/evidence`, { page, pageSize }),
    enabled,
    placeholderData: (prev) => prev,
  });
}

export function useBiBill(billNo: string | null) {
  return useQuery({
    queryKey: ["bi-assistant", "bill", billNo],
    queryFn: () => apiGet<BiBillDetailDTO>(`/bi-assistant/bills/${billNo}`),
    enabled: !!billNo,
  });
}
