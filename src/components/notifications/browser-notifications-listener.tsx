"use client";

import { useRouter } from "next/navigation";
import { useBrowserNotifications } from "@/hooks/use-browser-notifications";
import { conversationHref } from "@/lib/notifications/browser-notify";

/**
 * Mount ONCE per signed-in dashboard tab (the dashboard shell, below the
 * auth gate). Plays message sounds and the hand-over siren on every page.
 */
export function BrowserNotificationsListener() {
  const { waiting, soundBlocked, attend } = useBrowserNotifications();
  const router = useRouter();
  const first = waiting[0];

  return (
    <div className="fixed inset-x-3 bottom-3 z-50 flex flex-col gap-2">
      {soundBlocked && (
        // Any tap unlocks sound; this just asks for one.
        <button
          type="button"
          className="rounded-lg bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground shadow-lg"
        >
          🔔 Alarm aur message ki awaz ON karne ke liye yahan tap karein
        </button>
      )}
      {first && (
        <div className="rounded-lg bg-destructive p-3 text-sm text-white shadow-lg" role="alert">
          <p className="font-semibold">
            🚨 Human chahiye ({waiting.length} chat{waiting.length > 1 ? "s" : ""})
          </p>
          <p className="mt-1 line-clamp-2 text-xs">{first.reason}</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="rounded-md bg-white px-3 py-2 font-semibold text-black"
              onClick={() => {
                attend(first.id);
                router.push(conversationHref(first.id));
              }}
            >
              Chat kholein
            </button>
            <button
              type="button"
              className="rounded-md border border-white px-3 py-2"
              onClick={() => attend()}
            >
              Alarm band karein
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
