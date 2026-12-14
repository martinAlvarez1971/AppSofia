import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  InternalServerErrorException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common'
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard'
import { RolesGuard } from '../auth/roles.guard'
import { Roles } from '../auth/roles.decorator'
import { CurrentUser } from '../auth/current-user.decorator'
import { SupabaseService } from '../auth/supabase.service'
import type { AuthenticatedActor } from '../auth/auth.types'
import {
  computeRequestHash,
  extractIdempotencyKey,
  throwMappedRpcError,
} from '../common/rpc-helpers'

function mapLiveSession(s: any) {
  return {
    id: s.id,
    tableId: s.table_id,
    reservationId: s.reservation_id ?? null,
    sessionType: s.session_type,
    guestsCount: s.guests_count ?? null,
    startedAt: s.started_at,
    expectedDurationMinutes: s.expected_duration_minutes,
    estimatedEndAt: s.estimated_end_at,
    endedAt: s.ended_at ?? null,
    closeReason: s.close_reason ?? null,
    notes: s.notes ?? null,
  }
}

@Controller('tables')
@UseGuards(SupabaseAuthGuard)
export class TablesController {
  constructor(private readonly supabase: SupabaseService) {}

  @Get()
  async getTables() {
    const { data: tablesData, error } = await this.supabase.adminClient
      .from('tables')
      .select('*')
      .order('number', { ascending: true })

    if (error) {
      throw new InternalServerErrorException(error.message)
    }

    const [{ data: resData, error: resErr }, { data: sessData, error: sessErr }] = await Promise.all([
      this.supabase.adminClient
        .from('reservations')
        .select('id, status, reservation_tables(table_id)')
        .in('status', ['confirmed', 'seated']),
      this.supabase.adminClient
        .from('table_sessions')
        .select('*')
        .is('ended_at', null),
    ])

    if (resErr) {
      throw new InternalServerErrorException(`Error al consultar reservas activas: ${resErr.message}`)
    }
    if (sessErr) {
      throw new InternalServerErrorException(`Error al consultar sesiones activas: ${sessErr.message}`)
    }

    const openSessionByTable = new Map<string, ReturnType<typeof mapLiveSession>>()
    for (const s of sessData || []) {
      openSessionByTable.set(s.table_id, mapLiveSession(s))
    }

    return (tablesData || []).map((t: any) => {
      const count = (resData || []).filter((r: any) =>
        r.reservation_tables?.some((rt: { table_id: string }) => rt.table_id === t.id),
      ).length
      const cap = t.capacity
      const shape = t.shape || (cap <= 2 ? 'round' : cap <= 4 ? 'square' : 'rectangle')
      const activeSession = openSessionByTable.get(t.id) || null
      return {
        id: t.id,
        number: t.number,
        sector: t.sector,
        capacity: t.capacity,
        maxCapacity: t.max_capacity ?? t.maxCapacity ?? t.capacity,
        status: t.status,
        isActive: t.is_active ?? t.isActive ?? true,
        shape,
        occupiedSince: activeSession?.startedAt || t.occupied_since || null,
        serverName: t.server_name || null,
        activeSession,
        upcomingReservationsCount: count,
      }
    })
  }

