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
    getCustomerName: async () => 'Awaiz Shah',
    post: async () => ({ ok: true, available_slots: [11, 17, 19] }),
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
    expect(parseHour('1 baje')).toBe(13);
    expect(parseHour('5 baje')).toBe(17);
    expect(parseHour('hello')).toBeUndefined();
  });

  it('submits a pending booking as soon as the customer selects an available time', async () => {
    const { replies, book } = await chat([
      'mujhe appointment book karni hai',
      'kal',
      '7 pm',
    ]);
    expect(replies[0]).toContain('Kis din');
    expect(replies[1]).toContain('11:00, 17:00, 19:00');
    expect(replies[2]).toContain('pending');
    expect(replies.join(' ')).not.toMatch(/\bDr\b|doctor/i);
    expect(book).toHaveBeenCalledWith({
      date: '2026-12-26',
      time: 19,
      treatment: 'consultation',
      name: 'Awaiz Shah',
    });
  });

  it('keeps the legacy explicit-confirmation parser safe', () => {
    const messages: ChatMessage[] = [
      { role: 'assistant', content: '2026-12-26 ko 19:00 ki appointment request submit kar doon?' },
      { role: 'user', content: 'hn g' },
    ];
    expect(hasExplicitBookingConfirmation(messages, '2026-12-26', 19)).toBe(true);
  });

  it('asks for a name only when the CRM contact has no saved name', async () => {
    const { d, book } = deps();
    d.getCustomerName = async () => null;
    d.post = async () => ({ ok: true, available_slots: [11, 13, 17, 19] });
    const messages: ChatMessage[] = [
      { role: 'user', content: 'kal 1 baje microneedling appointment book kar do' },
    ];
    const first = await runBookingFlow(messages, d);
    expect(first?.text).toContain('apna poora naam');
    messages.push({ role: 'assistant', content: first!.text });
    messages.push({ role: 'user', content: 'hn g' });
    const acknowledgement = await runBookingFlow(messages, d);
    expect(acknowledgement?.text).toContain('apna poora naam');
    expect(book).not.toHaveBeenCalled();

    messages.push({ role: 'assistant', content: acknowledgement!.text });
    messages.push({ role: 'user', content: 'Awaiz Shah' });
    const second = await runBookingFlow(messages, d);
    expect(second?.bookingCreated).toBe(true);
    expect(second?.text).toContain('Aapki appointment request submit ho gayi hai');
    expect(book).toHaveBeenCalledWith({
      date: '2026-12-26',
      time: 13,
      treatment: 'microneedling',
      name: 'Awaiz Shah',
    });
  });

  it('uses the latest Roman Urdu message even when earlier turns were Urdu script', async () => {
    const { d } = deps();
    const r = await runBookingFlow([
      { role: 'user', content: 'کل اپائنٹمنٹ چاہیے' },
      { role: 'assistant', content: 'کس دن کی اپائنٹمنٹ چاہیے؟' },
      { role: 'user', content: 'mujhe appointment book karni hai' },
    ], d);
    expect(r?.text).toMatch(/Kis din|slots free hain|Kaunsa time rakhun/);
    expect(r?.text).not.toMatch(/[\u0600-\u06FF]/);
  });

  it('always replies in Roman Urdu rather than Urdu script when the customer writes Urdu script', async () => {
    const { d } = deps();
    const r = await runBookingFlow([{ role: 'user', content: 'کل کی اپائنٹمنٹ چاہیے' }], d);
    expect(r?.text).toContain('2026-12-26 ko ye slots free hain');
    expect(r?.text).toContain('Kaunsa time rakhun?');
    expect(r?.text).not.toMatch(/[\u0600-\u06FF]/);
  });

  it('does not mistake an English appointment request for Roman Urdu', async () => {
    const { d } = deps();
    const r = await runBookingFlow([
      { role: 'user', content: 'I want to book an appointment tomorrow' },
    ], d);
    expect(r?.text).toContain('Free slots on 2026-12-26');
    expect(r?.text).toContain('Which time should I book?');
  });

  it('offers alternatives when the requested time is taken, then books the selected free time', async () => {
    const { replies, book } = await chat(['kal 3 pm appointment', '5 baje']);
    expect(replies[0]).toContain('15:00 free nahi');
    expect(replies[1]).toContain('pending');
    expect(book).toHaveBeenCalledWith({
      date: '2026-12-26',
      time: 17,
      treatment: 'consultation',
      name: 'Awaiz Shah',
    });
  });

  it('leaves other questions to the model', async () => {
    expect((await chat(['hydrafacial ki price kya hai'])).replies[0]).toBe('');
    expect((await chat(['appointment cancel karni hai'])).replies[0]).toBe('');
  });
});

describe('replies survive the appointment-claim guard', () => {
  it('keeps every step unchanged in all languages', async () => {
    for (const lines of [
      ['mujhe appointment book karni hai', 'kal', '7 pm'],
      ['I want to book an appointment tomorrow', '7 pm'],
      ['کل کی اپائنٹمنٹ چاہیے', 'سات بجے'],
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

describe('written dates and chat memory', () => {
  const now = new Date('2026-12-25T19:16:00Z'); // 26 Dec 00:16 in Karachi

  it('reads the dates customers actually type', () => {
    for (const text of ['26 December', '26 دسمبر', '۲۶ دسمبر', 'December 26', '26th dec', '26/12', '26 tareekh'])
      expect(parseDate(text, now), text).toBe('2026-12-26');
    expect(parseDate('2 January', now)).toBe('2027-01-02');
    expect(parseHour('26 دسمبر کی 1 بجے')).toBe(13);
    expect(parseHour('26 December')).toBeUndefined();
  });

  it('books after a date follows a question the model asked', async () => {
    const book = vi.fn(async () => ({ result: { ok: true }, bookingCreated: true }));
    const r = await runBookingFlow(
      [
        { role: 'user', content: 'میری اپوائنٹمنٹ بک کر دیں 1 بجے کی' },
        { role: 'assistant', content: 'Please specify the date you want the appointment for.' },
        { role: 'user', content: '26 دسمبر' },
      ],
      {
        now,
        book,
        isAffirmative: () => false,
        getCustomerName: async () => 'Ali',
        post: async () => ({ ok: true, available_slots: [13, 17] }),
      }
    );
    expect(book).toHaveBeenCalledWith(expect.objectContaining({ date: '2026-12-26', time: 13 }));
    expect(r?.bookingCreated).toBe(true);
  });

  it('answers whether it was booked from the saved record', async () => {
    const book = vi.fn();
    const r = await runBookingFlow([{ role: 'user', content: 'meri appointment book kar di?' }], {
      now,
      book,
      isAffirmative: () => false,
      post: async () => ({ ok: false }),
      getLatestBooking: async () => ({ date: '2026-12-26', time: '13:00', status: 'confirmed' }),
    });
    expect(r?.text).toContain('2026-12-26 ko 13:00');
    expect(r?.text).toContain('confirm kar di');
    expect(guardUnverifiedAppointmentClaims(r!.text, r!.bookingStatus, 'meri appointment?')).toBe(r!.text);
    expect(book).not.toHaveBeenCalled();
  });
});
