// Booking steps run in code, not by the model: day -> time -> name if needed ->
// pending request in the portal. State is read back from the chat itself.

import { mentionedHours } from './booking-safety';
import { clinicDateAfter, type VerifiedDay } from './clinic-snapshot';
import type { ChatMessage } from './types';

type Result = Record<string, unknown>;

export interface BookingFlowDeps {
  post: (body: Record<string, unknown>) => Promise<Result>;
  book: (request: {
    date: string;
    time: number;
    treatment: string;
    name?: string;
  }) => Promise<{ result: Result; bookingCreated: boolean }>;
  getCustomerName?: () => Promise<string | null>;
  isAffirmative: (text: string) => boolean;
  now?: Date;
}

export interface BookingFlowReply {
  text: string;
  handoff: boolean;
  bookingCreated: boolean;
  verified?: VerifiedDay[];
}

type Lang = 'en' | 'roman';

function language(messages: ChatMessage[]): Lang {
  const userMessages = messages.filter((m) => m.role === 'user');
  const latest = userMessages.at(-1)?.content ?? '';
  const detect = (text: string): Lang | undefined => {
    // Roman Urdu is preferred whenever the customer uses Roman Urdu or Urdu script.
    // Urdu script is never mirrored back to the customer.
    if (/\b(?:kal|aaj|hai|hain|ki|ke|ko|kar|chahiye|haan|han|hn|ji|jee|mujhe|karni|karna|batao|baje|kr|btao|apka|aap|nahi|nahin|kya|meri|mera|please bata)\b/i.test(text))
      return 'roman';
    if (/[\u0600-\u06FF]/u.test(text)) return 'roman';
    if (/\b(?:hello|hi|my|i|we|you|your|please|want|would|can|the|is|are|what|when|how|today|tomorrow|available|slots|book|appointment|microneedling)\b/i.test(text))
      return 'en';
    return undefined;
  };

  // Detect the latest message first. If it is only a name, number or short
  // neutral acknowledgement, inherit the latest message that has language cues.
  const current = detect(latest);
  if (current) return current;
  for (let index = userMessages.length - 2; index >= 0; index--) {
    const previous = detect(userMessages[index].content);
    if (previous) return previous;
  }
  return 'en';
}

