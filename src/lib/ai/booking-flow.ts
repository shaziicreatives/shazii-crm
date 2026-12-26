// Booking steps run in code, not by the model: day -> time -> name if needed ->
// pending request in the portal. State is read back from the chat itself.

import { clockTime, mentionedHours, suggestHours } from './booking-safety';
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
  getLatestBooking?: () => Promise<{ date: string; time: string; status: string } | null>;
  isAffirmative: (text: string) => boolean;
  now?: Date;
}

export interface BookingFlowReply {
  text: string;
  handoff: boolean;
  bookingCreated: boolean;
  verified?: VerifiedDay[];
  bookingStatus?: 'pending' | 'confirmed';
  problem?: string;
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

const QUESTION =
  /[?؟]|\b(?:kya|kia|kis|kon|konsa|kaunsa|kab|kyun|kyu|kaise|kitn\w*|what|which|when|why|how|did i|yaad|remember)\b|کیا|کب|کون|کیوں|کیسے|کتن/iu;
// Asking about the chat itself: the model answers, with the whole history.
const ABOUT_EARLIER =
  /\b(?:pehle|pehly|pichl\w*|previous\w*|earlier|maine|mene|mny|did i|yaad|remember|tha|thi)\b|پہلے|پچھل|میں نے|تھا|تھی/iu;

/**
 * What the customer has already told us since the last completed booking, so
 * a later reply never starts again from zero.
 */
function remember(
  earlier: ChatMessage[],
  now: Date,
  isAffirmative: (text: string) => boolean
): { date?: string; hour?: number; name?: string } {
  const sinceDone = earlier.map((m) => DONE_MESSAGE.test(m.content)).lastIndexOf(true);
  const known: { date?: string; hour?: number; name?: string } = {};
  let asked = '';
  // A short window: a half-finished request from long ago must not be booked.
  for (const m of earlier.slice(sinceDone + 1).slice(-14)) {
    if (m.role === 'assistant') {
      asked = m.content;
      // Our own question repeats the chosen day and time.
      if (NAME_PROMPT.test(asked) || CONFIRM_MESSAGE.test(asked) || PREFERENCE_PROMPT.test(asked)) {
        known.date = parseDate(asked, now) ?? known.date;
        if (!PREFERENCE_PROMPT.test(asked)) known.hour = parseHour(asked) ?? known.hour;
      }
      continue;
    }
    if (ABOUT_EARLIER.test(m.content) && QUESTION.test(m.content)) continue;
    const bare = FLOW_MESSAGE.test(asked) ? Number(western(m.content).match(BARE_HOUR)?.[1] ?? 0) : 0;
    known.date = parseDate(m.content, now) ?? known.date;
    known.hour =
      parseHour(m.content) ??
      (bare >= 1 && bare <= 7 ? bare + 12 : bare >= 11 && bare <= 19 ? bare : known.hour);
    if (NAME_PROMPT.test(asked))
      known.name = parseCustomerName(m.content, now, isAffirmative) ?? known.name;
  }
  if (known.date && known.date < clinicDateAfter(0, now)) delete known.date;
  return known;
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
    candidate.split(/\s+/).length > 4 ||
    QUESTION.test(text) ||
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
  /\b(?:book(?:ing)?|appointment|appoint\w*|apointment|appoinment|oppointment|slot book)\b|اپائنٹ|اپوائنٹ|بک(?:نگ)?(?![\u0600-\u06FF])|अपॉइंटमेंट/iu;
const NEGATIVE = /^\s*(?:no|nahi|nahin|ni|nai|mat|cancel|not now|نہیں|نہ)\b|^\s*(?:نہیں|نہ)/iu;
const APPOINTMENT_WORD =
  /appoint|apoint|appoin|booking|اپائنٹ|اپوائنٹ|بکنگ/iu;
const ASKS_STATUS =
  /\b(?:kar di(?:ya)?|kr di(?:ya)?|ho ga(?:i|yi|ya)|hogai|hogayi|hogaya|hui|hoi thi|status|confirm(?:ed)? (?:hui|hai|ho)|kab (?:hai|ki|ka)|did you book|have you booked|is my (?:appointment|booking)|when is my|thi|kya (?:hua|bana)|accept|reject(?:ed)?|approved?)\b|کیا ہوا|کیا بنا|منظور|کر دی(?![ںج])|کر دیا(?!ں)|ہو گئی|ہوگئی|ہو گیا|کب ہے|تھی/iu;
const ASKS_OTHER =
  /\b(?:price|fees?|charges|kitne ka|kitni|address|location|kahan|cancel|reschedule)\b|قیمت|فیس|کہاں|پتہ/iu;
// Phrases only this flow writes, so we know a booking is in progress.
const FLOW_MESSAGE =
  /Kaunsa time rakhun|kis time aana|What time would you like to come|Which time should I|Which one would you like|کون سا وقت رکھوں|Kis din ki appointment|Which day would you like|کس دن کی اپائنٹمنٹ/iu;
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

const MONTHS = [
  'jan(?:uary)?|جنوری', 'feb(?:ruary)?|فروری', 'mar(?:ch)?|مارچ', 'apr(?:il)?|اپریل',
  'may|مئی', 'june?|جون', 'july?|جولائی', 'aug(?:ust)?|اگست', 'sep(?:t(?:ember)?)?|ستمبر',
  'oct(?:ober)?|اکتوبر', 'nov(?:ember)?|نومبر', 'dec(?:ember|amber|mber)?|دسمبر',
];
const MONTH = `(?:${MONTHS.join('|')})(?![\\p{L}])`;
// "26 December", "26th dec 2026", "December 26", "26/12", "26 tareekh"
const WRITTEN_DATE = new RegExp(
  `(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s-]*(${MONTH})(?:[\\s,-]+(20\\d\\d))?` +
    `|(?<![\\p{L}])(${MONTH})[\\s-]*(\\d{1,2})(?![\\d:])(?:st|nd|rd|th)?(?!\\s*(?:baje|bajay|بجے|am\\b|pm\\b))` +
    `|(?<![\\d/-])(\\d{1,2})/(\\d{1,2})(?![\\d/])` +
    `|(?<!\\d)(\\d{1,2})\\s*(?:tareekh|tarikh|tarekh|تاریخ)`,
  'giu'
);

const western = (text: string) =>
  text.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));

