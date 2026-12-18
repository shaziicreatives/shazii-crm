import { supabaseAdmin } from '@/lib/flows/admin-client'
import {
  engineSendInteractiveButtons,
  engineSendInteractiveList,
  engineSendText,
} from '@/lib/flows/meta-send'

type BookingState = {
  booking_nonce?: string
  doctors?: Array<{ id: number; name: string; title?: string }>
  doctor_id?: number
  doctor_name?: string
  date?: string
  time?: number
  patient_name?: string
  treatment?: string
}

type BookingSession = {
  rowId: string
  messageId: string
  step: 'offer' | 'doctor' | 'date' | 'time' | 'name'
  state: BookingState
  expires_at: string
}

type DispatchArgs = {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  text: string
  interactiveReplyId?: string | null
}

const DEFAULT_CONNECTOR_URL =
  'https://feature-ai-integration.ultimate-esthetics-demo.pages.dev/api/agent/booking'

function connectorConfig(accountId: string) {
  const allowedAccountId = process.env.ULTIMATE_ESTHETICS_CRM_ACCOUNT_ID?.trim() ?? ''
  if (!allowedAccountId || accountId !== allowedAccountId) return null
  const token = process.env.ULTIMATE_ESTHETICS_BOOKING_TOKEN?.trim() ?? ''
  const url = process.env.ULTIMATE_ESTHETICS_BOOKING_URL?.trim() || DEFAULT_CONNECTOR_URL
  if (token.length < 32 || !url.startsWith('https://')) return null
  return { token, url }
}

async function connector<T>(body: Record<string, unknown>): Promise<T> {
  const token = process.env.ULTIMATE_ESTHETICS_BOOKING_TOKEN?.trim() ?? ''
  const url = process.env.ULTIMATE_ESTHETICS_BOOKING_URL?.trim() || DEFAULT_CONNECTOR_URL
  if (token.length < 32 || !url.startsWith('https://')) {
    throw new Error('Ultimate Esthetics booking connector is not configured.')
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
    cache: 'no-store',
  })
  const data = await response.json().catch(() => null) as (T & { error?: string }) | null
  if (!response.ok || !data) {
    throw new Error(data?.error || 'Clinic booking service returned ' + response.status + '.')
  }
  return data
}

function isAppointmentIntent(text: string): boolean {
  return /\b(appointment|book(?:ing)?|schedule|consultation|see a doctor)\b/i.test(text)
}

function nextDates(count = 4) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const todayUtc = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day))
  const output: Array<{ value: string; title: string; description: string }> = []
  for (let offset = 1; offset <= count; offset++) {
    const date = new Date(todayUtc + offset * 86400000)
    const value = date.toISOString().slice(0, 10)
    const title = new Intl.DateTimeFormat('en-PK', {
      timeZone: 'Asia/Karachi', weekday: 'short', day: 'numeric', month: 'short',
    }).format(date)
    output.push({ value, title, description: 'Available appointment date' })
  }
  return output
}

function timeLabel(hour: number): string {
  const suffix = hour >= 12 ? 'PM' : 'AM'
  return String(hour % 12 || 12) + ':00 ' + suffix
}

async function attachSession(
  args: DispatchArgs,
  messageId: string,
  step: BookingSession['step'],
  state: BookingState,
) {
  const db = supabaseAdmin()
  const { data: message, error: readError } = await db.from('messages')
    .select('id,interactive_payload')
    .eq('conversation_id', args.conversationId)
    .eq('message_id', messageId)
    .maybeSingle()
  if (readError || !message) throw new Error('Could not persist appointment selection state.')
  const payload = message.interactive_payload && typeof message.interactive_payload === 'object'
    ? { ...message.interactive_payload }
    : {}
  payload.appointment_booking = {
    step,
    state,
    expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  }
  const { error } = await db.from('messages').update({ interactive_payload: payload }).eq('id', message.id)
  if (error) throw new Error('Could not persist appointment selection state: ' + error.message)
}

async function findSession(args: DispatchArgs): Promise<BookingSession | null> {
  const { data, error } = await supabaseAdmin().from('messages')
    .select('id,message_id,interactive_payload,created_at')
    .eq('conversation_id', args.conversationId)
    .eq('sender_type', 'bot')
    .order('created_at', { ascending: false })
    .limit(12)
  if (error || !data) return null
  const now = Date.now()
  for (const row of data) {
    const saved = row.interactive_payload?.appointment_booking
    if (!saved || saved.completed || !saved.step || !saved.state || !saved.expires_at) continue
    if (new Date(saved.expires_at).getTime() <= now) continue
    return {
      rowId: row.id,
      messageId: row.message_id,
      step: saved.step,
      state: saved.state,
      expires_at: saved.expires_at,
    }
  }
  return null
}

