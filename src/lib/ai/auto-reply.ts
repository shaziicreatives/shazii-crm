import { supabaseAdmin } from './admin-client'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt } from './defaults'
import { buildHandoffSummary } from './handoff'
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import { guardUnverifiedAppointmentClaims } from './booking-safety'
import { generateClinicAwareReply } from './clinic-booking-tools'
import type { ChatMessage } from './types'
import {
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send'
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /** Meta's wamid of the customer message we're replying to. When set,
   *  a typing indicator (which also marks it read) is shown while the
   *  reply is generated. Optional so older callers keep working. */
  inboundMessageId?: string
  /** True when this inbound turn originated from a WhatsApp audio message. */
  isVoiceNote?: boolean
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached (then a human handoff is triggered)
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<void> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
    isVoiceNote,
  } = args

  try {
    const db = supabaseAdmin()

    const config = await loadAiConfig(db, accountId)
    if (!config || !config.autoReplyEnabled) return

    // Deterministic, user-configured responders win over the LLM — the
    // caller already excludes messages a Flow consumed. Message-level
    // automations (`new_message_received` / `keyword_match`) are
    // dispatched independently for this same inbound and may send their
    // own reply, so if the account has any active one we stand down to
    // avoid double-texting the customer. (Relationship triggers like
    // `first_inbound_message` don't count — they're not per-message
    // auto-responders.)
    const { data: autoResponders } = await db
      .from('automations')
      .select('id')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .in('trigger_type', ['new_message_received', 'keyword_match'])
      .limit(1)
    if (autoResponders && autoResponders.length > 0) return

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count')
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr || !conv) return
    if (conv.assigned_agent_id) return // a human owns this thread
    if (conv.ai_autoreply_disabled) return // handed off / turned off here
    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound).

    const messages = await buildConversationContext(db, conversationId)
    if (messages.length === 0) return

    // Never let the language model invent an answer when transcription
    // failed. Send an honest, short retry request instead.
    const latestInboundText = latestUserMessage(messages)
    if (
      isVoiceNote &&
      /customer sent a voice message, but it could not be transcribed/i.test(latestInboundText)
    ) {
      console.warn('[ai auto-reply] voice note has no transcript; asking customer to resend')
      try {
        await engineSendText({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          text: 'Maaf kijiye, aapka message poora samajh nahi aa saka. Zara ek baar phir bhej dein?',
          aiGenerated: true,
        })
      } catch (sendError) {
        console.error('[ai auto-reply] voice transcription fallback send failed:', sendError)
      }
      return
    }

    // The reply cap is a safety ceiling, not a silent stop. When reached,
    // pause the bot and alert the team so the customer is not abandoned.
    if ((conv.ai_reply_count ?? 0) >= config.autoReplyMaxPerConversation) {
      await handoffToHuman(db, {
        accountId,
        conversationId,
        messages,
        replyCount: conv.ai_reply_count ?? 0,
        handoffAgentId: config.handoffAgentId,
        reason: 'The AI reply limit was reached; a human should take over.',
      })
      return
    }

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads (a
    // marketing blast landing 200 replies at once) so we never run the
    // owner's key past the provider's rate limit. Over the limit → skip
    // the auto-reply; the inbound still sits in the inbox for a human.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — handing this conversation to a human.`,
      )
      await handoffToHuman(db, {
        accountId,
        conversationId,
        messages,
        replyCount: conv.ai_reply_count ?? 0,
        handoffAgentId: config.handoffAgentId,
        reason: 'The AI service is temporarily rate-limited; a human should take over.',
      })
      return
    }

    // Every gate has passed — we're committed to attempting a reply, so
    // show the customer "typing…" (and mark their message read) while the
    // retrieval + LLM round trips run. Meta clears the indicator after
    // 25 s or when our reply lands, whichever is first, so there's
    // nothing to undo on the handoff / no-text path. Strictly
    // best-effort: a failed indicator must never cost us the reply.
    if (inboundMessageId) {
      await showTypingIndicator(db, accountId, inboundMessageId)
    }

    // Asking for a person, or a complaint, goes straight to the team.
    if (wantsHuman(latestInboundText)) {
      await sendHandoffNotice(accountId, configOwnerUserId, conversationId, contactId, latestInboundText)
      await handoffToHuman(db, {
        accountId,
        conversationId,
        messages,
        replyCount: conv.ai_reply_count ?? 0,
        handoffAgentId: config.handoffAgentId,
        reason: 'The customer needs a person.',
      })
      return
    }

    // Ground the reply in the account's knowledge base (best-effort).
    const knowledge = await retrieveKnowledge(
      db,
      accountId,
      config,
      latestUserMessage(messages),
    )

    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
    })

    let generated: Awaited<ReturnType<typeof generateReply>>
    let bookingCreated = false
    let verifiedAvailability: { date: string; hours: number[] }[] | undefined
    let savedStatus: 'pending' | 'confirmed' | undefined
    let problem: string | undefined
    try {
      const clinicReply = await generateClinicAwareReply({
        config,
        systemPrompt,
        messages,
        context: {
          db,
          accountId,
          contactId,
          inboundMessageId,
          messages,
        },
      })
      generated = clinicReply.result
      bookingCreated = clinicReply.bookingCreated
      verifiedAvailability = clinicReply.verifiedAvailability
      savedStatus = clinicReply.bookingStatus
      problem = clinicReply.problem
    } catch (err) {
      console.error('[ai auto-reply] model generation failed; handing off to a human:', err)
      await handoffToHuman(db, {
        accountId,
        conversationId,
        messages,
        replyCount: conv.ai_reply_count ?? 0,
        handoffAgentId: config.handoffAgentId,
        reason: `AI error: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}. A human should take over.`,
      })
      return
    }
    let { text, handoff, usage } = generated

    // A voice transcript is already plain text in the conversation context.
    // Some models still hallucinate that they cannot hear audio; detect and
    // retry with an explicit correction before anything reaches WhatsApp.
    const latestCustomerText = latestUserMessage(messages)
    const hasVoiceTranscript =
      Boolean(isVoiceNote) &&
      Boolean(latestCustomerText.trim()) &&
      !/customer sent a voice message, but it could not be transcribed/i.test(latestCustomerText)
    const claimsUnableToHear = (value: string) =>
      /(?:i\s+(?:cannot|can.t|can not)\s+(?:listen|hear)|i\s+(?:am|.m)\s+unable\s+to\s+(?:listen|hear)|main\s+(?:aapki?\s+)?(?:voice|awaaz|audio)\s*(?:note|message)?\s*(?:nahi|nahin|ni)\s*(?:sun|sun sakta|sun sakti)|voice\s+notes?\s+(?:nahi|nahin)\s+sun|please\s+(?:send|write|type).{0,40}(?:text|message))/i.test(value)

    if (!bookingCreated && hasVoiceTranscript && claimsUnableToHear(text)) {
      console.warn('[ai auto-reply] model denied voice-note access despite an available transcript; retrying')
      try {
        const retry = await generateReply({
          config,
          systemPrompt: systemPrompt +
            '\n\nCRITICAL CORRECTION: The latest customer voice note has ALREADY been transcribed. Its exact transcript is present as the latest user message. You can read it. Never claim you cannot listen, hear, or understand voice notes, and never ask the customer to type it again. Answer the actual transcript directly in the same language as the customer, briefly.',
          messages,
        })
        text = retry.text
        handoff = retry.handoff
        usage = retry.usage
      } catch (retryError) {
        console.error('[ai auto-reply] voice-note correction retry failed:', retryError)
      }

      if (claimsUnableToHear(text)) {
        const hasUrduScript = /[\u0600-\u06FF]/.test(latestCustomerText)
        const looksRomanUrdu = /\b(?:aap|hai|hain|kya|mujhe|mera|meri|karna|chahiye|kaise|nahi|nahin|sakta|sakti)\b/i.test(latestCustomerText)
        text = hasUrduScript
          ? 'آپ کی وائس نوٹ کا متن موصول ہو گیا ہے۔ میں اسی کے مطابق مدد کرتا ہوں۔'
          : looksRomanUrdu
            ? 'Aapki voice note ka message mil gaya hai. Main usi ke mutabiq madad karta hoon.'
            : 'I received your voice note transcript and will respond to its message.'
        handoff = false
      }
    }

    text = guardUnverifiedAppointmentClaims(
      text,
      savedStatus ?? (bookingCreated ? 'pending' : 'unverified'),
      latestCustomerText,
      verifiedAvailability,
    )

    // Record token spend on the account's BYO key. Fire-and-forget so it
    // never adds latency to the customer-facing send: `logAiUsage`
    // swallows its own errors, so the floating promise can't reject.
    // Logged regardless of handoff — the provider call happened either
    // way.
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
    })

    if (handoff || !text) {
      // Never leave the customer in silence while a person is called.
      if (text) {
        await engineSendText({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          text,
          aiGenerated: true,
        }).catch((sendError) => console.error('[ai auto-reply] handoff message failed:', sendError))
      } else {
        await sendHandoffNotice(accountId, configOwnerUserId, conversationId, contactId, latestCustomerText)
      }
      await handoffToHuman(db, {
        accountId,
        conversationId,
        messages,
        replyCount: conv.ai_reply_count ?? 0,
        handoffAgentId: config.handoffAgentId,
        reason: problem,
      })
      return
    }

    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      return
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap. If
    // another inbound just took the last slot, `claimed` is false and we
    // skip the send. (We consume a slot slightly before the send lands —
    // fail-safe: under-reply rather than over-reply.)
    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      },
    )
    if (claimErr) {
      // A real error here (vs. losing the cap race) is almost always a
      // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by the
      // service role, or the migration not applied. Log it loudly: a
      // silent return makes "auto-reply never fires" undiagnosable.
      console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
      return
    }
    if (claimed !== true) {
      // A human may have taken over between the initial read and this
      // atomic claim. Re-read before escalating so we never steal a thread.
      const { data: latestConv, error: latestConvError } = await db
        .from('conversations')
        .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count')
        .eq('id', conversationId)
        .maybeSingle()
      if (latestConvError) {
        console.error('[ai auto-reply] could not verify conversation after a lost reply-slot claim:', latestConvError)
        return
      }
      if (!latestConv || latestConv.assigned_agent_id || latestConv.ai_autoreply_disabled) return

      await handoffToHuman(db, {
        accountId,
        conversationId,
        messages,
        replyCount: latestConv.ai_reply_count ?? conv.ai_reply_count ?? 0,
        handoffAgentId: config.handoffAgentId,
        reason: 'The AI reply limit was reached; a human should take over.',
      })
      return
    }

    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text,
      aiGenerated: true,
    })
  } catch (err) {
    // Cloudflare's structured logger can reduce Error objects to their
    // minified stack only. Emit the actionable fields explicitly; never
    // include the access token or request Authorization header.
    const e = err as Error & {
      code?: number | string | null
      subcode?: number | null
      httpStatus?: number | null
      details?: string | null
      fbtraceId?: string | null
    }
    const diagnostic = {
      name: e?.name ?? 'UnknownError',
      message: e?.message ?? String(err),
      code: e?.code ?? null,
      subcode: e?.subcode ?? null,
      httpStatus: e?.httpStatus ?? null,
      details: e?.details ?? null,
      fbtraceId: e?.fbtraceId ?? null,
    }
    console.error('[ai auto-reply] dispatch failed:', JSON.stringify(diagnostic))
  }
}


