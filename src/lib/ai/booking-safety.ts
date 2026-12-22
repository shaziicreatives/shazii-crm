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

function availabilityMatchesVerifiedSlot(
  text: string,
  verifiedAvailability?: { date: string; hours: number[] }
): boolean {
  if (!verifiedAvailability || !text.includes(verifiedAvailability.date))
    return false;
  return verifiedAvailability.hours.some((hour) => {
    const time = `${String(hour).padStart(2, '0')}:00`;
    return text.includes(time);
  });
}

export function guardUnverifiedAppointmentClaims(
  text: string,
  bookingState: 'unverified' | 'pending' | 'confirmed' = 'unverified',
  customerText = '',
  verifiedAvailability?: { date: string; hours: number[] }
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
