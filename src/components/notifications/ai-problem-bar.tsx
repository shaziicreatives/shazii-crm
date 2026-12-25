"use client";

import { useEffect, useState } from "react";

/** Red bar when the bot cannot work, so nobody has to go looking. */
export function AiProblemBar() {
  const [problems, setProblems] = useState<string[]>([]);

  useEffect(() => {
    let alive = true;
    const check = async () => {
      try {
        const res = await fetch("/api/ai/health?quick=1", { cache: "no-store" });
        if (!res.ok) return; // not an admin, or signed out
        const data = await res.json();
        if (alive) setProblems(Array.isArray(data.problems) ? data.problems : []);
      } catch {
        // Offline: keep whatever is shown.
      }
    };
    void check();
    const interval = setInterval(() => void check(), 120_000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, []);

  if (problems.length === 0) return null;
  return (
    <a
      href="/api/ai/health"
      className="block bg-destructive px-3 py-2 text-xs font-medium text-white"
    >
      ⚠️ AI masla: {problems.join(" ")} (details ke liye tap karein)
    </a>
  );
}