async function finishSession(session: BookingSession) {
  const { data: message } = await supabaseAdmin().from('messages')
    .select('id,interactive_payload')
    .eq('id', session.rowId)
    .maybeSingle()
  if (!message) return
  const payload = message.interactive_payload && typeof message.interactive_payload === 'object'
    ? { ...message.interactive_payload }
    : {}
  delete payload.appointment_booking
  await supabaseAdmin().from('messages').update({ interactive_payload: payload }).eq('id', session.rowId)
}

async function sendText(args: DispatchArgs, text: string): Promise<string> {
  const result = await engineSendText({
    accountId: args.accountId,
    userId: args.userId,
    conversationId: args.conversationId,
    contactId: args.contactId,
    text,
  })
  return result.whatsapp_message_id
}

async function sendOffer(args: DispatchArgs, state: BookingState) {
  const result = await engineSendInteractiveButtons({
    accountId: args.accountId,
    userId: args.userId,
    conversationId: args.conversationId,
    contactId: args.contactId,
    bodyText: 'Would you like to book an appointment at Ultimate Esthetics?',
    buttons: [
      { id: 'ue_appointment_start', title: 'Appointment' },
      { id: 'ue_appointment_staff', title: 'Talk to staff' },
    ],
  })
  await attachSession(args, result.whatsapp_message_id, 'offer', state)
}

async function sendDoctors(args: DispatchArgs, state: BookingState) {
  const result = await connector<{
    ok: boolean
    doctors: Array<{ id: number; name: string; title?: string }>
  }>({ action: 'doctors' })
  const doctors = (result.doctors || []).slice(0, 10)
  if (!doctors.length) {
    await sendText(args, 'There are currently no doctors available for online booking. I can pass your request to the receptionist.')
    return
  }
  state.doctors = doctors
  const sent = await engineSendInteractiveList({
    accountId: args.accountId,
    userId: args.userId,
    conversationId: args.conversationId,
    contactId: args.contactId,
    bodyText: 'Please choose your doctor.',
    buttonLabel: 'Choose doctor',
    sections: [{
      title: 'Available doctors',
      rows: doctors.map((doctor) => ({
        id: 'ue_doctor_' + doctor.id,
        title: doctor.name.slice(0, 24),
        description: (doctor.title || 'Consultation').slice(0, 72),
      })),
    }],
  })
  await attachSession(args, sent.whatsapp_message_id, 'doctor', state)
}

async function sendDates(args: DispatchArgs, state: BookingState) {
  const sent = await engineSendInteractiveList({
    accountId: args.accountId,
    userId: args.userId,
    conversationId: args.conversationId,
    contactId: args.contactId,
    bodyText: 'Please select a date for ' + (state.doctor_name || 'your appointment') + '.',
    buttonLabel: 'Select date',
    sections: [{
      title: 'Next available dates',
      rows: nextDates(4).map((date) => ({
        id: 'ue_date_' + date.value,
        title: date.title.slice(0, 24),
        description: date.description,
      })),
    }],
  })
  await attachSession(args, sent.whatsapp_message_id, 'date', state)
}

async function sendTimes(args: DispatchArgs, state: BookingState) {
  const result = await connector<{ ok: boolean; available_slots: number[] }>({
    action: 'slots',
    doctor_id: state.doctor_id,
    date: state.date,
  })
  const slots = (result.available_slots || []).slice(0, 10)
  if (!slots.length) {
    await sendText(args, 'Sorry, there are no available times on that date. Please choose another date.')
    await sendDates(args, state)
    return
  }
  const sent = await engineSendInteractiveList({
    accountId: args.accountId,
    userId: args.userId,
    conversationId: args.conversationId,
    contactId: args.contactId,
    bodyText: 'Available times on ' + state.date + '. Please select one.',
    buttonLabel: 'Select time',
    sections: [{
      title: 'Available times',
      rows: slots.map((hour) => ({
        id: 'ue_time_' + hour,
        title: timeLabel(hour),
        description: 'Available',
      })),
    }],
  })
  await attachSession(args, sent.whatsapp_message_id, 'time', state)
}

