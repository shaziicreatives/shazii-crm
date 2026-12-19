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

  it('hands off immediately when it lacks reliable information and after repeated failed attempts', () => {
    const prompt = buildSystemPrompt({ userPrompt: null, mode: 'auto_reply' })
    expect(prompt).toContain(HANDOFF_SENTINEL)
    expect(prompt).toContain('three unsuccessful back-and-forth attempts')
    expect(prompt).toContain('Do not wait for three attempts when you already lack reliable information')
  })
})
