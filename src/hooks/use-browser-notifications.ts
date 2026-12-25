"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { createClient } from "@/lib/supabase/client";
import type { Message } from "@/types";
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

// Phones only allow sound after the page has been touched once, so one
// shared context is created and resumed on that first touch.
let audioContext: AudioContext | null = null;

function unlockAudio(): void {
  if (typeof window === "undefined" || !("AudioContext" in window)) return;
  try {
    audioContext ??= new window.AudioContext();
    if (audioContext.state === "suspended") void audioContext.resume();
  } catch (error) {
    console.warn("[handoff alert] audio unavailable:", error);
  }
}

function playHandoffBeep(): void {
  unlockAudio();
  const context = audioContext;
  if (!context) return;
  // Three clear beeps.
  for (const offset of [0, 0.45, 0.9]) {
    const at = context.currentTime + offset;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "square";
    oscillator.frequency.setValueAtTime(880, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.25, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.3);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.32);
  }
  navigator.vibrate?.([200, 100, 200]);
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
    const events = ["pointerdown", "keydown"] as const;
    events.forEach((e) => window.addEventListener(e, unlockAudio));
    return () => events.forEach((e) => window.removeEventListener(e, unlockAudio));
  }, []);

  useEffect(() => {
    if (!user?.id) return;
    const supabase = createClient();
    // The first look only records chats already waiting for a person.
    let first = true;
    // Chats already alerted; cleared when the chat goes back to the AI.
    const alerted = new Set<string>();
    let cancelled = false;

    const check = async () => {
      // Not filtered by updated_at, so it works without a database trigger.
      const { data, error } = await supabase
        .from("conversations")
        .select("id, ai_handoff_summary")
        .eq("ai_autoreply_disabled", true)
        .limit(500);
      if (cancelled || error) return;
      const waiting = (data ?? []).filter((row) => row.ai_handoff_summary);
      const ids = new Set(waiting.map((row) => row.id));
      for (const id of alerted) if (!ids.has(id)) alerted.delete(id);
      const fresh = waiting.filter((row) => !alerted.has(row.id));
      fresh.forEach((row) => alerted.add(row.id));
      if (first) {
        first = false;
        return;
      }
      for (const row of fresh) {
        playHandoffBeep();
        toast.warning(tHandoff("humanRequiredTitle"), {
          description: String(row.ai_handoff_summary).slice(0, 160),
          duration: 30_000,
          action: {
            label: "Open",
            onClick: () => router.push(conversationHref(row.id)),
          },
        });
        if (enabled && getNotificationPermission() === "granted") {
          try {
            new Notification(tHandoff("humanRequiredTitle"), {
              body: tHandoff("humanRequiredBody"),
              tag: `human-required:${row.id}`,
              icon: "/icon",
            });
          } catch (error) {
            console.error("[handoff alert] browser notification failed:", error);
          }
        }
      }
    };

    void check();
    const interval = setInterval(() => void check(), 5_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [user?.id, enabled, router, tHandoff]);
}
