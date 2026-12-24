"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { fetchAiAccountStatus } from "@/lib/ai/account-status-cache";

interface Args {
  conversationId: string | undefined;
  disabled: boolean;
  assignedAgentId: string | null;
  onAssignChange: (assignedAgentId: string | null) => void;
  currentUserId?: string | null;
}

/** One source of truth for "is the AI handling this chat?". */
export function useThreadAi({
  conversationId,
  disabled,
  assignedAgentId,
  onAssignChange,
  currentUserId,
}: Args) {
  const t = useTranslations("Inbox.aiBanner");
  const { accountId } = useAuth();
  const [accountOn, setAccountOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(disabled);
  useEffect(() => setPaused(disabled), [conversationId, disabled]);

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    fetchAiAccountStatus(accountId).then((s) => alive && setAccountOn(s.autoReplyOn));
    return () => {
      alive = false;
    };
  }, [accountId]);

  // The bot stands down when paused here or when a human owns the chat.
  const active = accountOn === true && !paused && !assignedAgentId;

  const toggle = useCallback(async () => {
    if (!conversationId || busy) return;
    if (!accountOn) {
      toast.error(t("offInSettings"));
      return;
    }
    const pause = active;
    setBusy(true);
    try {
      const res = await fetch(`/api/ai/autoreply/${conversationId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: pause, assign_to_me: pause }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        toast.error(j?.error ?? t("updateError"));
        return;
      }
      setPaused(pause);
      if (!pause) onAssignChange(null);
      else if (currentUserId) onAssignChange(currentUserId);
      toast.success(pause ? t("tookOver") : t("resumed"));
    } catch {
      toast.error(t("networkError"));
    } finally {
      setBusy(false);
    }
  }, [conversationId, busy, accountOn, active, currentUserId, onAssignChange, t]);

  return { accountOn, active, busy, toggle };
}
