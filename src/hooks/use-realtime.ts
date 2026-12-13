"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { Message, Conversation } from "@/types";

interface RealtimeEvent<T> {
  eventType: "INSERT" | "UPDATE" | "DELETE";
  new: T;
  old: Partial<T>;
}

interface UseRealtimeOptions {
  channelName: string;
  onMessageEvent?: (event: RealtimeEvent<Message>) => void;
  onConversationEvent?: (event: RealtimeEvent<Conversation>) => void;
  enabled?: boolean;
}

/**
 * Neon-compatible live updates. The upstream app used Supabase Realtime;
 * this deployment polls Neon Data API because database change streams
 * have not been enabled. Messages are checked for inserts/status changes
 * and conversations for updated_at changes.
 */
export function useRealtime({
  channelName,
  onMessageEvent,
  onConversationEvent,
  enabled = true,
}: UseRealtimeOptions) {
  const [isConnected, setIsConnected] = useState(false);
  const onMessageRef = useRef(onMessageEvent);
  const onConversationRef = useRef(onConversationEvent);

  useEffect(() => {
    onMessageRef.current = onMessageEvent;
    onConversationRef.current = onConversationEvent;
  });

  useEffect(() => {
    if (!enabled) return;
    const supabase = createClient();
    let cancelled = false;
    let inFlight = false;
    const conversationSnapshot = new Map<string, Conversation>();
    const startupCutoff = Date.now() - 10_000;
    let conversationCursor = new Date(startupCutoff).toISOString();
    const messageSnapshot = new Map<string, Message>();

    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const cutoff = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        const [messagesResult, conversationsResult] = await Promise.all([
          supabase
            .from("messages")
            .select("*")
            .gte("created_at", cutoff)
            .order("created_at", { ascending: true })
            .limit(500),
          supabase
            .from("conversations")
            .select("*")
            .gt("updated_at", conversationCursor)
            .order("updated_at", { ascending: true })
            .limit(200),
        ]);

        if (cancelled) return;
        if (messagesResult.error || conversationsResult.error) {
          setIsConnected(false);
          return;
        }

        const messages = (messagesResult.data ?? []) as Message[];
        for (const message of messages) {
          const previous = messageSnapshot.get(message.id);
          if (!previous) {
            if (new Date(message.created_at ?? 0).getTime() >= startupCutoff) {
              onMessageRef.current?.({
                eventType: "INSERT",
                new: message,
                old: {},
              });
            }
          } else if (
            previous.status !== message.status ||
            previous.content_text !== message.content_text ||
            previous.media_url !== message.media_url ||
            previous.error_code !== message.error_code
          ) {
            onMessageRef.current?.({
              eventType: "UPDATE",
              new: message,
              old: previous,
            });
          }
          messageSnapshot.set(message.id, message);
        }

        const conversations = (conversationsResult.data ?? []) as Conversation[];
        for (const conversation of conversations) {
          const previous = conversationSnapshot.get(conversation.id);
          onConversationRef.current?.({
            eventType: previous ? "UPDATE" : "INSERT",
            new: conversation,
            old: previous ?? {},
          });
          conversationSnapshot.set(conversation.id, conversation);
          const updatedAt = (conversation as Conversation & { updated_at?: string }).updated_at;
          if (updatedAt && updatedAt > conversationCursor) conversationCursor = updatedAt;
        }

        const currentMessageIds = new Set(messages.map((message) => message.id));
        for (const id of messageSnapshot.keys()) {
          if (!currentMessageIds.has(id)) messageSnapshot.delete(id);
        }
        setIsConnected(true);
      } catch (error) {
        console.error(`[useRealtime:${channelName}] polling failed:`, error);
        setIsConnected(false);
      } finally {
        inFlight = false;
      }
    };

    void poll();
    const interval = setInterval(() => void poll(), 5_000);

    return () => {
      cancelled = true;
      clearInterval(interval);
      setIsConnected(false);
    };
  }, [channelName, enabled]);

  const unsubscribe = useCallback(() => {
    setIsConnected(false);
  }, []);

  return { isConnected, unsubscribe };
}