const WANTS_HUMAN =
  /\b(?:human|real person|insaan|insan|staff|receptionist|manager|complaint|shikayat|emergency|urgent)\b|(?:doctor|kisi)\s+se\s+baat|call\s+(?:me|karein|karo)|شکایت|انسان|عملے|ایمرجنسی|کسی سے بات/iu

function wantsHuman(text: string): boolean {
  return WANTS_HUMAN.test(text)
}

async function sendHandoffNotice(
  accountId: string,
  userId: string,
  conversationId: string,
  contactId: string,
  customerText: string,
): Promise<void> {
  const text = /[\u0600-\u06FF]/u.test(customerText)
    ? 'آپ کا پیغام کلینک ٹیم کو بھیج دیا گیا ہے، وہ جلد جواب دیں گے۔'
    : 'Aapka message clinic team ko bhej diya gaya hai, woh jald jawab denge.'
  try {
    await engineSendText({ accountId, userId, conversationId, contactId, text, aiGenerated: true })
  } catch (error) {
    console.error('[ai auto-reply] handoff message failed:', error)
  }
}

/**
 * Pause one conversation and notify the workspace when the AI cannot
 * safely continue, reaches a safety limit, or its provider is unavailable.
 */
async function handoffToHuman(
  db: ReturnType<typeof supabaseAdmin>,
  args: {
    accountId: string
    conversationId: string
    messages: ChatMessage[]
    replyCount: number
    handoffAgentId: string | null
    reason?: string
  },
): Promise<void> {
  const baseSummary = buildHandoffSummary({
    messages: args.messages,
    replyCount: args.replyCount,
  })
  // The reason goes first so the inbox banner shows it.
  const summary = args.reason ? `${args.reason} ${baseSummary}` : baseSummary
  const update: Record<string, unknown> = {
    ai_autoreply_disabled: true,
    ai_handoff_summary: summary,
  }
  if (args.handoffAgentId) update.assigned_agent_id = args.handoffAgentId

  const { error: updateError } = await db
    .from('conversations')
    .update(update)
    .eq('id', args.conversationId)
    .is('assigned_agent_id', null)

  if (updateError) {
    console.error('[ai auto-reply] could not pause conversation for human handoff:', updateError)
    return
  }

  const { error: notifyError } = await db.rpc('notify_ai_handoff', {
    p_conversation_id: args.conversationId,
    p_account_id: args.accountId,
    p_summary: summary,
  })
  if (notifyError) {
    console.error('[ai auto-reply] could not create human-required notifications:', notifyError)
  }
}

async function hasNewerInbound(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  return data[0].message_id !== inboundMessageId
}

/**
 * Best-effort "typing…" for the inbound we're about to answer. Swallows
 * every failure (no WhatsApp config, bad token, Meta 4xx) with a warning
 * — the indicator is cosmetic, the reply is not.
 */
async function showTypingIndicator(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  inboundMessageId: string,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
      db,
      accountId,
    )
    await sendTypingIndicator({
      phoneNumberId,
      accessToken,
      messageId: inboundMessageId,
    })
  } catch (err) {
    const e = err as Error & { code?: number | string | null; subcode?: number | null; httpStatus?: number | null; details?: string | null; fbtraceId?: string | null }
    console.warn('[ai auto-reply] typing indicator failed (continuing):', JSON.stringify({
      name: e?.name ?? 'UnknownError',
      message: e?.message ?? String(err),
      code: e?.code ?? null,
      subcode: e?.subcode ?? null,
      httpStatus: e?.httpStatus ?? null,
      details: e?.details ?? null,
      fbtraceId: e?.fbtraceId ?? null,
    }))
  }
}
