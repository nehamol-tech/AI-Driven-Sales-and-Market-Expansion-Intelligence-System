"use client";

import { useQuery } from "@tanstack/react-query";
import type { AIStatusDTO } from "@ai-sales/shared";
import { apiGet } from "@/lib/api-client";

/** Whether a real AI model is connected. Changes only when the server's configuration does. */
export function useAIStatus(enabled = true) {
  return useQuery({
    queryKey: ["ai-status"],
    queryFn: () => apiGet<AIStatusDTO>("/ai/status"),
    enabled,
    staleTime: 5 * 60_000,
  });
}
