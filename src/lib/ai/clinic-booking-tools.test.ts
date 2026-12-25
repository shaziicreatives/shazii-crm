import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  generateClinicAwareReply,
  hasExplicitBookingConfirmation,
  requestClinicBookingTool,
  shortlistAvailableHours,
  filterHoursForPeriod,
  directScheduleReply,
  isStallingReply,
  isPlainSlotQuestion,
  type ClinicBookingToolContext,
} from './clinic-booking-tools';
import { guardUnverifiedAppointmentClaims } from './booking-safety';
import type { AiConfig } from './types';

const h = vi.hoisted(() => ({
  env: {
    UE_BASE_URL: '',
    ULTIMATE_ESTHETICS_CONNECTOR_TOKEN: '',
  },
  generateReply: vi.fn(),
}));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: h.env }),
}));
vi.mock('./generate', () => ({ generateReply: h.generateReply }));

const AI_CONFIG: AiConfig = {
  provider: 'openai',
  model: 'test',
  baseUrl: null,
  apiKey: 'key',
  systemPrompt: null,
  isActive: true,
  autoReplyEnabled: true,
  autoReplyMaxPerConversation: 10,
  handoffAgentId: null,
  embeddingsApiKey: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.env.UE_BASE_URL = '';
  h.env.ULTIMATE_ESTHETICS_CONNECTOR_TOKEN = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('appointment time preference', () => {
  it('keeps only morning or evening hours before making a shortlist', () => {
    expect(filterHoursForPeriod([11, 12, 14, 15, 16, 19], 'morning')).toEqual([11, 12, 14]);
    expect(filterHoursForPeriod([11, 12, 14, 15, 16, 19], 'evening')).toEqual([15, 16, 19]);
  });
});

describe('appointment slot shortlist', () => {
  it('offers at most four varied options across a busy clinic day', () => {
    expect(shortlistAvailableHours([11, 12, 13, 14, 15, 16, 17, 18, 19])).toEqual([12, 15, 17, 19]);
  });

  it('keeps every slot when four or fewer are available', () => {
    expect(shortlistAvailableHours([11, 14, 18])).toEqual([11, 14, 18]);
  });

  it('sorts and removes duplicate or invalid hours', () => {
    expect(shortlistAvailableHours([18, 12, 12, 25, 10, 16, 14])).toEqual([12, 14, 16, 18]);
  });
});

describe('Ultimate Esthetics booking connector', () => {
  it('requires an affirmative answer to the exact date/time confirmation', () => {
    expect(
      hasExplicitBookingConfirmation(
        [
          {
            role: 'assistant',
            content:
              '2027-01-05 at 11:00. Would you like me to submit this request?',
          },
          { role: 'user', content: 'Yes, I confirm.' },
        ],
        '2027-01-05',
        11
      )
    ).toBe(true);

    expect(
      hasExplicitBookingConfirmation(
        [
          {
            role: 'assistant',
            content: 'Would you like me to submit this request?',
          },
          { role: 'user', content: 'Yes, please.' },
        ],
        '2027-01-05',
        11
      )
    ).toBe(false);

    expect(
      hasExplicitBookingConfirmation(
        [
          {
            role: 'assistant',
            content:
              '2027-01-05 at 11:00. Would you like me to submit this request?',
          },
          { role: 'user', content: 'Yes, but not yet.' },
        ],
        '2027-01-05',
        11
      )
    ).toBe(false);
  });

  it.each(['hn g', 'haan ji', 'G', 'kar dein', 'جی ہاں'])(
    'accepts a Roman Urdu or Urdu yes: %s',
    (answer) => {
      const messages = [
        { role: 'assistant' as const, content: '2027-01-05 ko 19:00 ki appointment request submit kar doon?' },
        { role: 'user' as const, content: answer },
      ];
      expect(hasExplicitBookingConfirmation(messages, '2027-01-05', 19)).toBe(true);
    }
  );

  it.each(['nahi', 'ok but not now', 'g nahi', 'kal'])('does not treat %s as a yes', (answer) => {
    const messages = [
      { role: 'assistant' as const, content: '2027-01-05 ko 19:00 ki appointment request submit kar doon?' },
      { role: 'user' as const, content: answer },
    ];
    expect(hasExplicitBookingConfirmation(messages, '2027-01-05', 19)).toBe(false);
  });

  it('checks the exact requested hour against the full day, not the shortlist', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ ok: true, date: '2027-01-05', doctor_id: 1, available_slots: [11, 12, 13, 14, 15, 16, 17, 18, 19] })
    );
    const { result } = await requestClinicBookingTool(
      { url: 'https://clinic.example/api/agent/booking', token: 't'.repeat(40) },
      { action: 'slots', doctor_id: 1, date: '2027-01-05', time: 16 },
      { db: {} as SupabaseClient, accountId: 'a', contactId: 'c', messages: [] },
      fetcher
    );
    expect(result).toMatchObject({ requested_time_available: true, available_slots: [16] });
  });

  it('sends the portal booking contract and creates only a pending request', async () => {
    const contactQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { name: 'Ada', phone: '923485138835' },
        error: null,
      }),
    };
    const db = { from: vi.fn(() => contactQuery) } as unknown as SupabaseClient;
    const context: ClinicBookingToolContext = {
      db,
      accountId: 'account-1',
      contactId: 'contact-1',
      inboundMessageId: 'wamid.confirmed-1',
      messages: [
        {
          role: 'assistant',
          content:
            '2027-01-05 at 11:00. Would you like me to submit this request?',
        },
        { role: 'user', content: 'Yes, please.' },
      ],
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { ok: true, appointment: { id: 21, status: 'pending' } },
          { status: 201 }
        )
      );

    const result = await requestClinicBookingTool(
      {
        url: 'https://clinic.example/api/agent/booking',
        token: 't'.repeat(40),
      },
      {
        action: 'book',
        doctor_id: 2,
        date: '2027-01-05',
        time: 11,
        treatment: 'Consultation',
      },
      context,
      fetcher
    );

    expect(result).toEqual({
      result: {
        ok: true,
        appointment: { status: 'pending', date: '2027-01-05', time: 11 },
      },
      bookingCreated: true,
    });
    expect(fetcher).toHaveBeenCalledWith(
      'https://clinic.example/api/agent/booking',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: `Bearer ${'t'.repeat(40)}`,
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          action: 'book',
          name: 'Ada',
          phone: '+923485138835',
          doctor_id: 2,
          date: '2027-01-05',
          time: 11,
          external_booking_id: 'shazii-crm:wamid.confirmed-1',
          treatment: 'Consultation',
          conversation_transcript:
            'Clinic: 2027-01-05 at 11:00. Would you like me to submit this request?\nCustomer: Yes, please.',
        }),
      })
    );
  });

  it('does not send a booking when the customer has not confirmed', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const context: ClinicBookingToolContext = {
      db: {} as SupabaseClient,
      accountId: 'account-1',
      contactId: 'contact-1',
      inboundMessageId: 'wamid.unconfirmed-1',
      messages: [
        {
          role: 'assistant',
          content:
            '2027-01-05 at 11:00. Would you like me to submit this request?',
        },
        { role: 'user', content: 'Maybe later.' },
      ],
    };

    const result = await requestClinicBookingTool(
      {
        url: 'https://clinic.example/api/agent/booking',
        token: 't'.repeat(40),
      },
      { action: 'book', doctor_id: 2, date: '2027-01-05', time: 11 },
      context,
      fetcher
    );

    expect(result.bookingCreated).toBe(false);
    expect(result.result.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses the shared AI reply path to execute a confirmed pending booking', async () => {
    h.env.UE_BASE_URL = 'https://clinic.example';
    h.env.ULTIMATE_ESTHETICS_CONNECTOR_TOKEN = 't'.repeat(40);
    h.generateReply
      .mockResolvedValueOnce({
        text: '[[UE_CLINIC_TOOL]]{"action":"book","doctor_id":2,"date":"2027-01-05","time":11,"treatment":"Consultation"}',
        handoff: false,
        usage: null,
      })
      .mockResolvedValueOnce({
        text: 'Your appointment is confirmed for Monday.',
        handoff: false,
        usage: null,
      });

    const contactQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { name: 'Ada', phone: '923485138835' },
        error: null,
      }),
    };
    const context: ClinicBookingToolContext = {
      db: { from: vi.fn(() => contactQuery) } as unknown as SupabaseClient,
      accountId: 'account-1',
      contactId: 'contact-1',
      inboundMessageId: 'wamid.confirmed-1',
      messages: [
        {
          role: 'assistant',
          content:
            '2027-01-05 at 11:00. Would you like me to submit this request?',
        },
        { role: 'user', content: 'Yes, please.' },
      ],
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json(
          { ok: true, appointment: { id: 21, status: 'pending' } },
          { status: 201 }
        )
      );
    vi.stubGlobal('fetch', fetcher);

    const reply = await generateClinicAwareReply({
      config: AI_CONFIG,
      systemPrompt: 'Base prompt',
      messages: context.messages,
      context,
    });

    expect(reply.bookingCreated).toBe(true);
    expect(reply.result.text).toContain('confirmed');
    expect(
      guardUnverifiedAppointmentClaims(reply.result.text, 'pending')
    ).toContain('pending clinic review');
    expect(h.generateReply).toHaveBeenCalledTimes(2);
    expect(
      fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')
    ).toHaveLength(1);
  });
});

