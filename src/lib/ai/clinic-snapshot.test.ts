import { describe, expect, it } from 'vitest';
import { guardUnverifiedAppointmentClaims } from './booking-safety';
import { loadClinicInfo, loadScheduleSnapshot, wantsSchedule } from './clinic-snapshot';

const post = async (body: Record<string, unknown>) =>
  body.action === 'doctors'
    ? { ok: true, doctors: [{ id: 1, name: 'Dr. A', title: 'Dermatologist' }] }
    : { ok: true, available_slots: [11, 17, 19] };

// Friday in Karachi.
const NOW = new Date('2026-12-25T05:00:00Z');

describe('clinic schedule snapshot', () => {
  it('detects schedule questions', () => {
    expect(wantsSchedule('kal kitne slots free hain?')).toBe(true);
    expect(wantsSchedule('کل کا وقت بتائیں')).toBe(true);
    expect(wantsSchedule('hydrafacial kya hota hai')).toBe(false);
  });

  it('loads today, tomorrow and marks Sunday closed', async () => {
    const result = await loadScheduleSnapshot(post, 'kal slots?', NOW);
    expect(result?.days.map((d) => d.date)).toEqual(['2026-12-25', '2026-12-26']);
    const saturday = await loadScheduleSnapshot(post, 'kal', new Date('2026-12-26T05:00:00Z'));
    expect(saturday?.prompt).toContain('2026-12-27 (tomorrow): Sunday, clinic closed.');
    expect(result?.prompt).toContain('11:00, 17:00, 19:00');
  });

  it('lets a direct, natural answer through but blocks invented times', async () => {
    const days = (await loadScheduleSnapshot(post, 'kal', NOW))!.days;
    const ok = 'Kal 11 am, 5 baje aur 7 pm ke slots free hain.';
    expect(guardUnverifiedAppointmentClaims(ok, 'unverified', 'kal', days)).toBe(ok);
    const taken = '15:00 available nahi, 17:00 ka slot free hai.';
    expect(guardUnverifiedAppointmentClaims(taken, 'unverified', 'kal', days)).toBe(taken);
    const bad = 'Kal 3 pm ka slot free hai.';
    expect(guardUnverifiedAppointmentClaims(bad, 'unverified', 'kal', days)).not.toBe(bad);
  });

  it('reads website facts without doctors or colours', async () => {
    const js = 'window.SITE_CONFIG = { address: "Road 1", colorTheme: { a: "#fff" }, doctors: [ { id: "d" } ], services: ["Hydrafacial"] };';
    const info = await loadClinicInfo('https://c.example/api', async () => new Response(js));
    expect(info).toContain('Hydrafacial');
    expect(info).not.toContain('#fff');
    expect(info).not.toContain('id: "d"');
  });
});
