import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/neon/admin-client'

const STATUS_EVENTS: Record<string, string> = {
  confirmed: 'confirmed',
  completed: 'completed',
  cancelled: 'cancelled',
  rejected: 'rejected',
  no_show: 'no_show',
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const { id } = await context.params
    const body = await request.json().catch(() => null) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })

    const db = supabaseAdmin()
    const { data: current, error: readError } = await db.from('appointments')
      .select('*').eq('id', id).eq('account_id', accountId).maybeSingle()
    if (readError || !current) return NextResponse.json({ error: 'Appointment not found.' }, { status: 404 })

    const update: Record<string, unknown> = { updated_at: new Date().toISOString() }
    let eventType: string | null = null
    let description = ''

    if (typeof body.status === 'string') {
      if (!['pending', 'confirmed', 'completed', 'cancelled', 'rejected', 'no_show'].includes(body.status)) {
        return NextResponse.json({ error: 'Invalid appointment status.' }, { status: 400 })
      }
      if (body.status !== current.status) {
        update.status = body.status
        eventType = body.status === 'pending' ? 'note' : (STATUS_EVENTS[body.status] ?? 'note')
        description = 'Status changed from ' + current.status + ' to ' + body.status
      }
    }

    if (body.starts_at !== undefined || body.ends_at !== undefined) {
      const startValue = body.starts_at ?? current.starts_at
      const endValue = body.ends_at ?? current.ends_at
      if (typeof startValue !== 'string' || !Number.isFinite(Date.parse(startValue)) ||
          typeof endValue !== 'string' || !Number.isFinite(Date.parse(endValue)) ||
          Date.parse(endValue) <= Date.parse(startValue)) {
        return NextResponse.json({ error: 'A valid start and end time are required for rescheduling.' }, { status: 400 })
      }
      update.starts_at = new Date(startValue).toISOString()
      update.ends_at = new Date(endValue).toISOString()
      if (update.starts_at !== current.starts_at || update.ends_at !== current.ends_at) {
        eventType = 'rescheduled'
        description = 'Appointment time changed'
      }
    }

    if (body.notes !== undefined) {
      if (typeof body.notes !== 'string' && body.notes !== null) {
        return NextResponse.json({ error: 'Notes must be text.' }, { status: 400 })
      }
      update.notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 4000) : null
      if (!eventType) {
        eventType = 'note'
        description = 'Appointment notes updated'
      }
    }

    if (Object.keys(update).length === 1) {
      return NextResponse.json({ appointment: current })
    }

    const { data: appointment, error } = await db.from('appointments')
      .update(update).eq('id', id).eq('account_id', accountId).select('*').single()

    if (error || !appointment) {
      if (error?.code === '23P01') {
        return NextResponse.json({ error: 'That time slot is already booked. Choose another time.' }, { status: 409 })
      }
      console.error('[appointments] update failed:', error)
      return NextResponse.json({ error: 'Could not update appointment.' }, { status: 500 })
    }

    if (eventType) {
      const { error: eventError } = await db.from('appointment_events').insert({
        account_id: accountId,
        appointment_id: id,
        event_type: eventType,
        description,
        created_by: userId,
      })
      if (eventError) console.error('[appointments] event log failed:', eventError)
    }

    return NextResponse.json({ appointment })
  } catch (error) {
    return toErrorResponse(error)
  }
}
