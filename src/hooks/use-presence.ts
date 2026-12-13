"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import {
  derivePresence,
  type PresenceRow,
  type PresenceStatus,
  type StoredPresence,
} from "@/lib/presence";

const RE_DERIVE_MS = 15_000;

type PresenceMap = Map<string, PresenceRow>;

interface UsePresenceResult {
  getPresence: (userId: string) => PresenceStatus;
  getRow: (userId: string) => PresenceRow | undefined;
  now: number;
}

/** Account-scoped presence snapshot refreshed from Neon every 15 seconds. */
export function usePresence(enabled = true): UsePresenceResult {
  const { accountId } = useAuth();
  const [rows, setRows] = useState<PresenceMap>(() => new Map());
  const [now, setNow] = useState(() => Date.now());
  const active = enabled && !!accountId;

  useEffect(() => {
    if (!active || !accountId) return;
    const supabase = createClient();
    let cancelled = false;
    let inFlight = false;

    const load = async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      try {
        const { data, error } = await supabase
          .from("member_presence")
          .select("user_id, status, last_seen_at")
          .eq("account_id", accountId);
        if (cancelled) return;
        if (error) {
          console.error("[usePresence] poll error:", error.message);
          return;
        }
        const next: PresenceMap = new Map();
        for (const row of data ?? []) {
          next.set(row.user_id as string, {
            status: row.status as StoredPresence,
            last_seen_at: row.last_seen_at as string,
          });
        }
        setRows(next);
        setNow(Date.now());
      } finally {
        inFlight = false;
      }
    };

    void load();
    const interval = setInterval(() => void load(), RE_DERIVE_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [active, accountId]);

  const getRow = useCallback(
    (userId: string): PresenceRow | undefined => rows.get(userId),
    [rows],
  );
  const getPresence = useCallback(
    (userId: string): PresenceStatus => {
      const row = rows.get(userId);
      return derivePresence(row?.status, row?.last_seen_at, now);
    },
    [rows, now],
  );

  return { getPresence, getRow, now };
}