async function submitBooking(args: DispatchArgs, state: BookingState, session: BookingSession) {
  const { data: contact, error } = await supabaseAdmin()
    .from('contacts')
    .select('phone')
    .eq('id', args.contactId)
    .eq('account_id', args.accountId)
    .maybeSingle()
  if (error || !contact?.phone || !state.patient_name || !state.doctor_id || !state.date || !state.time) {
    await sendText(args, 'I need your name and WhatsApp phone number before I can submit the appointment. Please contact our receptionist for help.')
    return
  }
  const phone = String(contact.phone).startsWith('+')
    ? String(contact.phone)
    : '+' + String(contact.phone).replace(/\D/g, '')
  const { data: history } = await supabaseAdmin().from('messages')
    .select('sender_type,content_type,content_text,created_at')
    .eq('conversation_id', args.conversationId)
    .order('created_at', { ascending: false })
    .limit(12)
  const transcript = (history || []).reverse().map((message) => {
    const speaker = message.sender_type === 'customer' ? 'Patient' : message.sender_type === 'agent' ? 'Receptionist' : 'AI'
    const body = message.content_text || '[' + message.content_type + ' message]'
    return speaker + ': ' + body
  }).join('\\n').slice(-8000)
  const externalId = 'crm-' + (state.booking_nonce || crypto.randomUUID())
  let result: {
    ok: boolean
    duplicate?: boolean
    appointment: { id: number; status: string; date: string; time: string }
  }
  try {
    result = await connector<{
      ok: boolean
      duplicate?: boolean
      appointment: { id: number; status: string; date: string; time: string }
    }>({
      action: 'book',
      external_booking_id: externalId,
      name: state.patient_name,
      phone,
      doctor_id: state.doctor_id,
      date: state.date,
      time: state.time,
      treatment: state.treatment || 'WhatsApp appointment request',
      conversation_transcript: transcript,
    })
  } catch (error) {
    if (/booked|no longer available|slot/i.test(error instanceof Error ? error.message : String(error))) {
      await finishSession(session)
      await sendText(args, 'That time was just taken. Here are the remaining available times.')
      await sendTimes(args, state)
      return
    }
    throw error
  }
  await finishSession(session)
  await sendText(
    args,
    'Your appointment request has been submitted successfully.\n\nDoctor: ' +
      state.doctor_name + '\nDate: ' + state.date + '\nTime: ' + timeLabel(state.time) +
      '\nReference: UE-' + result.appointment.id +
      '\nStatus: Pending confirmation\n\nOur receptionist will review and confirm your request.',
  )
}

export async function dispatchInboundToAppointmentBooking(args: DispatchArgs): Promise<boolean> {
  if (!connectorConfig(args.accountId)) return false
  try {
    const { data: aiConfig } = await supabaseAdmin().from('ai_configs')
      .select('is_active,auto_reply_enabled')
      .eq('account_id', args.accountId)
      .maybeSingle()
    if (!aiConfig?.is_active || !aiConfig.auto_reply_enabled) return false
    let session = await findSession(args)
    const text = args.text.trim()
    const reply = args.interactiveReplyId || ''

    if (!session) {
      if (!isAppointmentIntent(text)) return false
      const { data: contact } = await supabaseAdmin().from('contacts').select('name')
        .eq('id', args.contactId).eq('account_id', args.accountId).maybeSingle()
      await sendOffer(args, {
        booking_nonce: crypto.randomUUID(),
        patient_name: contact?.name || undefined,
      })
      return true
    }

    const state = session.state || {}
    if (session.step === 'offer') {
      if (reply === 'ue_appointment_staff') {
        await finishSession(session)
        await supabaseAdmin().from('conversations').update({ ai_autoreply_disabled: true })
          .eq('id', args.conversationId).eq('account_id', args.accountId)
        await sendText(args, 'I will pass this conversation to our receptionist. They will assist you shortly.')
        return true
      }
      if (reply !== 'ue_appointment_start' && !isAppointmentIntent(text)) return true
      await finishSession(session)
      await sendDoctors(args, state)
      return true
    }

    if (session.step === 'doctor') {
      const doctorId = Number(reply.replace('ue_doctor_', ''))
      const doctor = state.doctors?.find((item) => item.id === doctorId)
      if (!doctor) {
        await sendText(args, 'Please choose a doctor using the list above.')
        return true
      }
      state.doctor_id = doctor.id
      state.doctor_name = doctor.name
      await finishSession(session)
      await sendDates(args, state)
      return true
    }

    if (session.step === 'date') {
      const date = reply.startsWith('ue_date_') ? reply.slice('ue_date_'.length) : ''
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        await sendText(args, 'Please select a date using the list above.')
        return true
      }
      state.date = date
      await finishSession(session)
      await sendTimes(args, state)
      return true
    }

    if (session.step === 'time') {
      const hour = Number(reply.replace('ue_time_', ''))
      if (!Number.isInteger(hour) || hour < 11 || hour > 19) {
        await sendText(args, 'Please select a time using the list above.')
        return true
      }
      state.time = hour
      if (!state.patient_name || state.patient_name.toLowerCase() === 'whatsapp user') {
        const messageId = await sendText(args, 'Please type your full name to complete the appointment request.')
        await finishSession(session)
        await attachSession(args, messageId, 'name', state)
      } else {
        await submitBooking(args, state, session)
      }
      return true
    }

    if (session.step === 'name') {
      const name = text.slice(0, 120).trim()
      if (name.length < 2) {
        await sendText(args, 'Please enter your full name.')
        return true
      }
      state.patient_name = name
      await submitBooking(args, state, session)
      return true
    }
    return false
  } catch (error) {
    console.error('[appointment booking] dispatch failed:', error)
    await sendText(args, 'Appointment booking is temporarily unavailable. Our receptionist can assist you in this chat.')
    return true
  }
}
