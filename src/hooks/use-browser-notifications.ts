"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { createClient } from "@/lib/supabase/client";
import type { Message, Notification as CrmNotification } from "@/types";
import {
  DEFAULT_NOTIFICATION_LABELS,
  buildNotificationContent,
  conversationHref,
  getNotificationPermission,
  pickContactDisplayName,
  readBrowserNotifyPref,
  shouldNotifyForMessage,
  subscribeBrowserNotifyPref,
  viewedConversationFromLocation,
  type NotificationLabels,
} from "@/lib/notifications/browser-notify";

function playHandoffBeep(): void {
  if (typeof window === "undefined" || !("AudioContext" in window)) return;
  try {
    const context = new window.AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(880, context.currentTime);
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.16, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.26);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.onended = () => { void context.close(); };
    const start = () => {
      oscillator.start(context.currentTime);
      oscillator.stop(context.currentTime + 0.27);
    };
    if (context.state === "suspended") {
      void context.resume().then(start).catch(() => { void context.close(); });
    } else {
      start();
    }
  } catch (error) {
    console.warn("[handoff alert] audio beep unavailable:", error);
  }
}

const serverSnapshot = () => false;

/**
 * The device-scoped "browser notifications" opt-in, kept in sync with
 * localStorage across this tab (settings toggle) and other tabs.
 */
export function useBrowserNotifyPref(): boolean {
  return useSyncExternalStore(
    subscribeBrowserNotifyPref,
    readBrowserNotifyPref,
    serverSnapshot,
  );
}

/**
 * Desktop notifications for new inbound customer messages. Mount ONCE
 * per signed-in dashboard tab (the dashboard shell does this via
 * <BrowserNotificationsListener />) so alerts fire on any page.
 *
 * Polls the Neon Data API for newly created `messages` rows. RLS scopes
 * results to the caller's account. A short startup cursor avoids replaying
 * the full message backlog when the dashboard opens.
 *
 * Fires only while a dashboard tab is open — there is no service worker
 * or Web Push here, so a closed browser stays quiet.
 */
export function useBrowserNotifications(): void {
  const enabled = useBrowserNotifyPref();
  const router = useRouter();
  const t = useTranslations("Settings.browserNotifications.labels");
  const tHandoff = useTranslations("Notifications");
  const { user } = useAuth();

  // Translated labels, read inside the async polling callback. Kept in
  // a ref (assigned in an effect, not during render) so a locale change
  // doesn't tear down and re-open the channel.
  const labelsRef = useRef<NotificationLabels>(DEFAULT_NOTIFICATION_LABELS);
  useEffect(() => {
    labelsRef.current = {
      fallbackTitle: t("fallbackTitle"),
      image: t("image"),
      audio: t("audio"),
      video: t("video"),
      document: t("document"),
      location: t("location"),
      template: t("template"),
    };
  });

  // Message ids already handled, for replay dedupe. Survives re-renders,
  // pruned by shouldNotifyForMessage.
  const seenRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!enabled) return;
    if (getNotificationPermission() === "unsupported") return;

    const supabase = createClient();
    let cancelled = false;

    const notify = async (msg: Message) => {
      // One small select to put the contact's name in the title. A
      // failure here just means the generic fallback title.
      const { data } = await supabase
        .from("conversations")
        .select("contact:contacts(name, wa_username, phone)")
        .eq("id", msg.conversation_id)
        .maybeSingle();
      if (cancelled) return;

      const contact = (data as {
        contact?: { name?: string | null; wa_username?: string | null; phone?: string | null } | null;
      } | null)?.contact;
      const { title, body } = buildNotificationContent(
        msg,
        pickContactDisplayName(contact),
        labelsRef.current,
      );

      try {
        const notification = new Notification(title, {
          body,
          // One alert per conversation: a second message from the same
          // customer replaces the first instead of stacking.
          tag: msg.conversation_id,
          icon: "/icon",
        });
        notification.onclick = () => {
          window.focus();
          router.push(conversationHref(msg.conversation_id));
          notification.close();
        };
      } catch (err) {
        // Some browsers throw from the constructor (e.g. Android Chrome
        // requires a service worker). Non-fatal.
        console.error("[useBrowserNotifications] failed to show:", err);
      }
    };

    let cursor = new Date(Date.now() - 2_000).toISOString();
    let inFlight = false;

    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const { data, error } = await supabase
          .from("messages")
          .select("*")
          .gt("created_at", cursor)
          .order("created_at", { ascending: true })
          .limit(100);

        if (error) {
          console.error("[useBrowserNotifications] poll failed:", error.message);
          return;
        }

        for (const row of (data ?? []) as Message[]) {
          if (row.created_at && row.created_at > cursor) cursor = row.created_at;
          if (getNotificationPermission() !== "granted") continue;

          const shouldNotify = shouldNotifyForMessage(row, {
            documentVisible: document.visibilityState === "visible",
            viewingConversationId: viewedConversationFromLocation(
              window.location.pathname,
              window.location.search,
            ),
            seen: seenRef.current,
          });
          if (shouldNotify) void notify(row);
        }
      } finally {
        inFlight = false;
      }
    };

    void poll();
    const interval = setInterval(() => void poll(), 5_000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [enabled, router]);

  // Human handoffs are urgent CRM events. Alert while the dashboard is
  // open even if ordinary desktop message notifications are turned off.
  useEffect(() => {
    if (!user?.id) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`human-required-alerts:${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          const row = payload.new as CrmNotification;
          if (row.type !== "human_required") return;

          playHandoffBeep();
          toast.warning(tHandoff("humanRequiredTitle"), {
            description: tHandoff("humanRequiredBody"),
          });

          if (enabled && getNotificationPermission() === "granted") {
            try {
              const alert = new Notification(tHandoff("humanRequiredTitle"), {
                body: tHandoff("humanRequiredBody"),
                tag: `human-required:${row.conversation_id || row.id}`,
                icon: "/icon",
              });
              alert.onclick = () => {
                window.focus();
                if (row.conversation_id) router.push(conversationHref(row.conversation_id));
                alert.close();
              };
            } catch (error) {
              console.error("[handoff alert] browser notification failed:", error);
            }
          }
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [user?.id, enabled, router, tHandoff]);
}
