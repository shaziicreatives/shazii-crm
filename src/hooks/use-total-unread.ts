"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { fetchAllPages } from "@/lib/supabase/paged-query";

/** Poll the account-scoped number of conversations with unread messages. */
export function useTotalUnread(): number {
  const [total, setTotal] = useState(0);

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    let inFlight = false;

    const load = async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      try {
        const rows = await fetchAllPages<{ id: string }>((from, to) =>
          supabase
            .from("conversations")
            .select("id")
            .gt("unread_count", 0)
            .order("id")
            .range(from, to),
        );
        if (!cancelled) setTotal(rows.length);
      } catch (error) {
        console.error("[useTotalUnread] poll failed:", error);
      } finally {
        inFlight = false;
      }
    };

    void load();
    const interval = setInterval(() => void load(), 10_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  return total;
}