describe('patient history privacy', () => {
  const run = async (ownPhone: string, said: string) => {
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { phone: ownPhone }, error: null }),
    };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        ok: true,
        found: true,
        appointments: [{ date: '2026-12-01', time: '12:00', status: 'done', notes: 'private' }],
      })
    );
    const { result } = await requestClinicBookingTool(
      { url: 'https://clinic.example/api/agent/booking', token: 't'.repeat(40) },
      { action: 'history', name: 'Ada Khan', phone: '0300 1234567' },
      {
        db: { from: () => query } as unknown as SupabaseClient,
        accountId: 'a',
        contactId: 'c',
        messages: [{ role: 'user', content: said }],
      },
      fetcher
    );
    return { result, fetcher };
  };

  it('returns safe fields to the registered WhatsApp number', async () => {
    const { result } = await run('923001234567', 'Ada Khan 0300 1234567');
    expect(result).toMatchObject({ ok: true, found: true });
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('refuses another number', async () => {
    const { result, fetcher } = await run('923119999999', 'Ada Khan 0300 1234567');
    expect(result.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('requires the customer to have typed both details', async () => {
    const { result, fetcher } = await run('923001234567', 'meri history batao');
    expect(result.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('no more please-wait replies', () => {
  const now = new Date('2026-12-25T05:00:00Z');
  const days = [{ date: '2026-12-25', hours: [11, 12, 15, 19] }];

  it('recognises the stalling reply from the live chat', () => {
    expect(isStallingReply('Aaj 10:00 AM ke baad ke slots check karne ke liye mujhe thora intezar kijiye.')).toBe(true);
    expect(isStallingReply('History check karne ke liye apna poora naam batayein.')).toBe(false);
    expect(isStallingReply('Maaf kijiye, abhi schedule check nahi ho saka. Thori dair baad dobara message kar dein.')).toBe(false);
  });

  it('answers with real times, honouring "ke baad"', () => {
    expect(directScheduleReply('aaj 10 am ke baad ke slots batao', days, true, now)).toContain('11:00, 12:00, 15:00, 19:00');
    expect(directScheduleReply('aaj 3 pm ke baad batao', days, true, now)).toContain('free hain: 19:00.');
  });

  it('says plainly when the portal is not connected or unreachable', () => {
    expect(directScheduleReply('aaj ke slots batao', undefined, false, now)).toContain('connected nahi');
    expect(directScheduleReply('aaj ke slots batao', undefined, true, now)).toContain('check nahi ho saka');
  });
});

describe('plain slot questions', () => {
  it('are answered without the model, but bookings are not', () => {
    expect(isPlainSlotQuestion('aaj 10 am ke baad ke slots batao')).toBe(true);
    expect(isPlainSlotQuestion('کل کے سلاٹ بتائیں')).toBe(true);
    expect(isPlainSlotQuestion('kal 7 pm ka slot book kar do')).toBe(false);
    expect(isPlainSlotQuestion('hydrafacial kya hai')).toBe(false);
  });
});

describe('clinic connection check', () => {
  it('explains a token mismatch without revealing the token', async () => {
    const { checkClinicConnection } = await import('./clinic-booking-tools');
    Object.assign(h.env, { UE_BASE_URL: 'https://clinic.example', ULTIMATE_ESTHETICS_CONNECTOR_TOKEN: 'secret-token-value'.repeat(3) });
    const result = await checkClinicConnection(async () => Response.json({ ok: false }, { status: 401 }));
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('match nahi');
    expect(result.detail).not.toContain('secret-token-value');
  });
});
