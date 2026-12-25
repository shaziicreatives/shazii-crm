"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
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

/** Loud two-note chime for a new customer message. */
function playMessageChime(): void {
  const context = audioContext;
  if (!context || context.state !== "running") return;
  [880, 1320].forEach((frequency, i) => {
    const at = context.currentTime + i * 0.18;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "triangle";
    oscillator.frequency.setValueAtTime(frequency, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.8, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.25);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.27);
  });
  navigator.vibrate?.(200);
}

/**
 * Ambulance-style wail. It loops inside the audio engine, so a background
 * tab cannot slow it down the way it slows timers.
 */
function createSiren(context: AudioContext): AudioBufferSourceNode {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, rate * 2, rate);
  const data = buffer.getChannelData(0);
  let phase = 0;
  for (let i = 0; i < data.length; i++) {
    // Sweep 650 Hz -> 1450 Hz -> 650 Hz.
    const position = i / data.length;
    const rise = position < 0.5 ? position * 2 : 2 - position * 2;
    phase += (2 * Math.PI * (650 + 800 * rise)) / rate;
    data[i] = Math.sin(phase) >= 0 ? 0.7 : -0.7;
  }
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.connect(context.destination);
  source.start();
  return source;
}

/** Ticks from a worker keep polling on time while the tab is in the background. */
function everyFiveSeconds(tick: () => void): () => void {
  try {
    const worker = new Worker(
      URL.createObjectURL(
        new Blob(["setInterval(()=>postMessage(1),5000)"], { type: "text/javascript" }),
      ),
    );
    worker.onmessage = tick;
    return () => worker.terminate();
  } catch {
    const interval = setInterval(tick, 5_000);
    return () => clearInterval(interval);
  }
}

export interface HandoffAlarm {
  waiting: Array<{ id: string; reason: string }>;
  soundBlocked: boolean;
  attend: (id?: string) => void;
}

const ATTENDED_KEY = "crm_handoff_attended";

function readAttended(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(ATTENDED_KEY) || "[]"));
  } catch {
    return new Set();
  }
}

function writeAttended(ids: Set<string>): void {
  try {
    localStorage.setItem(ATTENDED_KEY, JSON.stringify([...ids].slice(-300)));
  } catch {
    // Storage blocked: the alarm simply returns after a reload.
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
export function useBrowserNotifications(): HandoffAlarm {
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

  const [waiting, setWaiting] = useState<HandoffAlarm["waiting"]>([]);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const sirenRef = useRef<AudioBufferSourceNode | null>(null);

  const attend = useCallback((id?: string) => {
    const attended = readAttended();
    setWaiting((list) => {
      for (const item of list) if (!id || item.id === id) attended.add(item.id);
      writeAttended(attended);
      return list.filter((item) => !attended.has(item.id));
    });
  }, []);

  useEffect(() => {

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
          if (row.sender_type === "customer") playMessageChime();
          // A person has replied, so that chat no longer needs the siren.
          if (row.sender_type === "agent") attend(row.conversation_id);
          if (!enabled || getNotificationPermission() !== "granted") continue;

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
    const stop = everyFiveSeconds(() => void poll());

    return () => {
      cancelled = true;
      stop();
    };
  }, [enabled, router, attend]);

  // Human handoffs are urgent CRM events. Alert while the dashboard is
  // open even if ordinary desktop message notifications are turned off.
  useEffect(() => {
    const events = ["pointerdown", "keydown", "touchend"] as const;
    events.forEach((e) => window.addEventListener(e, unlockAudio));
    return () => events.forEach((e) => window.removeEventListener(e, unlockAudio));
  }, []);

  useEffect(() => {
    if (!user?.id) return;
    const supabase = createClient();
    // Chats already announced with a toast.
    const announced = new Set<string>();
    let cancelled = false;

    const check = async () => {
      // Not filtered by updated_at, so it works without a database trigger.
      const { data, error } = await supabase
        .from("conversations")
        .select("id, ai_handoff_summary, last_message_at")
        .eq("ai_autoreply_disabled", true)
        .limit(500);
      if (cancelled || error) return;
      const open = (data ?? []).filter((row) => row.ai_handoff_summary);

      // Forget "attended" once the AI has the chat back, so it can ring again.
      const attended = readAttended();
      const openIds = new Set(open.map((row) => row.id));
      for (const id of attended) if (!openIds.has(id)) attended.delete(id);
      writeAttended(attended);
      for (const id of announced) if (!openIds.has(id)) announced.delete(id);

      // Old, abandoned hand-overs should not ring for ever.
      const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
      const ringing = open.filter(
        (row) =>
          !attended.has(row.id) &&
          (!row.last_message_at || Date.parse(row.last_message_at) > dayAgo),
      );
      setWaiting(
        ringing.map((row) => ({ id: row.id, reason: String(row.ai_handoff_summary).slice(0, 160) })),
      );

      for (const row of ringing) {
        if (announced.has(row.id)) continue;
        announced.add(row.id);
        if (enabled && getNotificationPermission() === "granted") {
          try {
            new Notification(tHandoff("humanRequiredTitle"), {
              body: tHandoff("humanRequiredBody"),
              tag: `human-required:${row.id}`,
              icon: "/icon",
            });
          } catch (err) {
            console.error("[handoff alert] browser notification failed:", err);
          }
        }
      }
    };

    void check();
    const stop = everyFiveSeconds(() => void check());
    return () => {
      cancelled = true;
      stop();
    };
  }, [user?.id, enabled, router, tHandoff]);

  // Siren on while anyone is waiting, off as soon as the list is empty.
  const ringing = waiting.length > 0;
  useEffect(() => {
    const sync = () => {
      const running = audioContext?.state === "running";
      setSoundBlocked(!running);
      if (ringing && running && !sirenRef.current && audioContext) {
        sirenRef.current = createSiren(audioContext);
        navigator.vibrate?.([400, 200, 400, 200, 400]);
      }
      if (!ringing && sirenRef.current) {
        sirenRef.current.stop();
        sirenRef.current = null;
      }
    };
    sync();
    const interval = setInterval(sync, 1_000);
    return () => clearInterval(interval);
  }, [ringing]);

  useEffect(() => () => sirenRef.current?.stop(), []);

  return { waiting, soundBlocked, attend };
}