function writtenDate(text: string, now: Date): string | undefined {
  const match = [...western(text).matchAll(WRITTEN_DATE)].at(-1);
  if (!match) return undefined;
  const today = clinicDateAfter(0, now);
  const monthOf = (name: string) =>
    MONTHS.findIndex((m) => new RegExp(`^(?:${m})$`, 'iu').test(name)) + 1;
  const day = Number(match[1] ?? match[5] ?? match[6] ?? match[8]);
  const month = match[2] ? monthOf(match[2]) : match[4] ? monthOf(match[4])
    : match[7] ? Number(match[7]) : Number(today.slice(5, 7));
  const build = (year: number, m: number) => {
    const date = new Date(Date.UTC(year, m - 1, day));
    return date.getUTCMonth() === m - 1 ? date.toISOString().slice(0, 10) : undefined;
  };
  if (month < 1 || month > 12 || day < 1) return undefined;
  if (match[3]) return build(Number(match[3]), month);
  const year = Number(today.slice(0, 4));
  const found = build(year, month);
  if (!found || found >= today) return found;
  // A bare day that has passed means next month; a month means next year.
  return match[8] ? build(year, month + 1) : build(year + 1, month);
}

export function parseHour(text: string): number | undefined {
  const normal = western(text)
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(WRITTEN_DATE, ' ')
    // "at 1", "dopahar 1", "1 o'clock", "1 ki appointment", "1 बजे"
    .replace(/(?:\bat|\bdopahar|\bdopehar|دوپہر)\s+(\d{1,2})(?!\d|\s*(?::|am\b|pm\b))/giu, '$1 pm')
    .replace(/(?<![\d:])(\d{1,2})\s*(?:o['’]?clock|बजे|(?:ki|کی)\s+(?=appoint|booking|اپ|بکنگ)|(?:ka|کا)\s+(?=time|ٹائم|وقت)|(?=wala\b|wali\b|والا|والی))/giu, '$1 baje ')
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
  const written = writtenDate(text, now);
  if (written) return written;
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

const hh = clockTime;
const PREFERENCE_PROMPT = /kis time aana|What time would you like to come/iu;
const ANY_TIME =
  /koi (?:bhi|sa)|kisi bhi|(?:aap|tum|ap)\s+(?:hi\s+|khud\s+)?(?:bata|bta)|batao|btao|bata d|slots?\b|\bfree\b|available|any ?time|you (?:tell|choose|suggest|pick)|suggest|کوئی (?:بھی|سا)|کسی بھی|بتا|خالی|سلاٹ/iu;
const BARE_HOUR = /^\s*(\d{1,2})\s*(?:ok|theek|thik|کر دیں|kar dein)?[.!۔]?\s*$/iu;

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
  const say = (_ur: string, roman: string, en: string) =>
    lang === 'en' ? en : roman;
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



  if (APPOINTMENT_WORD.test(latest) && ASKS_STATUS.test(latest)) {
    const saved = await deps.getLatestBooking?.();
    const done = [...before].reverse().find((m) => m.role === 'assistant' && DONE_MESSAGE.test(m.content));
    const date = saved?.date ?? done?.content.match(/\d{4}-\d{2}-\d{2}/)?.[0];
    const hour = saved ? Number(saved.time.slice(0, 2)) : done ? parseHour(done.content) : undefined;
    const time = hour ? hh(hour) : undefined;
    if (!date || !time)
      return reply(
        say(
          '',
          'Is number par abhi koi booking request nahi mili. Kis din ki appointment chahiye?',
          'I do not see a booking request for this number yet. Which day would you like?'
        )
      );
    const status = saved?.status ?? 'pending';
    const [roman, en] =
      status === 'confirmed'
        ? ['clinic ne confirm kar di hai', 'the clinic has confirmed it']
        : status === 'rejected' || status === 'cancelled'
          ? ['accept nahi hui. Naya time chahiye to bata dein', 'it was not accepted. Tell me if you want another time']
          : ['abhi pending hai, clinic confirm karega', 'it is still pending with the clinic']
    return reply(
      say('', `Aapki request ${date} ko ${time} ke liye hai; ${roman}.`, `Your request is for ${date} at ${time}; ${en}.`),
      { bookingStatus: status === 'confirmed' ? 'confirmed' : 'pending' }
    );
  }

  // Only look back as far as the last completed booking.
  const sinceDone = before.map((m) => DONE_MESSAGE.test(m.content)).lastIndexOf(true);
  const recent = [...messages.slice(sinceDone + 1, last + 1)]
    .filter((m) => m.role === 'user')
    .slice(-3)
    .map((m) => m.content);
  if (ABOUT_EARLIER.test(latest) && QUESTION.test(latest)) return null;
  const known = remember(before, now, deps.isAffirmative);
  const askingForName =
    NAME_PROMPT.test(previous) &&
    (deps.isAffirmative(latest) ||
      parseCustomerName(latest, now, deps.isAffirmative) !== undefined);
  const newDate = parseDate(latest, now);
  const askedTime = FLOW_MESSAGE.test(previous);
  // Just "2" is a time when we have just asked for one.
  const bare = askedTime ? Number(western(latest).match(BARE_HOUR)?.[1] ?? 0) : 0;
  const bareHour = bare >= 1 && bare <= 7 ? bare + 12 : bare >= 11 && bare <= 19 ? bare : undefined;
  const newHour = parseHour(latest) ?? bareHour;
  const anyTime = newHour === undefined && ANY_TIME.test(latest);
  // The model may have asked the question, so also go by what the customer
  // said a moment ago.
  const inFlow =
    FLOW_MESSAGE.test(previous) || confirming || askingForName ||
    ((newDate !== undefined || newHour !== undefined) &&
      recent.slice(0, -1).some((t) => BOOKING_INTENT.test(t)));
  const answered =
    newDate !== undefined ||
    newHour !== undefined ||
    askingForName ||
    (askedTime && anyTime) ||
    (confirming && deps.isAffirmative(latest));
  if (ASKS_OTHER.test(latest)) return null;
  if (!BOOKING_INTENT.test(latest) && !(inFlow && answered)) return null;

  const date =
    newDate ??
    (inFlow ? previous.match(/\d{4}-\d{2}-\d{2}/)?.[0] : undefined) ??
    known.date;
  const hour = newHour ?? (anyTime ? undefined : known.hour);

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
      { handoff: true, problem: `Clinic schedule fail: ${problem}` }
    );
  const free = await deps.post({ action: 'slots', date });
  let problem = String(free.error ?? 'unknown error');
  if (free.ok !== true || !Array.isArray(free.available_slots)) return unavailable();
  const hours = free.available_slots as number[];
  const verified = [{ date, hours }];

  if (hours.length === 0)
    return reply(
      say(
        `${date} کو کوئی وقت خالی نہیں۔ کس دن کی اپائنٹمنٹ رکھوں؟`,
        `${date} ko koi time khali nahi. Kis din ki appointment rakhun?`,
        `Nothing is open on ${date}. Which day would you like instead?`
      ),
      { verified }
    );
  if (hour === undefined && !anyTime && !PREFERENCE_PROMPT.test(previous))
    return reply(
      say(
        '',
        `${date} ko aap kis time aana pasand karenge?`,
        `What time would you like to come on ${date}?`
      ),
      { verified }
    );
  if (hour === undefined || !hours.includes(hour)) {
    const taken = hour !== undefined;
    // Near the asked time if it is taken, otherwise a few afternoon times.
    const offer = taken
      ? [...hours].sort((a, b) => Math.abs(a - hour) - Math.abs(b - hour)).slice(0, 3).sort((a, b) => a - b)
      : suggestHours(hours);
    const options = offer.map(hh).join(', ');
    return reply(
      say(
        '',
        `${taken ? `${hh(hour)} free nahi. ` : ''}${date} ko ${options} available hai. Kaunsa time rakhun?`,
        `${taken ? `${hh(hour)} is not free. ` : ''}On ${date} I have ${options}. Which time should I book?`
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
  const customerName =
    suppliedName || known.name || (await deps.getCustomerName?.())?.trim();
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
      { handoff: true, verified, problem: `Booking fail: ${String(result.error ?? 'unknown error')}` }
    );
  }
  const remaining = suggestHours(hours.filter((h) => h !== hour));
  return reply(
    say(
      `${date} کو ${hh(hour)} ابھی ابھی بک ہو گیا ہے۔ یہ اوقات دستیاب ہیں: ${remaining.map(hh).join(', ')}۔ کون سا وقت رکھوں؟`,
      `${hh(hour)} abhi book ho gaya hai. ${date} ko ye times available hain: ${remaining.map(hh).join(', ')}. Kaunsa time rakhun?`,
      `${hh(hour)} was just taken. Other available times on ${date}: ${remaining.map(hh).join(', ')}. Which should I book?`
    ),
    { verified: [{ date, hours: remaining }] }
  );
}

