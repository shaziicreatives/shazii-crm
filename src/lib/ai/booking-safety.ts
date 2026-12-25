import type { VerifiedDay } from './clinic-snapshot';

const UNVERIFIED_BOOKING_CLAIM =
  /\b(?:your|the)\s+(?:appointment|booking|slot)\s+(?:is\s+)?(?:confirmed|booked|reserved|scheduled)\b|\b(?:we|i)\s+(?:have|['’]ve)\s+booked\s+(?:you|your)\b|\b(?:you(?:['’]re| are))\s+booked\s+(?:for|in)\b|\bappointment\b.{0,30}\b(?:confirm|book)\s+ho\s+gayi\b|(?:آپ کی|آپ کا)\s*(?:اپائنٹمنٹ|ملاقات)\s*(?:کنفرم|بک)\s*ہو گئی/iu;
const UNVERIFIED_AVAILABILITY_CLAIM =
  /\b(?:we|there)\s+(?:have|is|are)\s+(?:an?\s+)?available\s+slots?\b|\b(?:appointment|slot|time)s?\b.{0,35}\b(?:available|open|free)\b|\b(?:available|open|free)\b.{0,35}\b(?:appointment|slot|time|today|tomorrow)\b/iu;

function safeReply(
  bookingState: 'unverified' | 'pending',
  customerText: string
): string {
  const isUrdu = /[\u0600-\u06FF]/u.test(customerText);
  const isRomanUrdu =
    /\b(?:aap|hai|hain|kya|mujhe|mera|meri|karna|chahiye|kaise|nahi|nahin|sakta|sakti)\b/i.test(
      customerText
    );
  if (bookingState === 'pending') {
    return isUrdu
      ? 'آپ کی اپائنٹمنٹ کی درخواست کلینک کے جائزے کے لیے زیرِ التوا ہے۔ کلینک دستیابی کی تصدیق کے لیے آپ سے رابطہ کرے گا۔'
      : isRomanUrdu
        ? 'Aapki appointment request clinic review ke liye pending hai. Clinic availability confirm karne ke liye aapse rabta karega.'
        : 'Your appointment request is pending clinic review. The clinic will contact you to confirm availability.';
  }
  return isUrdu
    ? 'شکریہ۔ کلینک شیڈول چیک کرکے بکنگ سے پہلے دستیابی کی تصدیق کرے گا۔'
    : isRomanUrdu
      ? 'Shukriya. Clinic schedule check karke booking se pehle availability confirm karega.'
      : 'Thanks for sharing. Our team will check the clinic schedule and confirm availability before booking.';
}

type Verified = VerifiedDay | VerifiedDay[];

/** 13 -> "1 PM": customers read a 12-hour clock. */
export function clockTime(hour: number): string {
  return `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** A few times to offer, preferably early afternoon (1 PM to 4 PM). */
export function suggestHours(hours: number[]): number[] {
  const free = [...new Set(hours)].sort((a, b) => a - b);
  const afternoon = free.filter((h) => h >= 13 && h <= 16);
  return afternoon.length ? afternoon : free.slice(0, 3);
}

export function mentionedHours(text: string): number[] {
  const hours: number[] = [];
  const pattern =
    /\b([01]?\d|2[0-3]):00(?:\s*(a\.?m\.?|p\.?m\.?))?|\b(1[0-2]|[1-9])\s*(a\.?m\.?\b|p\.?m\.?\b|baje\b|bajay\b|بجے)/giu;
  for (const match of text.matchAll(pattern)) {
    // "19:00 available nahi" is not an offer of that time.
    const after = text.slice(match.index + match[0].length).split(/[,.;!?\n۔]/)[0];
    if (/\b(?:nahi|nahin|not|booked|unavailable)\b|نہیں/iu.test(after.slice(0, 30)))
      continue;
    let hour = Number(match[1] ?? match[3]);
    const suffix = (match[2] ?? match[4] ?? '').toLowerCase();
    if (suffix.startsWith('p') && hour < 12) hour += 12;
    // Clinic hours are 11:00-19:00, so "7 baje" means 19:00.
    else if (!suffix.startsWith('a') && hour < 8) hour += 12;
    hours.push(hour);
  }
  return hours;
}

function availabilityMatchesVerifiedSlot(
  text: string,
  verified?: Verified
): boolean {
  if (!verified) return false;
  const all = Array.isArray(verified) ? verified : [verified];
  const named = all.filter((day) => text.includes(day.date));
  const otherDate = (text.match(/\d{4}-\d{2}-\d{2}/g) ?? []).some(
    (date) => !all.some((day) => day.date === date)
  );
  if (otherDate) return false;
  const free = new Set((named.length ? named : all).flatMap((day) => day.hours));
  if (free.size === 0) return false;
  return mentionedHours(text).every((hour) => free.has(hour));
}

export function guardUnverifiedAppointmentClaims(
  text: string,
  bookingState: 'unverified' | 'pending' | 'confirmed' = 'unverified',
  customerText = '',
  verifiedAvailability?: Verified
): string {
  if (bookingState === 'confirmed' || UNVERIFIED_BOOKING_CLAIM.test(text)) {
    return bookingState === 'confirmed'
      ? text
      : safeReply(bookingState, customerText);
  }
  if (
    UNVERIFIED_AVAILABILITY_CLAIM.test(text) &&
    !availabilityMatchesVerifiedSlot(text, verifiedAvailability)
  ) {
    return safeReply(
      bookingState === 'pending' ? 'pending' : 'unverified',
      customerText
    );
  }
  return text;
}
