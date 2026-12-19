import { describe, expect, it } from 'vitest'
import {
  AI_PROVIDER_DEFAULT_MODEL,
  DEFAULT_AUTO_REPLY_MAX_PER_CONVERSATION,
  HANDOFF_SENTINEL,
  buildSystemPrompt,
} from './defaults'

describe('AI assistant defaults', () => {
  it('uses the currently configured Cloudflare Workers AI model as its default', () => {
    expect(AI_PROVIDER_DEFAULT_MODEL.cloudflare_workers_ai).toBe(
      '@cf/google/gemma-4-26b-a4b-it',
    )
  })

  it('allows a useful conversation before the safety cap triggers handoff', () => {
    expect(DEFAULT_AUTO_REPLY_MAX_PER_CONVERSATION).toBe(15)
  })

  it('keeps ordinary questions in the conversation and reserves handoff for explicit escalation or safety', () => {
    const prompt = buildSystemPrompt({ userPrompt: null, mode: 'auto_reply' })
    expect(prompt).toContain(HANDOFF_SENTINEL)
    expect(prompt).toContain('Do NOT hand off or pause just because a request is unfamiliar')
    expect(prompt).toContain('Use exactly [[HANDOFF]] only when the customer explicitly asks for a human')
    expect(prompt).not.toContain('three unsuccessful back-and-forth attempts')
  })
})