  @Post()
  @UseGuards(RolesGuard)
  @Roles('super_admin')
  async createTable(
    @CurrentUser() user: AuthenticatedActor,
    @Body() body: any,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
  ) {
    const tableNum = parseInt(body?.number, 10)
    if (isNaN(tableNum) || tableNum <= 0) {
      throw new BadRequestException('El número de mesa debe ser un entero positivo mayor a cero.')
    }
    const cap = parseInt(body?.capacity, 10)
    if (isNaN(cap) || cap < 1 || cap > 30) {
      throw new BadRequestException('La cantidad de personas debe ser un número entre 1 y 30.')
    }
    const maxCap = body?.maxCapacity ? Math.max(cap, parseInt(body.maxCapacity, 10) || cap) : cap
    const sector = (body?.sector && typeof body.sector === 'string' && body.sector.trim().length > 0)
      ? body.sector.trim()
      : 'Salón Principal'
    const shape = (body?.shape === 'round' || body?.shape === 'square' || body?.shape === 'rectangle')
      ? body.shape
      : (cap <= 2 ? 'round' : cap <= 4 ? 'square' : 'rectangle')
    const reason = String(body?.reason || 'Alta de nueva mesa en plano del salón').trim()

    const p_idempotency_key = extractIdempotencyKey(idempotencyKey, xIdempotencyKey)
    const p_request_hash = computeRequestHash({
      op: 'create_table',
      number: tableNum,
      sector,
      capacity: cap,
      maxCapacity: maxCap,
      shape,
      reason,
    })

    const { data: txData, error: txError } = await this.supabase.adminClient.rpc(
      'create_table_tx',
      {
        p_number: tableNum,
        p_sector: sector,
        p_capacity: cap,
        p_max_capacity: maxCap,
        p_shape: shape,
        p_reason: reason,
        p_actor_id: user.id,
        p_idempotency_key,
        p_request_hash,
      },
    )

    if (txError) {
      throwMappedRpcError(txError)
    }

    return {
      ...txData,
      upcomingReservationsCount: 0,
      activeSession: null,
    }
  }

  @Post('initialize-floorplan')
  @UseGuards(RolesGuard)
  @Roles('super_admin')
  async initializeFloorPlan(
    @CurrentUser() user: AuthenticatedActor,
    @Body() body: any,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
  ) {
    const rawTables = Array.isArray(body?.tables) ? body.tables : []
    if (rawTables.length === 0) {
      throw new BadRequestException('Debe ingresar al menos una mesa para configurar el plano.')
    }
    const reason = String(body?.reason || 'Configuración inicial del plano del salón').trim()
    const wipeExisting = Boolean(body?.wipeExisting)

    const numbersSeen = new Set<number>()
    const sanitizedTables: Array<{
      number: number
      capacity: number
      maxCapacity: number
      sector: string
      shape: 'round' | 'square' | 'rectangle'
    }> = []

    for (const item of rawTables) {
      const num = parseInt(item.number, 10)
      if (isNaN(num) || num <= 0) {
        throw new BadRequestException(`Número de mesa inválido: ${item.number}. Debe ser mayor a 0.`)
      }
      if (numbersSeen.has(num)) {
        throw new BadRequestException(`Número de mesa duplicado: Mesa ${num}. Cada mesa debe tener un número identificatorio único.`)
      }
      numbersSeen.add(num)

      const cap = parseInt(item.capacity, 10)
      if (isNaN(cap) || cap < 1 || cap > 30) {
        throw new BadRequestException(`Capacidad de la Mesa ${num} inválida. Debe ser entre 1 y 30 personas.`)
      }

      const sec = (item.sector && typeof item.sector === 'string' && item.sector.trim().length > 0)
        ? item.sector.trim()
        : 'Salón Principal'

      const maxCap = Math.max(cap, parseInt(item.maxCapacity, 10) || cap)
      const shp = (item.shape === 'round' || item.shape === 'square' || item.shape === 'rectangle')
        ? item.shape
        : (cap <= 2 ? 'round' : cap <= 4 ? 'square' : 'rectangle')

      sanitizedTables.push({
        number: num,
        capacity: cap,
        maxCapacity: maxCap,
        sector: sec,
        shape: shp,
      })
    }

    const p_idempotency_key = extractIdempotencyKey(idempotencyKey, xIdempotencyKey)
    const p_request_hash = computeRequestHash({
      op: 'initialize_floor_plan',
      tables: sanitizedTables,
      wipe: wipeExisting,
      reason,
    })

    const { error: txError } = await this.supabase.adminClient.rpc(
      'initialize_floor_plan_tx',
      {
        p_tables: sanitizedTables,
        p_wipe: wipeExisting,
        p_reason: reason,
        p_actor_id: user.id,
        p_idempotency_key,
        p_request_hash,
      },
    )

    if (txError) {
      throwMappedRpcError(txError)
    }

    const [{ data: freshTables, error: tFetchErr }, { data: openSess }] = await Promise.all([
      this.supabase.adminClient.from('tables').select('*').order('number', { ascending: true }),
      this.supabase.adminClient.from('table_sessions').select('*').is('ended_at', null),
    ])

    if (tFetchErr) {
      throw new InternalServerErrorException(`Plano guardado, pero falló la lectura de mesas: ${tFetchErr.message}`)
    }

    const sessMap = new Map<string, ReturnType<typeof mapLiveSession>>()
    for (const s of openSess || []) {
      sessMap.set(s.table_id, mapLiveSession(s))
    }

    const formatted = (freshTables || []).map((r: any) => {
      const activeSession = sessMap.get(r.id) || null
      return {
        id: r.id,
        number: r.number,
        sector: r.sector,
        capacity: r.capacity,
        maxCapacity: r.max_capacity ?? r.maxCapacity ?? r.capacity,
        status: r.status,
        isActive: r.is_active ?? r.isActive ?? true,
        shape: r.shape || (r.capacity <= 2 ? 'round' : r.capacity <= 4 ? 'square' : 'rectangle'),
        occupiedSince: activeSession?.startedAt || null,
        activeSession,
        upcomingReservationsCount: 0,
      }
    })

    return {
      message: 'Nuevo plano guardado con éxito en PostgreSQL.',
      count: formatted.length,
      tables: formatted,
    }
  }

