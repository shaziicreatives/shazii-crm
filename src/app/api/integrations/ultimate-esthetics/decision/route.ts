import { NextResponse } from 'next/server';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { sendMessageToConversation } from '@/lib/whatsapp/send-message';
import { clockTime } from '@/lib/ai/booking-safety';

export const dynamic = 'force-dynamic';

function safeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function POST(request: Request) {
  let runtimeEnv: Record<string, unknown> = {};
  try { runtimeEnv = (getCloudflareContext() as unknown as { env?: Record<string, unknown> }).env ?? {}; } catch { /* local test fallback */ }
  const expected = String(runtimeEnv.ULTIMATE_ESTHETICS_DECISION_TOKEN ?? process.env.ULTIMATE_ESTHETICS_DECISION_TOKEN ?? '').trim();
  const supplied = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim() ?? '';
  if (expected.length < 32 || supplied.length < 32 || !safeEqual(expected, supplied)) {
    return json({ ok: false, error: 'Unauthorized integration request.' }, 401);
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: 'Invalid JSON request.' }, 400);
  }

  const clinicAppointmentId = String(body.clinic_appointment_id ?? '').trim();
  const status = body.status;
  if (!/^\d{1,12}$/.test(clinicAppointmentId) || (status !== 'confirmed' && status !== 'rejected')) {
    return json({ ok: false, error: 'A valid clinic appointment ID and decision are required.' }, 400);
  }

  const db = supabaseAdmin();

  // The booking reference holds the WhatsApp message id that asked for it, so
  // the chat can be found even without the appointment mirror table.
  const wamid = /^shazii-crm:(.{5,200})$/.exec(String(body.external_booking_id ?? ''))?.[1];
  const sendFromReference = async (): Promise<Response | null> => {
    if (!wamid) return null;
    const { data: source } = await db
      .from('messages')
      .select('conversation_id')
      .eq('message_id', wamid)
      .limit(1)
      .maybeSingle();
    if (!source?.conversation_id) return null;
    const { data: conversation } = await db
      .from('conversations')
      .select('id, account_id')
      .eq('id', source.conversation_id)
      .maybeSingle();
    if (!conversation) return null;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date)) ? String(body.date) : '';
    const hour = Number(String(body.time ?? '').slice(0, 2));
    if (!date || !hour) return null;
    const when = `${date} ko ${clockTime(hour)}`;
    const message = status === 'confirmed'
      ? `Assalam-o-alaikum! Aapki Ultimate Esthetics appointment ${when} confirm ho gayi hai. Shukriya!`
      : `Assalam-o-alaikum! Maazrat, aapki Ultimate Esthetics appointment ${when} accept nahi ho saki. Koi aur date ya time batayein.`;
    const { data: sent } = await db
      .from('messages')
      .select('id')
      .eq('conversation_id', conversation.id)
      .eq('content_text', message)
      .limit(1);
    if (sent?.length) return json({ ok: true, already_sent: true, status });
    try {
      await sendMessageToConversation(db, conversation.account_id, {
        conversationId: conversation.id,
        messageType: 'text',
        contentText: message,
      });
    } catch (error) {
      console.error('[clinic decision] WhatsApp send failed:', error instanceof Error ? error.message : String(error));
      return json({ ok: false, error: 'WhatsApp message could not be sent.' }, 502);
    }
    return json({ ok: true, sent: true, status });
  };
  const { data: claimed, error: claimError } = await db.rpc('claim_clinic_appointment_decision', {
    p_clinic_key: 'ultimate-esthetics',
    p_clinic_appointment_id: clinicAppointmentId,
    p_status: status,
  });

  if (claimError) {
    console.error('[clinic decision] claim failed:', claimError.message);
    const fallback = await sendFromReference();
    if (fallback) return fallback;
    return json({ ok: false, error: 'Could not process the appointment decision.' }, 500);
  }

  const link = Array.isArray(claimed) ? claimed[0] : claimed;
  if (!link) {
    const { data: existing, error } = await db
      .from('clinic_appointment_links')
      .select('decision_status,decision_sent_at')
      .eq('clinic_key', 'ultimate-esthetics')
      .eq('clinic_appointment_id', clinicAppointmentId)
      .maybeSingle();
    if (error || !existing) return (await sendFromReference()) ?? json({ ok: false, error: 'Appointment link not found in CRM.' }, 404);
    if (existing.decision_sent_at) return json({ ok: true, already_sent: true, status: existing.decision_status });
    return json({ ok: false, error: 'A decision message is already being processed. Retry shortly.' }, 409);
  }

  try {
    const { data: conversations, error: conversationError } = await db
      .from('conversations')
      .select('id')
      .eq('account_id', link.account_id)
      .eq('contact_id', link.contact_id)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .limit(1);
    if (conversationError || !conversations?.[0]?.id) {
      throw new Error('No WhatsApp conversation was found for this customer.');
    }

    const { data: latestMessages } = await db
      .from('messages')
      .select('content_text')
      .eq('conversation_id', conversations[0].id)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(3);
    const latestText = (latestMessages ?? []).map(row => row.content_text ?? '').join(' ');
    const romanUrdu = /\b(aap|apki|apka|hai|hain|kar|karein|kr|jee|ji|shukriya|maazrat|mujhe|chahiye|kal|aaj)\b/i.test(latestText) || /[\u0600-\u06FF]/u.test(latestText);
    const date = String(link.appointment_date ?? '');
    const time = clockTime(Number(String(link.appointment_time ?? '').slice(0, 2)));
    const treatment = typeof link.treatment === 'string' && link.treatment.trim() ? ` for ${link.treatment.trim()}` : '';
    const message = status === 'confirmed'
      ? (romanUrdu
          ? `Assalam-o-alaikum! Aapki Ultimate Aesthetic appointment ${date} ko ${time}${treatment} confirm ho gayi hai. Shukriya!`
          : `Hello! Your Ultimate Aesthetic appointment on ${date} at ${time}${treatment} is confirmed. Thank you!`)
      : (romanUrdu
          ? `Assalam-o-alaikum! Maazrat, aapki Ultimate Aesthetic appointment ${date} ko ${time} confirm nahi ho saki. Baraye meherbani koi aur date ya time batayein.`
          : `Hello! Sorry, we could not confirm your Ultimate Aesthetic appointment on ${date} at ${time}. Please share another date or time.`);

    await sendMessageToConversation(db, link.account_id, {
      conversationId: conversations[0].id,
      messageType: 'text',
      contentText: message,
    });

    const { error: updateError } = await db
      .from('clinic_appointment_links')
      .update({
        decision_sent_at: new Date().toISOString(),
        decision_error: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', link.id);
    if (updateError) throw updateError;
    return json({ ok: true, sent: true, status });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'WhatsApp decision message failed.';
    await db
      .from('clinic_appointment_links')
      .update({
        decision_attempted_at: null,
        decision_error: message.slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq('id', link.id);
    console.error('[clinic decision] WhatsApp send failed:', message);
    return json({ ok: false, error: 'Appointment updated, but WhatsApp reply could not be sent. Retry the decision sync.' }, 502);
  }
}
