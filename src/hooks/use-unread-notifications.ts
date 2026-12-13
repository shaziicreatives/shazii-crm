"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";

/** Poll the unread notification count for the current account. */
export function useUnreadNotifications(): number {
  const { accountId } = useAuth();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!accountId) {
      setCount(0);
      return;
    }
    const supabase = createClient();
    let cancelled = false;
    let inFlight = false;

    const loadCount = async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      try {
        const { count: unreadCount, error } = await supabase
          .from("notifications")
          .select("*", { count: "exact", head: true })
          .eq("account_id", accountId)
          .is("read_at", null);
        if (!cancelled && !error) setCount(unreadCount ?? 0);
      } finally {
        inFlight = false;
      }
    };

    void loadCount();
    const interval = setInterval(() => void loadCount(), 10_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [accountId]);

  return accountId ? count : 0;
}