  @Get(':id/check-capacity')
  async checkCapacity(@Param('id') id: string, @Query('capacity') capacityParam?: string) {
    const newCap = parseInt(capacityParam || '', 10)
    if (isNaN(newCap) || newCap < 1) {
      throw new BadRequestException('Parámetro capacity inválido.')
    }

    const [{ data: resData, error: qErr }, { data: openSess, error: sErr }] = await Promise.all([
      this.supabase.adminClient
        .from('reservations')
        .select('id, customer_name, guests_count, status, reservation_tables(table_id, table:tables(id, capacity))')
        .in('status', ['confirmed', 'seated']),
      this.supabase.adminClient
        .from('table_sessions')
        .select('id, guests_count, session_type')
        .eq('table_id', id)
        .is('ended_at', null)
        .eq('session_type', 'walk_in')
        .maybeSingle(),
    ])

    if (qErr || sErr) {
      throw new InternalServerErrorException(`Error al consultar base de datos: ${qErr?.message || sErr?.message}`)
    }

    const relevant = (resData || []).filter((r: any) =>
      (r.reservation_tables || []).some((rt: any) => rt.table_id === id),
    )

    const affected: any[] = []
    let hardBlocked = false
    for (const r of relevant) {
      const newSum = (r.reservation_tables || []).reduce((acc: number, rt: any) => {
        const tblCap = rt.table_id === id ? newCap : (rt.table?.capacity ?? 0)
        return acc + tblCap
      }, 0)
      if (newSum < r.guests_count) {
        hardBlocked = true
        affected.push({ ...r, newCombinedCapacity: newSum })
      } else if (r.guests_count > newCap && (r.reservation_tables || []).length === 1) {
        affected.push(r)
      }
    }

    const openSessionConflict = Boolean(openSess && openSess.guests_count && newCap < openSess.guests_count)
    if (openSessionConflict) hardBlocked = true

    return {
      hasConflict: affected.length > 0 || openSessionConflict,
      hardBlocked,
      openSessionConflict,
      affectedReservations: affected,
    }
  }

  @Patch(':id/capacity')
  async updateCapacity(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedActor,
    @Body() body: any,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
  ) {
    const newCapacity = parseInt(body?.capacity, 10)
    if (isNaN(newCapacity) || newCapacity < 1 || newCapacity > 30) {
      throw new BadRequestException('La capacidad debe ser un número entre 1 y 30.')
    }

    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
    if (reason.length < 5) {
      throw new BadRequestException('Se requiere indicar un motivo detallado (mínimo 5 caracteres).')
    }

    const force = Boolean(body?.force)
    const p_idempotency_key = extractIdempotencyKey(idempotencyKey, xIdempotencyKey)
    const p_request_hash = computeRequestHash({
      op: 'change_table_capacity',
      id,
      capacity: newCapacity,
      reason,
      force,
    })

    const { data: txData, error: txError } = await this.supabase.adminClient.rpc(
      'change_table_capacity_tx',
      {
        p_table_id: id,
        p_new_capacity: newCapacity,
        p_reason: reason,
        p_force: force,
        p_actor_id: user.id,
        p_idempotency_key,
        p_request_hash,
      },
    )

    if (txError) {
      throwMappedRpcError(txError)
    }

    return txData
  }

