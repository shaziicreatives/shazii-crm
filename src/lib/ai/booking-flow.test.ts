import { describe, expect, it, vi } from 'vitest';
import { parseDate, parseHour, runBookingFlow, type BookingFlowDeps } from './booking-flow';
import { guardUnverifiedAppointmentClaims } from './booking-safety';
import { hasExplicitBookingConfirmation } from './clinic-booking-tools';
import type { ChatMessage } from './types';

const NOW = new Date('2026-12-25T05:00:00Z'); // Friday, Karachi

function deps() {
  const book = vi.fn(async () => ({ result: { ok: true }, bookingCreated: true }));
  const d: BookingFlowDeps = {
    now: NOW,
    book,
    isAffirmative: (t) => /^(?:haan|hn g|ji|جی ہاں|yes)$/i.test(t.trim()),
    post: async (b) =>
      b.action === 'doctors'
        ? { ok: true, doctors: [{ id: 1, name: 'Dr. Ayesha Malik' }] }
        : { ok: true, available_slots: [11, 17, 19] },
  };
  return { d, book };
}

async function chat(lines: string[]) {
  const { d, book } = deps();
  const messages: ChatMessage[] = [];
  const replies: string[] = [];
  for (const line of lines) {
    messages.push({ role: 'user', content: line });
    const r = await runBookingFlow(messages, d);
    replies.push(r?.text ?? '');
    messages.push({ role: 'assistant', content: r?.text ?? 'model reply' });
  }
  return { replies, book, messages };
}

describe('booking flow', () => {
  it('reads days and times the way people write them', () => {
    expect(parseDate('kal', NOW)).toBe('2026-12-26');
    expect(parseHour('saat baje')).toBe(19);
    expect(parseHour('شام سات بجے')).toBe(19);
    expect(parseHour('7 pm')).toBe(19);
    expect(parseHour('shaam 5')).toBe(17);
    expect(parseHour('hello')).toBeUndefined();
  });

  it('goes from request to a pending booking', async () => {
    const { replies, book } = await chat([
      'mujhe appointment book karni hai',
      'kal',
      '7 pm',
      'hn g',
    ]);
    expect(replies[0]).toContain('Kis din');
    expect(replies[1]).toContain('11:00, 17:00, 19:00');
    expect(replies[2]).toContain('2026-12-26 ko 19:00');
    expect(replies[2]).toContain('request submit kar doon');
    expect(replies[3]).toContain('pending');
    expect(book).toHaveBeenCalledWith({ doctor_id: 1, date: '2026-12-26', time: 19, treatment: 'consultation' });
  });

  it('asks for confirmation in a form the booking guard accepts', async () => {
    const { messages } = await chat(['kal 7 pm microneedling appointment chahiye']);
    expect(
      hasExplicitBookingConfirmation([...messages, { role: 'user', content: 'hn g' }], '2026-12-26', 19)
    ).toBe(true);
  });

  it('offers other times when taken, and never books on "nahi"', async () => {
    const { replies, book } = await chat(['kal 3 pm appointment', '5 baje', 'nahi']);
    expect(replies[0]).toContain('15:00 free nahi');
    expect(replies[1]).toContain('17:00');
    expect(replies[2]).toContain('booking nahi ki');
    expect(book).not.toHaveBeenCalled();
  });

  it('leaves other questions to the model', async () => {
    expect((await chat(['hydrafacial ki price kya hai'])).replies[0]).toBe('');
    expect((await chat(['appointment cancel karni hai'])).replies[0]).toBe('');
  });
});

describe('replies survive the appointment-claim guard', () => {
  it('keeps every step unchanged in all languages', async () => {
    for (const lines of [
      ['mujhe appointment book karni hai', 'kal', '7 pm', 'haan'],
      ['I want to book an appointment tomorrow', '7 pm', 'yes'],
      ['کل کی اپائنٹمنٹ چاہیے', 'سات بجے', 'جی ہاں'],
    ]) {
      const { d } = deps();
      const messages: ChatMessage[] = [];
      for (const line of lines) {
        messages.push({ role: 'user', content: line });
        const r = (await runBookingFlow(messages, d))!;
        const guarded = guardUnverifiedAppointmentClaims(
          r.text,
          r.bookingCreated ? 'pending' : 'unverified',
          line,
          r.verified
        );
        expect(guarded).toBe(r.text);
        messages.push({ role: 'assistant', content: r.text });
      }
    }
  });
});
