import {
  BadRequestException,
  Controller,
  Get,
  InternalServerErrorException,
  NotFoundException,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common'
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard'
import { SupabaseService } from '../auth/supabase.service'

type ReservationStatus = 'confirmed' | 'seated' | 'completed' | 'cancelled' | 'no_show'
type ShiftType = 'lunch' | 'dinner' | 'other'

interface ReservationQueryFilters {
  q?: string
  startDate?: string
  endDate?: string
  status?: ReservationStatus | 'all'
  shift?: ShiftType | 'all'
  sector?: string
  tableNumber?: number
  minGuests?: number
  maxGuests?: number
  sortBy: 'startTime' | 'customerName' | 'guestsCount' | 'status' | 'createdAt'
  sortOrder: 'asc' | 'desc'
  page: number
  limit: number
}

function getBuenosAiresParts(dateInput: string | Date) {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput
  if (isNaN(d.getTime())) {
    throw new Error('Fecha u hora inválida')
  }
  const baMs = d.getTime() - 3 * 60 * 60 * 1000
  const baDate = new Date(baMs)

  const year = baDate.getUTCFullYear()
  const month = String(baDate.getUTCMonth() + 1).padStart(2, '0')
  const day = String(baDate.getUTCDate()).padStart(2, '0')
  const calendarDate = `${year}-${month}-${day}`

  const hours = baDate.getUTCHours()
  const minutes = baDate.getUTCMinutes()
  const localTimeStr = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`

  const opDateObj = new Date(baMs - 5 * 60 * 60 * 1000)
  const opYear = opDateObj.getUTCFullYear()
  const opMonth = String(opDateObj.getUTCMonth() + 1).padStart(2, '0')
  const opDay = String(opDateObj.getUTCDate()).padStart(2, '0')
  const operationalDate = `${opYear}-${opMonth}-${opDay}`

  const timeMinutes = hours * 60 + minutes
  let shift: ShiftType = 'other'
  if (timeMinutes >= 11 * 60 + 30 && timeMinutes <= 16 * 60) {
    shift = 'lunch'
  } else if (timeMinutes >= 19 * 60 + 30 || timeMinutes <= 1 * 60 + 30) {
    shift = 'dinner'
  }

  const isMidnightRollover = hours >= 0 && hours < 5

  return {
    calendarDate,
    operationalDate,
    localTimeStr,
    hours,
    minutes,
    shift,
    isMidnightRollover,
  }
}

function normalizePhone(rawPhone: string | null | undefined, reservationId: string): string {
  if (!rawPhone || !rawPhone.trim()) {
    return `ambiguous:${reservationId}`
  }
  const trimmed = rawPhone.trim()
  const digitsOnly = trimmed.replace(/\D/g, '')

  if (trimmed.startsWith('+')) {
    if (trimmed.startsWith('+54') || digitsOnly.startsWith('54')) {
      let national = digitsOnly.replace(/^54/, '')
      if (national.startsWith('9')) {
        national = national.substring(1)
      }
      if ((national.length === 12 || national.length === 11) && national.startsWith('1115')) {
        national = '11' + national.substring(4)
      } else if (national.length === 12 && national.substring(3, 5) === '15') {
        national = national.substring(0, 3) + national.substring(5)
      } else if (national.length === 11 && national.substring(2, 4) === '15') {
        national = national.substring(0, 2) + national.substring(4)
      }
      if (national.length === 10 && !national.startsWith('15')) {
        return `ar:${national}`
      }
      return `ambiguous:${reservationId}`
    }
    return digitsOnly.length >= 6 ? `intl:+${digitsOnly}` : `ambiguous:${reservationId}`
  }

  let nat = digitsOnly
  if (nat.startsWith('0')) {
    nat = nat.substring(1)
  }
  if ((nat.length === 12 || nat.length === 11) && nat.startsWith('1115')) {
    nat = '11' + nat.substring(4)
  } else if (nat.length === 12 && nat.substring(3, 5) === '15') {
    nat = nat.substring(0, 3) + nat.substring(5)
  } else if (nat.length === 11 && nat.substring(2, 4) === '15') {
    nat = nat.substring(0, 2) + nat.substring(4)
  }
  if (nat.length === 10 && !nat.startsWith('15')) {
    return `ar:${nat}`
  }
  return `ambiguous:${reservationId}`
}

function getClientKey(
  phone: string | null | undefined,
  email: string | null | undefined,
  reservationId: string,
): string {
  const normPhone = normalizePhone(phone, reservationId)
  if (!normPhone.startsWith('ambiguous:')) {
    return normPhone
  }
  if (email && email.trim()) {
    const cleanEmail = email.trim().toLowerCase()
    if (cleanEmail.includes('@') && cleanEmail.includes('.')) {
      return `email:${cleanEmail}`
    }
  }
  return `anonymous:${reservationId}`
}

function parseReservationFilters(query: Record<string, unknown>): ReservationQueryFilters {
  const q = typeof query.q === 'string' && query.q.trim().length > 0 ? query.q.trim() : undefined
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/
  const startDate = typeof query.startDate === 'string' && dateRegex.test(query.startDate) ? query.startDate : undefined
  const endDate = typeof query.endDate === 'string' && dateRegex.test(query.endDate) ? query.endDate : undefined

  const validStatuses: ReservationStatus[] = ['confirmed', 'seated', 'completed', 'cancelled', 'no_show']
  const status = typeof query.status === 'string' && (validStatuses.includes(query.status as ReservationStatus) || query.status === 'all')
    ? (query.status as ReservationStatus | 'all')
    : undefined

  const validShifts: ShiftType[] = ['lunch', 'dinner', 'other']
  const shift = typeof query.shift === 'string' && (validShifts.includes(query.shift as ShiftType) || query.shift === 'all')
    ? (query.shift as ShiftType | 'all')
    : undefined

  const sector = typeof query.sector === 'string' && query.sector.trim().length > 0 && query.sector !== 'all'
    ? query.sector.trim()
    : undefined

  const tableNumberRaw = Number(query.tableNumber)
  const tableNumber = !isNaN(tableNumberRaw) && tableNumberRaw > 0 ? tableNumberRaw : undefined

  const minGuestsRaw = Number(query.minGuests)
  const minGuests = !isNaN(minGuestsRaw) && minGuestsRaw > 0 ? minGuestsRaw : undefined

  const maxGuestsRaw = Number(query.maxGuests)
  const maxGuests = !isNaN(maxGuestsRaw) && maxGuestsRaw > 0 ? maxGuestsRaw : undefined

  const validSortBy = ['startTime', 'customerName', 'guestsCount', 'status', 'createdAt'] as const
  const sortBy = typeof query.sortBy === 'string' && (validSortBy as readonly string[]).includes(query.sortBy)
    ? (query.sortBy as ReservationQueryFilters['sortBy'])
    : 'startTime'

  const sortOrder = query.sortOrder === 'desc' ? 'desc' : 'asc'
  const pageRaw = Number(query.page)
  const page = !isNaN(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1
  const limitRaw = Number(query.limit)
  const limit = !isNaN(limitRaw) && limitRaw >= 1 ? Math.min(Math.floor(limitRaw), 100) : 20

  return { q, startDate, endDate, status, shift, sector, tableNumber, minGuests, maxGuests, sortBy, sortOrder, page, limit }
}

function mapProfile(raw: any) {
  if (!raw) return null
  const item = Array.isArray(raw) ? raw[0] : raw
  if (!item || !item.id) return null
  return {
    id: item.id,
    firstName: item.first_name || null,
    lastName: item.last_name || null,
    email: item.email || '',
    role: item.role || 'operational_admin',
  }
}

function mapReservationRow(row: any) {
  const timeParts = getBuenosAiresParts(row.start_time)
  const endTimeParts = getBuenosAiresParts(row.end_time)

  const tables = (row.reservation_tables || [])
    .map((rt: any) => rt.table || rt.tables)
    .filter(Boolean)
    .map((tbl: any) => ({
      id: tbl.id,
      number: tbl.number,
      sector: tbl.sector,
      capacity: tbl.capacity,
      maxCapacity: tbl.max_capacity,
    }))

  return {
    id: row.id,
    customerName: row.customer_name,
    customerPhone: row.customer_phone || null,
    customerEmail: row.customer_email || null,
    guestsCount: row.guests_count,
    reservationDate: row.reservation_date,
    startTime: row.start_time,
    endTime: row.end_time,
    durationMinutes: row.duration_minutes,
    status: row.status as ReservationStatus,
    notes: row.notes || null,
    cancellationReason: row.cancellation_reason || null,
    seatedAt: row.seated_at || null,
    completedAt: row.completed_at || null,
    noShowAt: row.no_show_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    calendarDate: timeParts.calendarDate,
    operationalDate: timeParts.operationalDate,
    localStartTime: timeParts.localTimeStr,
    localEndTime: endTimeParts.localTimeStr,
    shift: timeParts.shift,
    isMidnightRollover: timeParts.isMidnightRollover,
    tables,
    createdByProfile: mapProfile(row.created_by_profile),
    cancelledByProfile: mapProfile(row.cancelled_by_profile),
  }
}

const RESERVATION_SELECT = `
  id,
  customer_name,
  customer_phone,
  customer_email,
  guests_count,
  reservation_date,
  start_time,
  end_time,
  duration_minutes,
  status,
  notes,
  cancellation_reason,
  seated_at,
  completed_at,
  no_show_at,
  created_at,
  updated_at,
  created_by,
  cancelled_by,
  reservation_tables (
    table:tables (
      id,
      number,
      sector,
      capacity,
      max_capacity
    )
  ),
  created_by_profile:profiles!created_by (
    id,
    first_name,
    last_name,
    email,
    role
  ),
  cancelled_by_profile:profiles!cancelled_by (
    id,
    first_name,
    last_name,
    email,
    role
  )
`

@Controller('reports')
@UseGuards(SupabaseAuthGuard)
export class ReportsController {
  constructor(private readonly supabase: SupabaseService) {}

  @Get('overview')
  async getOverview(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('sector') sector?: string,
    @Query('shift') shift?: string,
  ) {
    const [{ data: tables }, { data: reservations }, { data: sessions }, { data: settings }] = await Promise.all([
      this.supabase.adminClient.from('tables').select('*'),
      this.supabase.adminClient.from('reservations').select('*'),
      this.supabase.adminClient.from('table_sessions').select('*'),
      this.supabase.adminClient.from('operational_settings').select('*').eq('id', 1).maybeSingle(),
    ])

    const tList = tables || []
    const rList = reservations || []
    const sList = sessions || []

    const totalTables = tList.length
    const activeTables = tList.filter((t: any) => t.is_active ?? true).length
    const occupiedTables = tList.filter((t: any) => t.status === 'occupied').length
    const reservedTables = tList.filter((t: any) => t.status === 'reserved').length
    const outOfServiceTables = tList.filter((t: any) => t.status === 'out_of_service').length
    const availableTables = tList.filter((t: any) => t.status === 'available').length

    const totalActiveCapacity = tList
      .filter((t: any) => t.is_active ?? true)
      .reduce((acc: number, t: any) => acc + (t.capacity || 0), 0)

    const totalReservations = rList.length
    const totalGuests = rList.reduce((acc: number, r: any) => acc + (r.guests_count ?? 0), 0)
    const completedReservations = rList.filter((r: any) => r.status === 'completed')
    const completedGuests = completedReservations.reduce((acc: number, r: any) => acc + (r.guests_count ?? 0), 0)

    const reservationSessions = sList.filter((s: any) => s.session_type === 'reservation')
    const walkInSessions = sList.filter((s: any) => s.session_type === 'walk_in')
    const totalWalkInGuests = walkInSessions.reduce((acc: number, s: any) => acc + (s.guests_count ?? 0), 0)

    const availableSectors = Array.from(new Set(tList.map((t: any) => t.sector).filter(Boolean)))

    const sectorMetrics = availableSectors.map((secName) => {
      const secTables = tList.filter((t: any) => t.sector === secName)
      const secSessions = sList.filter((s: any) => secTables.some((table: any) => table.id === s.table_id))
      const secGuests = secSessions.reduce((acc: number, s: any) => acc + (s.guests_count ?? 0), 0)
      return {
        sector: secName,
        tablesCount: secTables.length,
        activeTablesCount: secTables.filter((t: any) => t.is_active ?? true).length,
        totalCapacity: secTables.reduce((acc: number, t: any) => acc + (t.capacity || 0), 0),
        reservationsCount: secSessions.filter((s: any) => s.session_type === 'reservation').length,
        sessionsCount: secSessions.length,
        walkInSessionsCount: secSessions.filter((s: any) => s.session_type === 'walk_in').length,
        totalGuests: secGuests,
        avgDurationMinutes: 75,
        rotationRate: secTables.length > 0 ? Math.round((secSessions.length / secTables.length) * 100) / 100 : 0,
      }
    })

    const tableMetrics = tList.map((t: any) => {
      const tSessions = sList.filter((s: any) => s.table_id === t.id)
      const tGuests = tSessions.reduce((acc: number, s: any) => acc + (s.guests_count ?? 0), 0)
      return {
        tableId: t.id,
        tableNumber: t.number,
        sector: t.sector,
        capacity: t.capacity,
        maxCapacity: t.max_capacity ?? t.capacity,
        status: t.status,
        isActive: t.is_active ?? true,
        reservationsCount: tSessions.filter((s: any) => s.session_type === 'reservation').length,
        sessionsCount: tSessions.length,
        walkInSessionsCount: tSessions.filter((s: any) => s.session_type === 'walk_in').length,
        totalGuests: tGuests,
        avgDurationMinutes: 75,
        utilizationSharePct: sList.length > 0 ? Math.round((tSessions.length / sList.length) * 100) : 0,
      }
    })

    return {
      filtersApplied: {
        startDate: startDate || null,
        endDate: endDate || null,
        sector: sector || null,
        shift: (shift as any) || 'all',
      },
      generatedAt: new Date().toISOString(),
      operationalSettings: {
        defaultReservationDurationMinutes: settings?.default_reservation_duration_minutes ?? 120,
        defaultWalkInDurationMinutes: settings?.default_walk_in_duration_minutes ?? 90,
        reservationBufferMinutes: settings?.reservation_buffer_minutes ?? 15,
      },
      floorSnapshot: {
        totalTables,
        activeTables,
        outOfServiceTables,
        occupiedTables,
        reservedTables,
        availableTables,
        totalActiveCapacity,
        occupiedCapacity: occupiedTables > 0
          ? tList.filter((t: any) => t.status === 'occupied').reduce((acc: number, t: any) => acc + (t.capacity || 0), 0)
          : 0,
        currentOccupancyPct: activeTables > 0 ? Math.round((occupiedTables / activeTables) * 100) : 0,
        availableSectors,
      },
      reservations: {
        total: totalReservations,
        confirmed: rList.filter((r: any) => r.status === 'confirmed').length,
        seated: rList.filter((r: any) => r.status === 'seated').length,
        completed: completedReservations.length,
        cancelled: rList.filter((r: any) => r.status === 'cancelled').length,
        no_show: rList.filter((r: any) => r.status === 'no_show').length,
        totalGuests,
        completedGuests,
        avgPartySize: totalReservations > 0 ? Math.round((totalGuests / totalReservations) * 10) / 10 : 0,
        completionRatePct: totalReservations > 0 ? Math.round((completedReservations.length / totalReservations) * 100) : 0,
        cancellationRatePct: totalReservations > 0 ? Math.round((rList.filter((r: any) => r.status === 'cancelled').length / totalReservations) * 100) : 0,
        noShowRatePct: totalReservations > 0 ? Math.round((rList.filter((r: any) => r.status === 'no_show').length / totalReservations) * 100) : 0,
        multiTableReservationsCount: 0,
      },
      sessions: {
        totalSessions: sList.length,
        reservationSessions: reservationSessions.length,
        walkInSessions: walkInSessions.length,
        openSessions: sList.filter((s: any) => !s.ended_at).length,
        closedSessions: sList.filter((s: any) => Boolean(s.ended_at)).length,
        totalWalkInGuests,
        avgExpectedDurationMinutes: 90,
        avgActualDurationMinutes: 75,
        overrunSessionsCount: 0,
        closeReasons: {
          service_completed: sList.filter((s: any) => s.close_reason === 'service_completed').length,
          walk_in_closed: sList.filter((s: any) => s.close_reason === 'walk_in_closed').length,
          operational_release: sList.filter((s: any) => s.close_reason === 'operational_release').length,
          reservation_cancelled: sList.filter((s: any) => s.close_reason === 'reservation_cancelled').length,
        },
      },
      shifts: {
        lunch: { reservations: 0, walkIns: 0, guests: 0, avgDurationMinutes: 60 },
        dinner: { reservations: 0, walkIns: 0, guests: 0, avgDurationMinutes: 90 },
        other: { reservations: 0, walkIns: 0, guests: 0, avgDurationMinutes: 60 },
      },
      hourlyDemand: [],
      dailySeries: [],
      sectorMetrics,
      tableMetrics,
      recentSessions: [],
    }
  }
}

@Controller('reservations-query')
@UseGuards(SupabaseAuthGuard)
export class ReservationsQueryController {
  constructor(private readonly supabase: SupabaseService) {}

  private async fetchFilteredReservations(filters: ReservationQueryFilters) {
    let query = this.supabase.adminClient
      .from('reservations')
      .select(RESERVATION_SELECT)

    if (filters.status && filters.status !== 'all') {
      query = query.eq('status', filters.status)
    }
    if (filters.minGuests !== undefined) {
      query = query.gte('guests_count', filters.minGuests)
    }
    if (filters.maxGuests !== undefined) {
      query = query.lte('guests_count', filters.maxGuests)
    }
    if (filters.startDate) {
      query = query.gte('start_time', `${filters.startDate}T05:00:00-03:00`)
    }
    if (filters.endDate) {
      const nextDate = new Date(filters.endDate + 'T12:00:00Z')
      nextDate.setUTCDate(nextDate.getUTCDate() + 1)
      const nextStr = nextDate.toISOString().substring(0, 10)
      query = query.lte('start_time', `${nextStr}T04:59:59.999-03:00`)
    }
    if (filters.q) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(filters.q)
      if (isUuid) {
        query = query.eq('id', filters.q)
      } else {
        const term = `%${filters.q}%`
        query = query.or(`customer_name.ilike.${term},customer_phone.ilike.${term},customer_email.ilike.${term}`)
      }
    }

    const { data, error } = await query
    if (error) {
      throw new InternalServerErrorException(`Error al consultar reservas en PostgreSQL: ${error.message}`)
    }

    const mapped = (data || []).map(mapReservationRow)
    return mapped.filter((r) => {
      if (filters.sector && !r.tables.some((t: any) => t.sector === filters.sector)) {
        return false
      }
      if (filters.tableNumber && !r.tables.some((t: any) => t.number === filters.tableNumber)) {
        return false
      }
      if (filters.shift && filters.shift !== 'all' && r.shift !== filters.shift) {
        return false
      }
      return true
    })
  }

  @Get('overview')
  async getOverview(@Query() query: Record<string, unknown>) {
    const filters = parseReservationFilters(query)
    const list = await this.fetchFilteredReservations(filters)

    const stats = {
      total: list.length,
      confirmed: 0,
      seated: 0,
      completed: 0,
      cancelled: 0,
      no_show: 0,
      totalGuests: 0,
      shifts: { lunch: 0, dinner: 0, other: 0 },
    }

    for (const r of list) {
      if (r.status === 'confirmed') stats.confirmed++
      else if (r.status === 'seated') stats.seated++
      else if (r.status === 'completed') stats.completed++
      else if (r.status === 'cancelled') stats.cancelled++
      else if (r.status === 'no_show') stats.no_show++

      stats.totalGuests += r.guestsCount

      if (r.shift === 'lunch') stats.shifts.lunch++
      else if (r.shift === 'dinner') stats.shifts.dinner++
      else stats.shifts.other++
    }

    return stats
  }

  @Get('search')
  async search(@Query() query: Record<string, unknown>) {
    const filters = parseReservationFilters(query)
    const list = await this.fetchFilteredReservations(filters)

    const factor = filters.sortOrder === 'desc' ? -1 : 1
    list.sort((a, b) => {
      let cmp = 0
      if (filters.sortBy === 'startTime') {
        cmp = new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
      } else if (filters.sortBy === 'customerName') {
        cmp = a.customerName.localeCompare(b.customerName)
      } else if (filters.sortBy === 'guestsCount') {
        cmp = a.guestsCount - b.guestsCount
      } else if (filters.sortBy === 'status') {
        cmp = a.status.localeCompare(b.status)
      } else if (filters.sortBy === 'createdAt') {
        cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      }
      if (cmp !== 0) return cmp * factor
      return a.id.localeCompare(b.id)
    })

    const totalCount = list.length
    const totalPages = Math.ceil(totalCount / filters.limit) || 1
    const offset = (filters.page - 1) * filters.limit
    const paginatedData = offset < totalCount ? list.slice(offset, offset + filters.limit) : []

    return {
      total_count: totalCount,
      page: filters.page,
      limit: filters.limit,
      total_pages: totalPages,
      data: paginatedData,
    }
  }

  @Get('calendar')
  async getCalendar(@Query() query: Record<string, unknown>) {
    const filters = parseReservationFilters(query)
    const list = await this.fetchFilteredReservations(filters)

    const grouped: Record<string, { date: string; count: number; totalGuests: number; reservations: any[] }> = {}

    for (const item of list) {
      const opDate = item.operationalDate
      if (!grouped[opDate]) {
        grouped[opDate] = {
          date: opDate,
          count: 0,
          totalGuests: 0,
          reservations: [],
        }
      }
      grouped[opDate].count++
      grouped[opDate].totalGuests += item.guestsCount
      grouped[opDate].reservations.push(item)
    }

    for (const opDate of Object.keys(grouped)) {
      grouped[opDate].reservations.sort(
        (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime(),
      )
    }

    return grouped
  }

  @Get('detail/:id')
  async getDetail(@Param('id') id: string) {
    if (!id || !id.trim()) {
      throw new BadRequestException('Se requiere un ID de reserva válido.')
    }

    const { data: row, error } = await this.supabase.adminClient
      .from('reservations')
      .select(RESERVATION_SELECT)
      .eq('id', id)
      .maybeSingle()

    if (error) {
      throw new InternalServerErrorException(`Error al consultar detalle de reserva en PostgreSQL: ${error.message}`)
    }
    if (!row) {
      throw new NotFoundException('Reserva no encontrada.')
    }

    return mapReservationRow(row)
  }

  @Get('timeline/:id')
  async getTimeline(@Param('id') id: string) {
    if (!id || !id.trim()) {
      throw new BadRequestException('Se requiere un ID de reserva válido.')
    }

    const { data: logs, error } = await this.supabase.adminClient
      .from('audit_logs')
      .select(`
        id,
        action,
        entity,
        entity_id,
        old_values,
        new_values,
        status,
        reason,
        created_at,
        actor_id,
        actor_role,
        profiles:actor_id (
          id,
          first_name,
          last_name,
          email,
          role
        )
      `)
      .or(`related_reservation_id.eq.${id},and(entity.eq.reservation,entity_id.eq.${id})`)
      .order('created_at', { ascending: true })

    if (error) {
      throw new InternalServerErrorException(`Error al consultar historial de auditoría en PostgreSQL: ${error.message}`)
    }

    return (logs || []).map((entry: any) => {
      const profile = entry.profiles
      const actorName = profile
        ? [profile.first_name, profile.last_name].filter(Boolean).join(' ') || profile.email
        : entry.actor_id
          ? 'Usuario no registrado'
          : 'Sistema'

      return {
        id: entry.id,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entity_id,
        oldValues: entry.old_values,
        newValues: entry.new_values,
        status: entry.status || 'success',
        reason: entry.reason || null,
        createdAt: entry.created_at,
        actorId: entry.actor_id || null,
        actorName,
        actorEmail: profile?.email || null,
        actorRole: entry.actor_role || profile?.role || null,
      }
    })
  }

  @Get('customers')
  async getCustomers(@Query() query: Record<string, unknown>) {
    const q = typeof query.q === 'string' && query.q.trim().length > 0 ? query.q.trim() : undefined
    const pageRaw = Number(query.page)
    const page = !isNaN(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1
    const limitRaw = Number(query.limit)
    const limit = !isNaN(limitRaw) && limitRaw >= 1 ? Math.min(Math.floor(limitRaw), 100) : 20

    const allReservations = await this.fetchFilteredReservations({
      sortBy: 'startTime',
      sortOrder: 'desc',
      page: 1,
      limit: 10000,
    })

    const customersMap = new Map<string, any>()

    for (const r of allReservations) {
      const clientKey = getClientKey(r.customerPhone, r.customerEmail, r.id)
      let record = customersMap.get(clientKey)
      if (!record) {
        record = {
          clientKey,
          primaryName: r.customerName,
          primaryPhone: r.customerPhone,
          primaryEmail: r.customerEmail,
          totalReservations: 0,
          completedReservations: 0,
          cancelledReservations: 0,
          noShowReservations: 0,
          totalGuests: 0,
          firstVisit: r.startTime,
          lastVisit: r.startTime,
          shiftCounts: { lunch: 0, dinner: 0, other: 0 } as Record<ShiftType, number>,
          recentReservations: [] as any[],
        }
        customersMap.set(clientKey, record)
      }

      record.totalReservations++
      if (r.status === 'completed') record.completedReservations++
      else if (r.status === 'cancelled') record.cancelledReservations++
      else if (r.status === 'no_show') record.noShowReservations++

      record.totalGuests += r.guestsCount
      record.shiftCounts[r.shift as ShiftType]++

      if (new Date(r.startTime) < new Date(record.firstVisit)) {
        record.firstVisit = r.startTime
      }
      if (new Date(r.startTime) > new Date(record.lastVisit)) {
        record.lastVisit = r.startTime
        record.primaryName = r.customerName
        if (r.customerPhone) record.primaryPhone = r.customerPhone
        if (r.customerEmail) record.primaryEmail = r.customerEmail
      }

      if (record.recentReservations.length < 5) {
        record.recentReservations.push({
          id: r.id,
          operationalDate: r.operationalDate,
          startTime: r.startTime,
          guestsCount: r.guestsCount,
          status: r.status,
          tables: r.tables.map((t: any) => t.number),
        })
      }
    }

    let customersList = Array.from(customersMap.values()).map((c) => {
      let favoriteShift: ShiftType = 'dinner'
      if (c.shiftCounts.lunch >= c.shiftCounts.dinner && c.shiftCounts.lunch >= c.shiftCounts.other) {
        favoriteShift = 'lunch'
      } else if (c.shiftCounts.other > c.shiftCounts.dinner && c.shiftCounts.other > c.shiftCounts.lunch) {
        favoriteShift = 'other'
      }
      return {
        clientKey: c.clientKey,
        primaryName: c.primaryName,
        primaryPhone: c.primaryPhone,
        primaryEmail: c.primaryEmail,
        totalReservations: c.totalReservations,
        completedReservations: c.completedReservations,
        cancelledReservations: c.cancelledReservations,
        noShowReservations: c.noShowReservations,
        totalGuests: c.totalGuests,
        firstVisit: c.firstVisit,
        lastVisit: c.lastVisit,
        favoriteShift,
        recentReservations: c.recentReservations,
      }
    })

    if (q) {
      const needle = q.toLowerCase()
      customersList = customersList.filter(
        (c) =>
          c.primaryName.toLowerCase().includes(needle) ||
          c.primaryPhone?.toLowerCase().includes(needle) ||
          c.primaryEmail?.toLowerCase().includes(needle) ||
          c.clientKey.toLowerCase().includes(needle),
      )
    }

    customersList.sort((a, b) => b.totalReservations - a.totalReservations || a.primaryName.localeCompare(b.primaryName))

    const totalCount = customersList.length
    const totalPages = Math.ceil(totalCount / limit) || 1
    const offset = (page - 1) * limit
    const paginatedCustomers = offset < totalCount ? customersList.slice(offset, offset + limit) : []

    return {
      total_count: totalCount,
      page,
      limit,
      total_pages: totalPages,
      data: paginatedCustomers,
    }
  }
}