  @Get(':id/check-deactivation')
  async checkDeactivation(@Param('id') id: string) {
    const [{ data: resData, error: qErr }, { data: openSess, error: sErr }] = await Promise.all([
      this.supabase.adminClient
        .from('reservations')
        .select('id, customer_name, guests_count, start_time, status, reservation_tables!inner(table_id)')
        .eq('reservation_tables.table_id', id)
        .in('status', ['confirmed', 'seated']),
      this.supabase.adminClient
        .from('table_sessions')
        .select('id, session_type, started_at')
        .eq('table_id', id)
        .is('ended_at', null),
    ])

    if (qErr || sErr) {
      throw new InternalServerErrorException(`Error en base de datos: ${qErr?.message || sErr?.message}`)
    }

    return {
      hasFutureReservations: (resData || []).length > 0,
      hasOpenSessions: (openSess || []).length > 0,
      openSessionsCount: (openSess || []).length,
      affectedReservations: resData || [],
    }
  }

  @Patch(':id/status')
  async setStatus(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedActor,
    @Body() body: any,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
  ) {
    const status = body?.status
    if (!['available', 'out_of_service'].includes(status)) {
      throw new BadRequestException('Estado de mesa no válido; solo admite available u out_of_service.')
    }
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
    if (status === 'out_of_service' && reason.length < 5) {
      throw new BadRequestException('Para desactivar una mesa es obligatorio indicar motivo (mínimo 5 caracteres).')
    }

    const cleanReason = reason || 'Actualización de estado operativo de mesa'
    const p_idempotency_key = extractIdempotencyKey(idempotencyKey, xIdempotencyKey)
    const p_request_hash = computeRequestHash({
      op: 'set_table_status',
      id,
      status,
      reason: cleanReason,
    })

    const { data: txData, error: txError } = await this.supabase.adminClient.rpc(
      'set_table_status_tx',
      {
        p_table_id: id,
        p_status: status,
        p_reason: cleanReason,
        p_actor_id: user.id,
        p_idempotency_key,
        p_request_hash,
      },
    )

    if (txError) {
      throwMappedRpcError(txError)
    }

    return txData
  }

  @Post(':id/walk-in')
  async assignWalkIn(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedActor,
    @Body() body: any,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
  ) {
    const rawGuests = body?.guestsCount ?? body?.partySize
    const guests = rawGuests !== undefined && rawGuests !== null && rawGuests !== ''
      ? parseInt(rawGuests, 10)
      : null
    if (guests !== null && (isNaN(guests) || guests < 1 || guests > 50)) {
      throw new BadRequestException('La cantidad de comensales debe ser entre 1 y 50.')
    }

    const rawDur = body?.expectedDurationMinutes ?? body?.durationMinutes
    const expDur = rawDur !== undefined && rawDur !== null && rawDur !== ''
      ? parseInt(rawDur, 10)
      : null
    if (expDur !== null && (isNaN(expDur) || expDur < 15 || expDur > 480)) {
      throw new BadRequestException('La duración estimada debe estar entre 15 y 480 minutos.')
    }

    const cleanNotes = body?.notes ? String(body.notes).trim() : null
    const p_idempotency_key = extractIdempotencyKey(idempotencyKey, xIdempotencyKey)
    const p_request_hash = computeRequestHash({
      op: 'open_walk_in_session',
      id,
      guestsCount: guests,
      expectedDurationMinutes: expDur,
      notes: cleanNotes,
    })

    const { data: txData, error: txError } = await this.supabase.adminClient.rpc(
      'open_walk_in_session_tx',
      {
        p_table_id: id,
        p_guests_count: guests,
        p_expected_duration_minutes: expDur,
        p_notes: cleanNotes,
        p_actor_id: user.id,
        p_idempotency_key,
        p_request_hash,
      },
    )

    if (txError) {
      throwMappedRpcError(txError)
    }

    return txData
  }

