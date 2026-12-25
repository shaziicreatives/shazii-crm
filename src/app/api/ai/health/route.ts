import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { checkClinicConnection } from '@/lib/ai/clinic-booking-tools'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'

/**
 * GET /api/ai/health  (admin+)
 *
 * Plain-text answer to "why is the bot not replying?", readable on a
 * phone. Shows no secrets.
 */
export async function GET(request?: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    // Quick mode for the dashboard warning bar: no model call, no chat data.
    if (request && new URL(request.url).searchParams.get('quick') === '1') {
      const problems: string[] = []
      const config = await loadAiConfig(supabase, accountId, { requireActive: false })
      if (!config?.isActive) problems.push('AI switch OFF hai.')
      else if (!config.autoReplyEnabled) problems.push('Auto reply OFF hai.')
      const clinic = await checkClinicConnection()
      if (!clinic.ok) problems.push(clinic.detail)
      return Response.json({ problems })
    }

    const limit = checkRateLimit(`ai-health:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const lines: string[] = ['AI HEALTH CHECK', '']
    const mark = (ok: boolean, label: string, detail: string) =>
      lines.push(`${ok ? '✅' : '❌'} ${label}: ${detail}`)

    let max = 0
    try {
      const config = await loadAiConfig(supabase, accountId, { requireActive: false })
      if (!config) {
        mark(false, 'AI settings', 'AI configure nahi hai.')
      } else {
        max = config.autoReplyMaxPerConversation
        mark(config.isActive, 'AI switch', config.isActive ? 'ON' : 'OFF (Settings mein ON karein)')
        mark(config.autoReplyEnabled, 'Auto reply', config.autoReplyEnabled ? `ON, har chat mein limit ${max}` : 'OFF (Settings mein ON karein)')
        try {
          await generateReply({
            config,
            systemPrompt: 'Reply with the single word OK.',
            messages: [{ role: 'user', content: 'OK?' }],
          })
          mark(true, 'AI model', `${config.model} jawab de raha hai.`)
        } catch (error) {
          mark(false, 'AI model', `${config.model}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    } catch (error) {
      mark(false, 'AI settings', error instanceof Error ? error.message : String(error))
    }

    const clinic = await checkClinicConnection()
    mark(clinic.ok, 'Clinic connection', clinic.detail)

    const { data: chats, error } = await supabase
      .from('conversations')
      .select('ai_autoreply_disabled, assigned_agent_id, ai_reply_count, ai_handoff_summary')
      .eq('account_id', accountId)
      .order('last_message_at', { ascending: false })
      .limit(3)
    if (error) mark(false, 'Chats', error.message)
    lines.push('', 'Aakhri 3 chats:')
    for (const [i, chat] of (chats ?? []).entries()) {
      const why = chat.ai_autoreply_disabled
        ? `AI paused. ${chat.ai_handoff_summary ?? ''}`
        : chat.assigned_agent_id
          ? 'Agent ko assigned hai, is liye AI chup hai.'
          : max && (chat.ai_reply_count ?? 0) >= max
            ? 'Reply limit poori ho gayi.'
            : 'AI ON hai.'
      mark(why === 'AI ON hai.', `Chat ${i + 1}`, `${why} (replies: ${chat.ai_reply_count ?? 0})`)
    }

    return new Response(lines.join('\n'), {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
