import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/neon/admin-client'

const SOURCES = new Set(['manual', 'whatsapp', 'website', 'api'])

function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

export async function GET(request: Request) {
  try {
    const { accountId } = await requireRole('viewer')
    const { searchParams } = new URL(request.url)
    const from = searchParams.get('from')
    const to = searchParams.get('to')
    const status = searchParams.get('status')
    const limit = Math.min(200, Math.max(1, Number(searchParams.get('limit')) || 100))

    const db = supabaseAdmin()
    let query = db.from('appointments')
      .select('*, business_services(name, duration_minutes), business_staff(display_name)')
      .eq('account_id', accountId)
      .order('starts_at', { ascending: true })
      .limit(limit)

    if (from && validDate(from)) query = query.gte('starts_at', from)
    if (to && validDate(to)) query = query.lt('starts_at', to)
    if (status && ['pending', 'confirmed', 'completed', 'cancelled', 'rejected', 'no_show'].includes(status)) {
      query = query.eq('status', status)
    }

    const { data, error } = await query
    if (error) {
      console.error('[appointments] list failed:', error)
      return NextResponse.json({ error: 'Could not load appointments.' }, { status: 500 })
    }
    return NextResponse.json({ appointments: data ?? [] })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const body = await request.json().catch(() => null) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })

    const customerName = typeof body.customer_name === 'string' ? body.customer_name.trim().slice(0, 160) : ''
    const customerPhone = typeof body.customer_phone === 'string' ? body.customer_phone.trim().slice(0, 40) : ''
    if (customerName.length < 2 || customerPhone.length < 5) {
      return NextResponse.json({ error: 'Customer name and phone number are required.' }, { status: 400 })
    }
    if (!validDate(body.starts_at)) {
      return NextResponse.json({ error: 'A valid appointment start time is required.' }, { status: 400 })
    }

    const db = supabaseAdmin()
    let duration = 30
    if (typeof body.service_id === 'string' && body.service_id) {
      const { data: service, error } = await db.from('business_services')
        .select('id, duration_minutes')
        .eq('id', body.service_id)
        .eq('account_id', accountId)
        .eq('is_active', true)
        .maybeSingle()
      if (error || !service) {
        return NextResponse.json({ error: 'Selected service was not found or is inactive.' }, { status: 400 })
      }
      duration = service.duration_minutes
    }

    const start = new Date(body.starts_at)
    const end = validDate(body.ends_at) ? new Date(body.ends_at) : new Date(start.getTime() + duration * 60_000)
    if (end <= start || end.getTime() - start.getTime() > 24 * 60 * 60_000) {
      return NextResponse.json({ error: 'Appointment duration is invalid.' }, { status: 400 })
    }

    const staffId = typeof body.staff_id === 'string' && body.staff_id ? body.staff_id : null
    if (staffId) {
      const { data: staff } = await db.from('business_staff').select('id')
        .eq('id', staffId).eq('account_id', accountId).eq('is_active', true).maybeSingle()
      if (!staff) return NextResponse.json({ error: 'Selected staff member was not found or is inactive.' }, { status: 400 })
    }

    const contactId = typeof body.contact_id === 'string' && body.contact_id ? body.contact_id : null
    if (contactId) {
      const { data: contact } = await db.from('contacts').select('id')
        .eq('id', contactId).eq('account_id', accountId).maybeSingle()
      if (!contact) return NextResponse.json({ error: 'Selected contact does not belong to this account.' }, { status: 400 })
    }

    const status = body.status === 'confirmed' ? 'confirmed' : 'pending'
    const source = typeof body.source === 'string' && SOURCES.has(body.source) ? body.source : 'manual'
    const { data: appointment, error } = await db.from('appointments').insert({
      account_id: accountId,
      contact_id: contactId,
      service_id: typeof body.service_id === 'string' ? body.service_id : null,
      staff_id: staffId,
      customer_name: customerName,
      customer_phone: customerPhone,
      customer_email: typeof body.customer_email === 'string' ? body.customer_email.trim().slice(0, 254) : null,
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      timezone: typeof body.timezone === 'string' && body.timezone.length <= 80 ? body.timezone : 'UTC',
      status,
      source,
      notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 4000) : null,
      created_by: userId,
    }).select('*').single()

    if (error || !appointment) {
      if (error?.code === '23P01') {
        return NextResponse.json({ error: 'This time slot is already booked. Please choose another time.' }, { status: 409 })
      }
      console.error('[appointments] create failed:', error)
      return NextResponse.json({ error: 'Could not create appointment.' }, { status: 500 })
    }

    const { error: eventError } = await db.from('appointment_events').insert({
      account_id: accountId,
      appointment_id: appointment.id,
      event_type: 'created',
      description: 'Appointment created',
      created_by: userId,
      metadata: { source },
    })
    if (eventError) console.error('[appointments] event log failed:', eventError)

    return NextResponse.json({ appointment }, { status: 201 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