function parseCustomerName(
  text: string,
  now: Date,
  isAffirmative: (text: string) => boolean,
): string | undefined {
  let candidate = text.trim();
  const named = candidate.match(/^(?:my name is|i am|mera naam|mera nam|naam:)\s+(.+)$/i);
  if (named) candidate = named[1].trim();
  candidate = candidate.replace(/\s+(?:hai|he|is)$/i, '').trim();

  if (
    candidate.length < 2 ||
    /\d/.test(candidate) ||
    isAffirmative(text) ||
    /^(?:ok|okay|theek|theek hai|haan|han|hn g|jee|ji|nahi|nahin|no|kal|aaj|morning|evening)$/i.test(candidate) ||
    parseDate(candidate, now) !== undefined ||
    parseHour(candidate) !== undefined ||
    !/^[A-Za-z\u0600-\u06FF][A-Za-z\u0600-\u06FF .'-]*$/.test(candidate)
  ) {
    return undefined;
  }
  return candidate;
}

const BOOKING_INTENT =
  /\b(?:book(?:ing)?|appointment|appoint\w*|apointment|appoinment|slot book)\b|اپائنٹ|بک(?:نگ)?(?![\u0600-\u06FF])|अपॉइंटमेंट/iu;
const NEGATIVE = /^\s*(?:no|nahi|nahin|ni|nai|mat|cancel|not now|نہیں|نہ)\b|^\s*(?:نہیں|نہ)/iu;
const ASKS_OTHER =
  /\b(?:price|fees?|charges|kitne ka|kitni|address|location|kahan|cancel|reschedule)\b|قیمت|فیس|کہاں|پتہ/iu;
// Phrases only this flow writes, so we know a booking is in progress.
const FLOW_MESSAGE =
  /Kaunsa time rakhun|Which time should I|Which one would you like|کون سا وقت رکھوں|Kis din ki appointment|Which day would you like|کس دن کی اپائنٹمنٹ/iu;
const NAME_PROMPT =
  /(?:apna naam|aapka naam|naam bata dein|naam bata dijiye|what is your name|please (?:share|tell|provide) your name|your full name)/iu;
const CONFIRM_MESSAGE =
  /request submit kar doon|Shall I submit|درخواست بھیج دوں/iu;
const DONE_MESSAGE =
  /request submit ho gayi|request has been submitted|درخواست جمع ہو گئی/iu;

const NUMBER_WORDS: Record<string, number> = {
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, panch: 5, paanch: 5, chay: 6,
  chhe: 6, saat: 7, sat: 7, aath: 8, gyarah: 11, barah: 12,
  ایک: 1, دو: 2, تین: 3, چار: 4, پانچ: 5, چھ: 6, سات: 7, آٹھ: 8,
  گیارہ: 11, بارہ: 12,
};

export function parseHour(text: string): number | undefined {
  const normal = text
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(
      /(?<![\p{L}])([\p{L}]+)(?=\s*(?:baje|bajay|بجے))/giu,
      (word) => String(NUMBER_WORDS[word.toLowerCase()] ?? word)
    )
    // "shaam 7" and "7:00 baje"
    .replace(/(?:shaam|sham|شام)\s+(\d{1,2})(?!\s*(?::|baje|pm|بجے))/giu, '$1 pm');
  return mentionedHours(normal).filter((h) => h >= 11 && h <= 19).at(-1);
}

export function parseDate(text: string, now: Date = new Date()): string | undefined {
  const iso = text.match(/\d{4}-\d{2}-\d{2}/g);
  if (iso) return iso.at(-1);
  if (/\b(?:parson|parso|day after tomorrow)\b|پرسوں/iu.test(text))
    return clinicDateAfter(2, now);
  if (/\b(?:kal|tomorrow)\b|(?<![\u0600-\u06FF])کل(?![\u0600-\u06FF])|कल/iu.test(text))
    return clinicDateAfter(1, now);
  if (/\b(?:aaj|today)\b|(?<![\u0600-\u06FF])آج(?![\u0600-\u06FF])|आज/iu.test(text))
    return clinicDateAfter(0, now);
  return undefined;
}

const TREATMENTS = [
  'microneedling', 'hydrafacial', 'prp', 'prgf', 'exosome', 'laser', 'botox',
  'filler', 'facial', 'hair', 'acne', 'whitening',
];

const hh = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

export async function runBookingFlow(
  messages: ChatMessage[],
  deps: BookingFlowDeps
): Promise<BookingFlowReply | null> {
  const now = deps.now ?? new Date();
  let last = -1;
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i].role === 'user') {
      last = i;
      break;
    }
  if (last < 0) return null;
  const latest = messages[last].content;
  const before = messages.slice(0, last);
  const previous = [...before].reverse().find((m) => m.role === 'assistant')?.content ?? '';
  const lang = language(messages);
  const say = (ur: string, roman: string, en: string) =>
    lang === 'ur' ? ur : lang === 'en' ? en : roman;
  const reply = (text: string, extra: Partial<BookingFlowReply> = {}): BookingFlowReply => ({
    text,
    handoff: false,
    bookingCreated: false,
    ...extra,
  });

  const confirming = CONFIRM_MESSAGE.test(previous);
  if (confirming && NEGATIVE.test(latest) && parseHour(latest) === undefined)
    return reply(
      say(
        'ٹھیک ہے، بکنگ نہیں کی۔ کوئی اور وقت چاہیے تو بتا دیں۔',
        'Theek hai, booking nahi ki. Koi aur time chahiye to bata dein.',
        'Alright, I have not booked it. Tell me if you want another time.'
      )
    );



  // Only look back as far as the last completed booking.
  const sinceDone = before.map((m) => DONE_MESSAGE.test(m.content)).lastIndexOf(true);
  const recent = [...messages.slice(sinceDone + 1, last + 1)]
    .filter((m) => m.role === 'user')
    .slice(-3)
    .map((m) => m.content);
  const askingForName = NAME_PROMPT.test(previous);
  const inFlow = FLOW_MESSAGE.test(previous) || confirming || askingForName;
  const newDate = parseDate(latest, now);
  const newHour = parseHour(latest);
  const answered =
    newDate !== undefined ||
    newHour !== undefined ||
    askingForName ||
    (confirming && deps.isAffirmative(latest));
  if (ASKS_OTHER.test(latest)) return null;
  if (!BOOKING_INTENT.test(latest) && !(inFlow && answered)) return null;

  const date =
    newDate ??
    (inFlow ? previous.match(/\d{4}-\d{2}-\d{2}/)?.[0] : undefined) ??
    recent.map((t) => parseDate(t, now)).filter(Boolean).at(-1);
  const hour =
    newHour ?? (inFlow ? recent.map(parseHour).filter(Boolean).at(-1) : undefined);

  if (!date)
    return reply(
      say(
        'کس دن کی اپائنٹمنٹ چاہیے؟ آج، کل یا تاریخ بتائیں۔',
        'Kis din ki appointment chahiye? Aaj, kal ya date batayein.',
        'Which day would you like? Today, tomorrow or a date.'
      )
    );
  if (new Date(`${date}T00:00:00Z`).getUTCDay() === 0)
    return reply(
      say(
        `${date} کو اتوار ہے، کلینک بند ہے۔ کس دن کی اپائنٹمنٹ رکھوں؟`,
        `${date} ko Sunday hai, clinic band hai. Kis din ki appointment rakhun?`,
        `${date} is a Sunday and we are closed. Which day would you like?`
      )
    );

  const unavailable = () =>
    reply(
      say(
        'معذرت، ابھی شیڈول نہیں کھل رہا۔ کلینک ٹیم آپ سے رابطہ کرے گی۔',
        'Maaf kijiye, abhi schedule nahi khul raha. Clinic team aap se rabta karegi.',
        'Sorry, I cannot open the schedule right now. The clinic team will contact you.'
      ),
      { handoff: true }
    );
  const free = await deps.post({ action: 'slots', date });
  if (free.ok !== true || !Array.isArray(free.available_slots)) return unavailable();
  const hours = free.available_slots as number[];
  const verified = [{ date, hours }];
  const options = hours.map(hh).join(', ');

  if (hours.length === 0)
    return reply(
      say(
        `${date} کو کوئی وقت خالی نہیں۔ کس دن کی اپائنٹمنٹ رکھوں؟`,
        `${date} ko koi time khali nahi. Kis din ki appointment rakhun?`,
        `Nothing is open on ${date}. Which day would you like instead?`
      ),
      { verified }
    );
  if (hour === undefined || !hours.includes(hour)) {
    const taken = hour !== undefined;
    return reply(
      say(
        `${taken ? `${date} کو ${hh(hour)} خالی نہیں۔ ` : ''}${date} کو یہ سلاٹس خالی ہیں: ${options}۔ کون سا وقت رکھوں؟`,
        `${taken ? `${hh(hour)} free nahi. ` : ''}${date} ko ye slots free hain: ${options}. Kaunsa time rakhun?`,
        `${taken ? `${hh(hour)} is not free. ` : ''}Free slots on ${date}: ${options}. Which time should I book?`
      ),
      { verified }
    );
  }

  const said = recent.join(' ').toLowerCase();
  const treatment =
    TREATMENTS.find((t) => said.includes(t)) ??
    TREATMENTS.find((t) => previous.toLowerCase().includes(t)) ??
    'consultation';
  const suppliedName = askingForName
    ? parseCustomerName(latest, now, deps.isAffirmative)
    : undefined;
  const customerName = suppliedName || (await deps.getCustomerName?.())?.trim();
  if (!customerName || customerName.length < 2) {
    return reply(
      say(
        `${date} کو ${hh(hour)} بجے کا وقت دستیاب ہے۔ بکنگ درخواست جمع کرنے کے لیے اپنا پورا نام بتا دیں۔`,
        `${date} ko ${hh(hour)} ka time available hai. Pending booking request submit karne ke liye apna poora naam bata dein.`,
        `${hh(hour)} on ${date} is available. Please share your full name so I can submit the pending request.`
      ),
      { verified }
    );
  }

  const { result, bookingCreated } = await deps.book({
    date,
    time: hour,
    treatment,
    name: customerName,
  });
  if (bookingCreated) {
    return reply(
      say(
        `آپ کی درخواست جمع ہو گئی ہے: ${date}، ${hh(hour)}۔ ابھی pending ہے، کلینک تصدیق کرے گا۔`,
        `Aapki appointment request submit ho gayi hai: ${date}, ${hh(hour)}. Abhi pending hai, clinic confirm karega.`,
        `Your request has been submitted: ${date}, ${hh(hour)}. It is pending until the clinic confirms it.`
      ),
      { bookingCreated: true }
    );
  }
  if (result.code !== 'SLOT_TAKEN') {
    return reply(
      say(
        'معذرت، بکنگ درخواست جمع نہیں ہو سکی۔ کلینک ٹیم کو اطلاع دے دی گئی ہے۔',
        'Maaf kijiye, booking request submit nahi ho saki. Clinic team ko inform kar diya gaya hai.',
        'Sorry, the booking request could not be submitted. The clinic team has been alerted.'
      ),
      { handoff: true, verified }
    );
  }
  const remaining = hours.filter((h) => h !== hour);
  return reply(
    say(
      `${date} کو ${hh(hour)} ابھی ابھی بک ہو گیا ہے۔ یہ اوقات دستیاب ہیں: ${remaining.map(hh).join(', ')}۔ کون سا وقت رکھوں؟`,
      `${hh(hour)} abhi book ho gaya hai. ${date} ko ye times available hain: ${remaining.map(hh).join(', ')}. Kaunsa time rakhun?`,
      `${hh(hour)} was just taken. Other available times on ${date}: ${remaining.map(hh).join(', ')}. Which should I book?`
    ),
    { verified: [{ date, hours: remaining }] }
  );
}

