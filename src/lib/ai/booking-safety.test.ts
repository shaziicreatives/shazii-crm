import { describe, expect, it } from 'vitest';
import { guardUnverifiedAppointmentClaims } from './booking-safety';

describe('guardUnverifiedAppointmentClaims', () => {
  it.each([
    'Your appointment is confirmed for Monday.',
    'We have booked you for 3 PM.',
    'There are available slots tomorrow.',
    'آپ کی اپائنٹمنٹ کنفرم ہو گئی',
  ])('replaces an unverified claim: %s', (text) => {
    expect(guardUnverifiedAppointmentClaims(text)).toMatch(
      /confirm availability before booking/
    );
  });

  it('preserves ordinary appointment questions', () => {
    const text = 'What time would you prefer for your appointment?';
    expect(guardUnverifiedAppointmentClaims(text)).toBe(text);
  });

  it('allows only availability returned for the exact date and hour', () => {
    const verified = { date: '2027-01-05', hours: [11, 14] };
    expect(
      guardUnverifiedAppointmentClaims(
        'The 11:00 slot is available on 2027-01-05.',
        'unverified',
        '',
        verified
      )
    ).toContain('11:00 slot is available');
    expect(
      guardUnverifiedAppointmentClaims(
        'The 12:00 slot is available on 2027-01-05.',
        'unverified',
        '',
        verified
      )
    ).toMatch(/confirm availability before booking/);
  });

  it('never promotes a pending request to a confirmed appointment', () => {
    const text = 'Your appointment is confirmed for Monday.';
    expect(guardUnverifiedAppointmentClaims(text, 'pending')).toMatch(
      /pending clinic review/
    );
  });

  it('keeps the safe availability response in the customer language', () => {
    expect(
      guardUnverifiedAppointmentClaims(
        'آپ کی اپائنٹمنٹ بک ہو گئی',
        'unverified',
        'مجھے کلینک کا وقت چاہیے'
      )
    ).toContain('دستیابی کی تصدیق');
  });

  it('preserves a claim explicitly verified as confirmed', () => {
    const text = 'Your appointment is confirmed for Monday.';
    expect(guardUnverifiedAppointmentClaims(text, 'confirmed')).toBe(text);
  });
});
