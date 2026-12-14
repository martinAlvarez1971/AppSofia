export type TableStatus = 'available' | 'occupied' | 'reserved' | 'out_of_service'
export type ReservationStatus = 'confirmed' | 'seated' | 'completed' | 'cancelled' | 'no_show'

export interface TableSessionSummary {
  id: string
  tableId: string
  reservationId: string | null
  sessionType: 'reservation' | 'walk_in'
  guestsCount: number | null
  startedAt: string
  expectedDurationMinutes: number
  estimatedEndAt: string
  endedAt: string | null
  closeReason: string | null
  notes: string | null
}

export interface OperationalSettings {
  defaultReservationDurationMinutes: number
  defaultWalkInDurationMinutes: number
  reservationBufferMinutes: number
  updatedAt?: string
}

export interface Table {
  id: string
  number: number
  sector: string
  capacity: number
  maxCapacity: number
  status: TableStatus
  isActive: boolean
  upcomingReservationsCount: number
  shape?: 'round' | 'square' | 'rectangle'
  occupiedSince?: string | null
  serverName?: string | null
  activeSession?: TableSessionSummary | null
}

export const BUENOS_AIRES_TIME_ZONE = 'America/Argentina/Buenos_Aires'

/**
 * Obtiene fecha (YYYY-MM-DD) y hora (HH:mm) en America/Argentina/Buenos_Aires (UTC-3),
 * independientemente de la zona horaria del navegador o sistema operativo.
 */
export function getBuenosAiresDateTimeParts(input: Date | string = new Date()): {
  dateStr: string
  timeStr: string
  hours: number
  minutes: number
} {
  const d = typeof input === 'string' ? new Date(input) : input
  const validDate = isNaN(d.getTime()) ? new Date() : d
  // Argentina es UTC-3 todo el año (sin horario de verano)
  const ba = new Date(validDate.getTime() - 3 * 60 * 60 * 1000)
  const year = ba.getUTCFullYear()
  const month = String(ba.getUTCMonth() + 1).padStart(2, '0')
  const day = String(ba.getUTCDate()).padStart(2, '0')
  const hours = ba.getUTCHours()
  const minutes = ba.getUTCMinutes()
  return {
    dateStr: `${year}-${month}-${day}`,
    timeStr: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`,
    hours,
    minutes,
  }
}

/**
 * Construye un Date exacto interpretando datePart (YYYY-MM-DD) y timePart (HH:mm o HH:mm:ss)
 * en zona horaria America/Argentina/Buenos_Aires (-03:00).
 */
export function parseBuenosAiresDateTime(datePart: string, timePart: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return null
  const timeMatch = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(timePart.trim())
  if (!timeMatch) return null
  const hh = Number(timeMatch[1])
  const mm = Number(timeMatch[2])
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null
  const parsed = new Date(`${datePart}T${timeMatch[1]}:${timeMatch[2]}:00-03:00`)
  return isNaN(parsed.getTime()) ? null : parsed
}

/**
 * Devuelve la próxima reserva confirmada para una mesa ordenada cronológicamente por startTime.
 */
export function getEarliestConfirmedReservation(
  reservations: Reservation[],
  tableId: string,
): Reservation | undefined {
  const matching = reservations.filter(
    (r) =>
      r.status === 'confirmed' &&
      (r.tableId === tableId || (r.tableIds && r.tableIds.includes(tableId))),
  )
  if (matching.length === 0) return undefined
  return [...matching].sort((a, b) => {
    const tA = a.startTime ? new Date(a.startTime).getTime() : Number.MAX_SAFE_INTEGER
    const tB = b.startTime ? new Date(b.startTime).getTime() : Number.MAX_SAFE_INTEGER
    if (isNaN(tA) && isNaN(tB)) return 0
    if (isNaN(tA)) return 1
    if (isNaN(tB)) return -1
    return tA - tB
  })[0]
}

export function formatReservationTimeDisplay(res: { time?: string; startTime?: string }): string {
  if (res.startTime) {
    const d = new Date(res.startTime)
    if (!isNaN(d.getTime())) {
      const timeStr = d.toLocaleTimeString('es-AR', {
        timeZone: BUENOS_AIRES_TIME_ZONE,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
      const dateStr = d.toLocaleDateString('es-AR', {
        timeZone: BUENOS_AIRES_TIME_ZONE,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      })
      return `${timeStr} hs (${dateStr})`
    }
  }
  return res.time || ''
}

export interface Reservation {
  id: string
  tableId: string
  tableNumber: number
  customerName: string
  customerPhone?: string | null
  customerEmail?: string | null
  guestsCount: number
  time: string
  startTime?: string
  endTime?: string
  durationMinutes?: number
  status: ReservationStatus
  notes: string
  cancellationReason?: string | null
  seatedAt?: string | null
  completedAt?: string | null
  noShowAt?: string | null
  tableIds?: string[]
  tableNumbers?: number[]
}

export interface CreateTablePayload {
  number: number
  capacity: number
  sector?: string
  maxCapacity?: number
  shape?: 'round' | 'square' | 'rectangle'
  reason?: string
}

export interface InitializeFloorPlanPayload {
  tables: CreateTablePayload[]
  wipeExisting?: boolean
  reason?: string
}

export interface CreateReservationPayload {
  customerName: string
  customerPhone?: string
  customerEmail?: string
  guestsCount: number
  startTime: string
  durationMinutes?: number
  tableIds: string[]
  notes?: string
}

export interface ReassignTablesPayload {
  tableIds: string[]
  reason: string
}

export interface CapacityCheckResult {
  hasConflict: boolean
  hardBlocked?: boolean
  openSessionConflict?: boolean
  affectedReservations: Reservation[]
}

export interface DeactivationCheckResult {
  hasFutureReservations: boolean
  hasOpenSessions?: boolean
  openSessionsCount?: number
  affectedReservations: Reservation[]
}

export interface SmartRecommendation {
  type: 'single' | 'merge'
  tables: Table[]
  totalCapacity: number
  partySize: number
  wasteSeats: number
  reason: string
  matchScore: number
}
