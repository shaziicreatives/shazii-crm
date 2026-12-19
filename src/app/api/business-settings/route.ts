import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/neon/admin-client'

const SETTINGS_FIELDS = [
  'display_name',
  'business_type',
  'description',
  'phone',
  'email',
  'address',
  'website',
  'timezone',
  'booking_enabled',
] as const

export async function GET() {
  try {
    const { accountId } = await requireRole('viewer')
    const db = supabaseAdmin()
    const [settings, services, staff, hours] = await Promise.all([
      db.from('business_settings').select('*').eq('account_id', accountId).maybeSingle(),
      db.from('business_services').select('*').eq('account_id', accountId).order('name'),
      db.from('business_staff').select('*').eq('account_id', accountId).order('display_name'),
      db.from('business_hours').select('*').eq('account_id', accountId).order('weekday'),
    ])
    const failed = [settings.error, services.error, staff.error, hours.error].find(Boolean)
    if (failed) {
      console.error('[business settings] load failed:', failed)
      return NextResponse.json({ error: 'Could not load business settings.' }, { status: 500 })
    }
    return NextResponse.json({
      settings: settings.data,
      services: services.data ?? [],
      staff: staff.data ?? [],
      hours: hours.data ?? [],
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function PUT(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = await request.json().catch(() => null) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })

    const values: Record<string, unknown> = { account_id: accountId, updated_at: new Date().toISOString() }
    for (const field of SETTINGS_FIELDS) {
      if (body[field] === undefined) continue
      if (field === 'booking_enabled') {
        if (typeof body[field] !== 'boolean') return NextResponse.json({ error: 'booking_enabled must be true or false.' }, { status: 400 })
        values[field] = body[field]
        continue
      }
      if (typeof body[field] !== 'string' && body[field] !== null) {
        return NextResponse.json({ error: field + ' must be text.' }, { status: 400 })
      }
      const value = typeof body[field] === 'string' ? body[field].trim() : null
      values[field] = value ? value.slice(0, field === 'description' ? 4000 : 500) : null
    }

    if (typeof values.timezone === 'string') {
      try {
        new Intl.DateTimeFormat('en', { timeZone: values.timezone })
      } catch {
        return NextResponse.json({ error: 'Please provide a valid IANA timezone.' }, { status: 400 })
      }
    }

    const { data, error } = await supabaseAdmin().from('business_settings')
      .upsert(values, { onConflict: 'account_id' }).select('*').single()
    if (error || !data) {
      console.error('[business settings] save failed:', error)
      return NextResponse.json({ error: 'Could not save business settings.' }, { status: 500 })
    }
    return NextResponse.json({ settings: data })
  } catch (error) {
    return toErrorResponse(error)
  }
}