  @Post(':id/release-operational')
  async releaseOperational(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedActor,
    @Body() body: any,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
  ) {
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
    if (reason.length < 5) {
      throw new BadRequestException('Debe indicar motivo operativo para liberar la mesa (mínimo 5 caracteres).')
    }

    const p_idempotency_key = extractIdempotencyKey(idempotencyKey, xIdempotencyKey)
    const p_request_hash = computeRequestHash({
      op: 'release_table_operational',
      id,
      reason,
    })

    const { data: txData, error: txError } = await this.supabase.adminClient.rpc(
      'release_table_operational_tx',
      {
        p_table_id: id,
        p_reason: reason,
        p_actor_id: user.id,
        p_idempotency_key,
        p_request_hash,
      },
    )

    if (txError) {
      throwMappedRpcError(txError)
    }

    return txData
  }

  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles('super_admin')
  async deleteTable(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedActor,
    @Body() body: any,
    @Query('reason') queryReason?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
  ) {
    const rawReason = body?.reason ?? queryReason
    const reason = (typeof rawReason === 'string' && rawReason.trim().length >= 5)
      ? rawReason.trim()
      : 'Eliminación manual de mesa sin historial operativo'

    const p_idempotency_key = extractIdempotencyKey(idempotencyKey, xIdempotencyKey)
    const p_request_hash = computeRequestHash({
      op: 'delete_virgin_table',
      id,
      reason,
    })

    const { data: txData, error: txError } = await this.supabase.adminClient.rpc(
      'delete_virgin_table_tx',
      {
        p_table_id: id,
        p_reason: reason,
        p_actor_id: user.id,
        p_idempotency_key,
        p_request_hash,
      },
    )

    if (txError) {
      throwMappedRpcError(txError)
    }

    return {
      message: `Mesa ${txData?.number ?? ''} eliminada correctamente.`,
      ...(txData || {}),
    }
  }
}

@Controller('table-sessions')
@UseGuards(SupabaseAuthGuard)
export class TableSessionsController {
  constructor(private readonly supabase: SupabaseService) {}

  @Patch(':id/extend')
  async extendSession(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedActor,
    @Body() body: any,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
  ) {
    const extra = parseInt(body?.extraMinutes ?? body?.additionalMinutes, 10)
    if (isNaN(extra) || extra < 5 || extra > 240) {
      throw new BadRequestException('La extensión debe ser entre 5 y 240 minutos.')
    }
    const reason = String(body?.reason || 'Extensión de tiempo de estadía').trim()

    const p_idempotency_key = extractIdempotencyKey(idempotencyKey, xIdempotencyKey)
    const p_request_hash = computeRequestHash({
      op: 'extend_table_session',
      id,
      extraMinutes: extra,
      reason,
    })

    const { data: txData, error: txError } = await this.supabase.adminClient.rpc(
      'extend_table_session_tx',
      {
        p_session_id: id,
        p_extra_minutes: extra,
        p_reason: reason,
        p_actor_id: user.id,
        p_idempotency_key,
        p_request_hash,
      },
    )

    if (txError) {
      throwMappedRpcError(txError)
    }

    return txData
  }

  @Post(':id/close')
  async closeSession(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedActor,
    @Body() body: any,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
  ) {
    const cleanNotes = body?.notes ? String(body.notes).trim() : null
    const p_idempotency_key = extractIdempotencyKey(idempotencyKey, xIdempotencyKey)
    const p_request_hash = computeRequestHash({
      op: 'close_walk_in_session',
      id,
      notes: cleanNotes,
    })

    const { data: txData, error: txError } = await this.supabase.adminClient.rpc(
      'close_walk_in_session_tx',
      {
        p_session_id: id,
        p_notes: cleanNotes,
        p_actor_id: user.id,
        p_idempotency_key,
        p_request_hash,
      },
    )

    if (txError) {
      throwMappedRpcError(txError)
    }

    return txData
  }
}
