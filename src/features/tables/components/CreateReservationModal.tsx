import { useState, useId } from 'react'
import {
  Calendar,
  Clock,
  Mail,
  Phone,
  User,
  Users,
  X,
  AlertCircle,
  Armchair,
  Check,
  Sparkles,
  Sun,
  Moon,
} from 'lucide-react'
import {
  getBuenosAiresDateTimeParts,
  parseBuenosAiresDateTime,
  formatReservationTimeDisplay,
  type Table,
  type Reservation,
  type CreateReservationPayload,
} from '../tables.types'

interface CreateReservationModalProps {
  initialTables: Table[]
  allTables: Table[]
  existingReservations?: Reservation[]
  bufferMinutes?: number
  initialGuestsCount?: number
  defaultDurationMinutes?: number
  onClose: () => void
  onSubmit: (payload: CreateReservationPayload) => Promise<void>
  busy: boolean
}

const LUNCH_SLOTS = ['12:00', '12:30', '13:00', '13:30', '14:00', '14:30']
const DINNER_SLOTS = ['19:30', '20:00', '20:30', '21:00', '21:30', '22:00', '22:30', '23:00']
const HOURS_24 = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'))
const MINUTE_STEPS = ['00', '15', '30', '45']

const QUICK_GUEST_OPTIONS = [2, 4, 6, 8, 10]
const QUICK_DURATION_OPTIONS = [
  { label: '1h 30m', value: 90 },
  { label: '2h', value: 120 },
  { label: '2h 30m', value: 150 },
  { label: '3h', value: 180 },
]

function getDefaultReservationSlot(): { dateStr: string; hour: string; minute: string } {
  const nowBa = getBuenosAiresDateTimeParts(new Date())
  const nowMinutes = nowBa.hours * 60 + nowBa.minutes
  // Redondear hacia arriba al próximo bloque de 30 min con al menos 30 min de anticipación
  const targetMinutes = Math.ceil((nowMinutes + 30) / 30) * 30
  if (targetMinutes < 24 * 60) {
    const h = Math.floor(targetMinutes / 60)
    const m = targetMinutes % 60
    return {
      dateStr: nowBa.dateStr,
      hour: String(h).padStart(2, '0'),
      minute: String(m).padStart(2, '0'),
    }
  }
  const tomorrow = getBuenosAiresDateTimeParts(new Date(Date.now() + 24 * 3600 * 1000))
  return { dateStr: tomorrow.dateStr, hour: '12', minute: '30' }
}

export function CreateReservationModal({
  initialTables,
  allTables,
  existingReservations = [],
  bufferMinutes = 15,
  initialGuestsCount = 4,
  defaultDurationMinutes = 120,
  onClose,
  onSubmit,
  busy,
}: CreateReservationModalProps) {
  const modalTitleId = useId()
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [customerEmail, setCustomerEmail] = useState('')
  const [guestsCount, setGuestsCount] = useState<number>(initialGuestsCount)
  const [selectedTableIds, setSelectedTableIds] = useState<string[]>(
    initialTables.map((t) => t.id),
  )

  const todayBa = getBuenosAiresDateTimeParts(new Date()).dateStr
  const tomorrowBa = getBuenosAiresDateTimeParts(new Date(Date.now() + 24 * 3600 * 1000)).dateStr
  const initialSlot = getDefaultReservationSlot()

  const [datePart, setDatePart] = useState(initialSlot.dateStr)
  const [selectedHour, setSelectedHour] = useState(initialSlot.hour)
  const [selectedMinute, setSelectedMinute] = useState(initialSlot.minute)
  const [durationMinutes, setDurationMinutes] = useState(defaultDurationMinutes)
  const [notes, setNotes] = useState('')
  const [formError, setFormError] = useState('')

  const timePart = `${selectedHour}:${selectedMinute}`

  const selectedTables = allTables.filter((t) => selectedTableIds.includes(t.id))
  const combinedCapacity = selectedTables.reduce((acc, t) => acc + t.capacity, 0)
  const hasCapacityDeficit = combinedCapacity < guestsCount

  const candidateStart = parseBuenosAiresDateTime(datePart, timePart)
  const candidateStartMs = candidateStart ? candidateStart.getTime() : null
  const candidateEndMs = candidateStartMs !== null ? candidateStartMs + durationMinutes * 60000 : null
  const bufferMs = bufferMinutes * 60000

  const endTimeParts = candidateEndMs !== null
    ? getBuenosAiresDateTimeParts(new Date(candidateEndMs))
    : null

  const formattedDateHuman = candidateStart
    ? candidateStart.toLocaleDateString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        weekday: 'short',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      })
    : datePart

  const hourNum = Number(selectedHour)
  const minuteNum = Number(selectedMinute)
  const totalMins = hourNum * 60 + minuteNum
  const shiftLabel =
    totalMins >= 11 * 60 + 30 && totalMins <= 16 * 60
      ? 'Almuerzo'
      : totalMins >= 19 * 60 + 30 || totalMins <= 1 * 60 + 30
        ? 'Cena'
        : 'Horario especial'

  function applyTimeSlot(slot: string) {
    const [h, m] = slot.split(':')
    if (h && m) {
      setSelectedHour(h)
      setSelectedMinute(m)
      setFormError('')
    }
  }

  function getTableScheduleConflicts(table: Table): Reservation[] {
    if (candidateStartMs === null || candidateEndMs === null) return []
    return existingReservations.filter((r) => {
      if (r.status !== 'confirmed' && r.status !== 'seated') return false
      const assigned = r.tableIds && r.tableIds.length > 0 ? r.tableIds : [r.tableId]
      if (!assigned.includes(table.id)) return false
      if (!r.startTime) return false
      const rStart = new Date(r.startTime).getTime()
      if (isNaN(rStart)) return false
      const rEnd = r.endTime
        ? new Date(r.endTime).getTime()
        : rStart + (r.durationMinutes || 120) * 60000
      return rStart - bufferMs < candidateEndMs && rEnd + bufferMs > candidateStartMs
    })
  }

  function hasOpenSessionConflict(table: Table): boolean {
    if (candidateStartMs === null || candidateEndMs === null) return false
    const sess = table.activeSession
    if (!sess || sess.endedAt) return false
    const sStart = new Date(sess.startedAt).getTime()
    const sEstEnd = new Date(sess.estimatedEndAt).getTime() + bufferMs
    return sStart < candidateEndMs && sEstEnd > candidateStartMs
  }

  const selectedTableConflicts = selectedTables.flatMap((t) =>
    getTableScheduleConflicts(t).map((res) => ({ table: t, res })),
  )

  function toggleTable(tableId: string) {
    setSelectedTableIds((prev) =>
      prev.includes(tableId) ? prev.filter((id) => id !== tableId) : [...prev, tableId],
    )
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setFormError('')

    if (!customerName.trim() || customerName.trim().length < 2) {
      setFormError('Ingrese el nombre del titular (mínimo 2 caracteres).')
      return
    }

    if (!datePart || !timePart) {
      setFormError('Seleccione la fecha y hora de la reserva.')
      return
    }

    if (selectedTableIds.length === 0) {
      setFormError('Debe seleccionar al menos una mesa para asignar la reserva.')
      return
    }

    if (guestsCount < 1) {
      setFormError('La cantidad de comensales debe ser de al menos 1 persona.')
      return
    }

    if (durationMinutes < 30 || durationMinutes > 360) {
      setFormError('La duración de la reserva debe estar entre 30 y 360 minutos.')
      return
    }

    if (hasCapacityDeficit) {
      setFormError(
        `La capacidad combinada de las mesas seleccionadas (${combinedCapacity} pax) es insuficiente para ${guestsCount} comensales. Seleccione una mesa adicional.`,
      )
      return
    }

    const startDateTime = parseBuenosAiresDateTime(datePart, timePart)
    if (!startDateTime) {
      setFormError('Fecha u hora seleccionada inválida.')
      return
    }

    if (selectedTableConflicts.length > 0) {
      const firstConflict = selectedTableConflicts[0]
      setFormError(
        `Conflicto horario en Mesa ${firstConflict.table.number}: ya tiene una reserva (${firstConflict.res.customerName}) el ${formatReservationTimeDisplay(firstConflict.res)} (incluye buffer de ${bufferMinutes} min).`,
      )
      return
    }

    try {
      await onSubmit({
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim() || undefined,
        customerEmail: customerEmail.trim() || undefined,
        guestsCount,
        startTime: startDateTime.toISOString(),
        durationMinutes,
        tableIds: selectedTableIds,
        notes: notes.trim() || undefined,
      })
    } catch (err: any) {
      setFormError(err.message || 'Error al registrar la reserva.')
    }
  }

  const sectors = Array.from(new Set(allTables.map((t) => t.sector || 'Salón Principal')))

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-3 sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={modalTitleId}
        className="bg-white rounded-2xl border border-[#dce4dd] shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
      >
        {/* Cabecera fija */}
        <div className="shrink-0 flex items-center justify-between px-5 sm:px-6 py-4 border-b border-[#eef2ee] bg-[#fbfdfb]">
          <div>
            <div className="flex items-center gap-1.5 text-[11px] font-bold tracking-widest text-[#1f5a49] uppercase">
              <Sparkles size={13} className="text-[#1f5a49]" />
              <span>Asignación de Salón · Horario Argentina (ART)</span>
            </div>
            <h3 id={modalTitleId} className="text-lg sm:text-xl font-bold text-[#1b2925] mt-0.5">
              Nueva Reserva de Mesa
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar modal de reserva"
            className="p-2 rounded-xl text-[#68766f] hover:bg-[#eef2ee] hover:text-[#1b2925] transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          {/* Cuerpo scrolleable */}
          <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6">
            {formError && (
              <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-start gap-2.5">
                <AlertCircle size={16} className="text-red-600 shrink-0 mt-0.5" />
                <span className="font-medium leading-relaxed">{formError}</span>
              </div>
            )}

            {/* BLOQUE 1: Fecha, Hora Exacta (24h) y Duración */}
            <section className="p-4 sm:p-5 bg-[#f7faf8] border border-[#d9e5dc] rounded-2xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#1f5a49] uppercase tracking-wider flex items-center gap-1.5">
                  <Calendar size={14} /> 1. Fecha y Horario de Reserva
                </span>
                {candidateStart && endTimeParts && (
                  <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-white border border-[#cfe0d4] text-[#174639]">
                    {shiftLabel} · {formattedDateHuman} ·{' '}
                    <span className="font-mono font-bold">
                      {timePart} – {endTimeParts.timeStr} hs
                    </span>
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                {/* Fecha */}
                <div className="md:col-span-5 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-[#1b2925]">
                      Fecha *
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setDatePart(todayBa)}
                        className={`px-2 py-0.5 text-[11px] font-semibold rounded-md border transition-colors ${
                          datePart === todayBa
                            ? 'bg-[#1f5a49] text-white border-[#1f5a49]'
                            : 'bg-white text-[#526058] border-[#dce4dd] hover:bg-[#eef2ee]'
                        }`}
                      >
                        Hoy
                      </button>
                      <button
                        type="button"
                        onClick={() => setDatePart(tomorrowBa)}
                        className={`px-2 py-0.5 text-[11px] font-semibold rounded-md border transition-colors ${
                          datePart === tomorrowBa
                            ? 'bg-[#1f5a49] text-white border-[#1f5a49]'
                            : 'bg-white text-[#526058] border-[#dce4dd] hover:bg-[#eef2ee]'
                        }`}
                      >
                        Mañana
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 h-11 px-3 bg-white border border-[#dce4dd] rounded-xl focus-within:border-[#1f5a49] focus-within:ring-2 focus-within:ring-[#1f5a49]/10">
                    <Calendar size={16} className="text-[#1f5a49] shrink-0" />
                    <input
                      type="date"
                      required
                      value={datePart}
                      onChange={(e) => setDatePart(e.target.value)}
                      className="w-full min-w-0 text-sm font-medium outline-none bg-transparent text-[#1b2925]"
                    />
                  </div>
                </div>

                {/* Hora exacta 24h sin popup nativo */}
                <div className="md:col-span-4 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-[#1b2925]">
                      Hora de Inicio (24h) *
                    </label>
                    <span className="text-[11px] font-mono text-[#68766f]">ART</span>
                  </div>
                  <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5 h-11 px-3 bg-white border border-[#dce4dd] rounded-xl focus-within:border-[#1f5a49] focus-within:ring-2 focus-within:ring-[#1f5a49]/10">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Clock size={15} className="text-[#1f5a49] shrink-0" />
                      <select
                        aria-label="Hora de inicio"
                        value={selectedHour}
                        onChange={(e) => setSelectedHour(e.target.value)}
                        className="w-full text-sm font-bold font-mono outline-none bg-transparent text-[#1b2925] cursor-pointer"
                      >
                        {HOURS_24.map((h) => (
                          <option key={h} value={h}>
                            {h} hs
                          </option>
                        ))}
                      </select>
                    </div>
                    <span className="text-sm font-bold text-[#68766f]">:</span>
                    <select
                      aria-label="Minutos de inicio"
                      value={selectedMinute}
                      onChange={(e) => setSelectedMinute(e.target.value)}
                      className="w-full text-sm font-bold font-mono outline-none bg-transparent text-[#1b2925] cursor-pointer text-center"
                    >
                      {MINUTE_STEPS.map((m) => (
                        <option key={m} value={m}>
                          {m} min
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Duración */}
                <div className="md:col-span-3 space-y-1.5">
                  <label className="text-xs font-semibold text-[#1b2925] block">
                    Duración *
                  </label>
                  <select
                    aria-label="Duración de la reserva"
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(Number(e.target.value))}
                    className="w-full h-11 px-3 bg-white border border-[#dce4dd] rounded-xl text-sm font-semibold text-[#1b2925] outline-none focus:border-[#1f5a49] focus:ring-2 focus:ring-[#1f5a49]/10 cursor-pointer"
                  >
                    {QUICK_DURATION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label} ({opt.value}m)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Accesos rápidos por turno */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div className="p-2.5 bg-white rounded-xl border border-[#e6ede8]">
                  <span className="text-[11px] font-bold text-amber-800 flex items-center gap-1 mb-2">
                    <Sun size={12} /> Turno Almuerzo
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {LUNCH_SLOTS.map((slot) => {
                      const active = timePart === slot
                      return (
                        <button
                          key={slot}
                          type="button"
                          onClick={() => applyTimeSlot(slot)}
                          className={`px-2.5 py-1 text-xs rounded-lg font-mono font-semibold border transition-colors ${
                            active
                              ? 'bg-[#1f5a49] text-white border-[#1f5a49] shadow-2xs'
                              : 'bg-[#f8faf8] text-[#1b2925] border-[#dce4dd] hover:bg-[#e8f1eb]'
                          }`}
                        >
                          {slot}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="p-2.5 bg-white rounded-xl border border-[#e6ede8]">
                  <span className="text-[11px] font-bold text-[#174639] flex items-center gap-1 mb-2">
                    <Moon size={12} /> Turno Cena
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {DINNER_SLOTS.map((slot) => {
                      const active = timePart === slot
                      return (
                        <button
                          key={slot}
                          type="button"
                          onClick={() => applyTimeSlot(slot)}
                          className={`px-2.5 py-1 text-xs rounded-lg font-mono font-semibold border transition-colors ${
                            active
                              ? 'bg-[#1f5a49] text-white border-[#1f5a49] shadow-2xs'
                              : 'bg-[#f8faf8] text-[#1b2925] border-[#dce4dd] hover:bg-[#e8f1eb]'
                          }`}
                        >
                          {slot}
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            </section>

            {/* BLOQUE 2: Titular y Comensales */}
            <section className="grid grid-cols-1 md:grid-cols-12 gap-4">
              <div className="md:col-span-7 space-y-3">
                <span className="text-xs font-bold text-[#1f5a49] uppercase tracking-wider block">
                  2. Datos del Titular
                </span>
                <div>
                  <label className="text-xs font-semibold text-[#1b2925] block mb-1.5">
                    Nombre del Titular *
                  </label>
                  <div className="flex items-center gap-2.5 h-11 px-3.5 border border-[#dce4dd] rounded-xl focus-within:border-[#1f5a49] focus-within:ring-2 focus-within:ring-[#1f5a49]/10 bg-white">
                    <User size={16} className="text-[#68766f] shrink-0" />
                    <input
                      type="text"
                      required
                      placeholder="Ej. Valeria Bianchi o Familia Pérez"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      className="w-full min-w-0 text-sm outline-none bg-transparent text-[#1b2925] placeholder:text-gray-400"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-semibold text-[#1b2925] block mb-1.5">
                      Teléfono de Contacto
                    </label>
                    <div className="flex items-center gap-2.5 h-11 px-3.5 border border-[#dce4dd] rounded-xl focus-within:border-[#1f5a49] focus-within:ring-2 focus-within:ring-[#1f5a49]/10 bg-white">
                      <Phone size={15} className="text-[#68766f] shrink-0" />
                      <input
                        type="tel"
                        placeholder="+54 11 5555-0192"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        className="w-full min-w-0 text-sm outline-none bg-transparent text-[#1b2925] placeholder:text-gray-400"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-[#1b2925] block mb-1.5">
                      Email (Opcional)
                    </label>
                    <div className="flex items-center gap-2.5 h-11 px-3.5 border border-[#dce4dd] rounded-xl focus-within:border-[#1f5a49] focus-within:ring-2 focus-within:ring-[#1f5a49]/10 bg-white">
                      <Mail size={15} className="text-[#68766f] shrink-0" />
                      <input
                        type="email"
                        placeholder="cliente@ejemplo.com"
                        value={customerEmail}
                        onChange={(e) => setCustomerEmail(e.target.value)}
                        className="w-full min-w-0 text-sm outline-none bg-transparent text-[#1b2925] placeholder:text-gray-400"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="md:col-span-5 space-y-3">
                <span className="text-xs font-bold text-[#1f5a49] uppercase tracking-wider block">
                  3. Comensales
                </span>
                <div className="p-3.5 bg-[#f8faf8] border border-[#dce4dd] rounded-xl space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-[#1b2925]">
                      Cantidad de Personas *
                    </label>
                    <span className="text-[11px] text-[#68766f]">1 a 50 pax</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setGuestsCount((g) => Math.max(1, g - 1))}
                      className="w-10 h-10 rounded-xl bg-white border border-[#dce4dd] text-[#1b2925] font-bold text-base hover:bg-[#eef2ee] shrink-0"
                      aria-label="Disminuir comensales"
                    >
                      -
                    </button>
                    <div className="flex-1 flex items-center justify-center gap-2 h-10 px-3 border border-[#dce4dd] rounded-xl bg-white">
                      <Users size={15} className="text-[#1f5a49] shrink-0" />
                      <input
                        type="number"
                        min="1"
                        max="50"
                        required
                        value={guestsCount}
                        onChange={(e) => setGuestsCount(Math.max(1, Math.min(50, parseInt(e.target.value, 10) || 1)))}
                        className="w-12 text-center text-sm font-mono font-bold outline-none bg-transparent"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setGuestsCount((g) => Math.min(50, g + 1))}
                      className="w-10 h-10 rounded-xl bg-white border border-[#dce4dd] text-[#1b2925] font-bold text-base hover:bg-[#eef2ee] shrink-0"
                      aria-label="Aumentar comensales"
                    >
                      +
                    </button>
                  </div>

                  <div className="grid grid-cols-5 gap-1.5">
                    {QUICK_GUEST_OPTIONS.map((num) => (
                      <button
                        key={num}
                        type="button"
                        onClick={() => setGuestsCount(num)}
                        className={`py-1.5 text-xs rounded-lg font-mono font-semibold border transition-colors ${
                          guestsCount === num
                            ? 'bg-[#1f5a49] text-white border-[#1f5a49]'
                            : 'bg-white text-[#1b2925] border-[#dce4dd] hover:bg-[#eef2ee]'
                        }`}
                      >
                        {num}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            {/* BLOQUE 3: Asignación de Mesas sin truncado ni solapamiento */}
            <section className="pt-2 border-t border-[#eef2ee] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold text-[#1f5a49] uppercase tracking-wider flex items-center gap-1.5">
                    <Armchair size={14} /> 4. Asignación de Mesas (Multi-mesa)
                  </span>
                  <p className="text-[11px] text-[#68766f] mt-0.5">
                    Disponibilidad calculada para las {timePart} hs (incluye buffer de {bufferMinutes} min).
                  </p>
                </div>
                <span
                  className={`text-xs font-mono font-bold px-3 py-1.5 rounded-lg border ${
                    hasCapacityDeficit
                      ? 'bg-rose-50 text-rose-800 border-rose-200'
                      : 'bg-[#e8f1eb] text-[#174639] border-[#c2dac8]'
                  }`}
                >
                  Capacidad: {combinedCapacity} / {guestsCount} pax
                </span>
              </div>

              {hasCapacityDeficit && (
                <p className="text-[11px] text-rose-700 bg-rose-50/70 p-2.5 rounded-xl border border-rose-100 flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0 text-rose-600" />
                  <span>
                    La capacidad actual ({combinedCapacity} pax) es menor a los {guestsCount} comensales. Podés seleccionar más de una mesa para unirlas.
                  </span>
                </p>
              )}

              {selectedTableConflicts.length > 0 && (
                <div className="text-[11px] text-amber-900 bg-amber-50 p-3 rounded-xl border border-amber-200 flex items-start gap-2">
                  <AlertCircle size={14} className="shrink-0 text-amber-700 mt-0.5" />
                  <div className="space-y-0.5">
                    <span className="font-bold block">Conflicto horario en mesa(s) seleccionada(s):</span>
                    {selectedTableConflicts.map(({ table, res }) => (
                      <span key={`${table.id}-${res.id}`} className="block">
                        · Mesa {table.number}: {res.customerName} ({formatReservationTimeDisplay(res)})
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-3 p-3.5 bg-[#f8faf8] border border-[#dce4dd] rounded-2xl max-h-60 overflow-y-auto">
                {sectors.map((sectorName) => {
                  const sectorTables = allTables.filter(
                    (t) => (t.sector || 'Salón Principal') === sectorName,
                  )
                  if (sectorTables.length === 0) return null
                  return (
                    <div key={sectorName} className="space-y-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#5a6961] block">
                        {sectorName}
                      </span>
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                        {sectorTables.map((tbl) => {
                          const isSelected = selectedTableIds.includes(tbl.id)
                          const scheduleConflicts = getTableScheduleConflicts(tbl)
                          const sessionConflict = hasOpenSessionConflict(tbl)
                          const hasTimeConflict = scheduleConflicts.length > 0 || sessionConflict
                          const isReserved = tbl.status === 'reserved'
                          const isOccupied = tbl.status === 'occupied'
                          const isOutOfService = tbl.status === 'out_of_service' || !tbl.isActive
                          const isUnavailable = !isSelected && (isOutOfService || hasTimeConflict)

                          const conflictTitle =
                            scheduleConflicts.length > 0
                              ? `Ocupada en este horario: ${scheduleConflicts
                                  .map((c) => `${c.customerName} (${formatReservationTimeDisplay(c)})`)
                                  .join(', ')}`
                              : sessionConflict
                                ? 'Sesión activa solapada con este horario'
                                : undefined

                          return (
                            <button
                              key={tbl.id}
                              type="button"
                              disabled={isUnavailable}
                              title={conflictTitle}
                              onClick={() => toggleTable(tbl.id)}
                              className={`p-2.5 rounded-xl text-left border transition-all flex flex-col justify-between gap-1.5 ${
                                isSelected
                                  ? hasTimeConflict
                                    ? 'bg-amber-600 text-white border-amber-700 ring-2 ring-amber-300 shadow-xs'
                                    : 'bg-[#1f5a49] text-white border-[#174639] ring-2 ring-[#1f5a49]/25 shadow-xs'
                                  : isOutOfService || hasTimeConflict
                                    ? 'bg-gray-100 text-gray-400 border-gray-200 opacity-65 cursor-not-allowed'
                                    : isReserved
                                      ? 'bg-amber-50/70 text-amber-950 border-amber-300 hover:bg-amber-100/70'
                                      : isOccupied
                                        ? 'bg-blue-50/70 text-blue-950 border-blue-300 hover:bg-blue-100/70'
                                        : 'bg-white text-[#1b2925] border-[#dce4dd] hover:border-[#1f5a49] hover:bg-[#f2f7f4]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1 w-full">
                                <span className="font-bold text-xs">Mesa {tbl.number}</span>
                                {isSelected ? (
                                  <Check size={14} className="stroke-[3] shrink-0" />
                                ) : (
                                  <Armchair
                                    size={13}
                                    className={isOutOfService || hasTimeConflict ? 'text-gray-400' : 'text-[#68766f]'}
                                  />
                                )}
                              </div>
                              <div className="flex items-center justify-between gap-1 w-full text-[11px]">
                                <span className={isSelected ? 'text-white/90 font-mono' : 'text-[#5a6961] font-mono'}>
                                  {tbl.capacity} pax
                                </span>
                                {hasTimeConflict && !isSelected ? (
                                  <span className="text-[10px] font-bold text-rose-800 bg-rose-100 px-1.5 py-0.5 rounded">
                                    Ocupada
                                  </span>
                                ) : isOutOfService ? (
                                  <span className="text-[10px] font-semibold text-gray-500">Inactiva</span>
                                ) : !hasTimeConflict && isReserved && !isSelected ? (
                                  <span className="text-[10px] font-bold text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded">
                                    Otro turno
                                  </span>
                                ) : !hasTimeConflict && isOccupied && !isSelected ? (
                                  <span className="text-[10px] font-bold text-blue-800 bg-blue-100 px-1.5 py-0.5 rounded">
                                    En uso
                                  </span>
                                ) : !isSelected ? (
                                  <span className="text-[10px] font-semibold text-[#1f5a49]">Libre</span>
                                ) : null}
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>

            {/* BLOQUE 4: Notas */}
            <section>
              <label className="text-xs font-semibold text-[#1b2925] block mb-1.5">
                Notas y Preferencias de Servicio (Opcional)
              </label>
              <textarea
                rows={2}
                placeholder="Ej. Aniversario, requiere mesa junto al ventanal o silla para bebé..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full p-3 border border-[#dce4dd] rounded-xl text-xs outline-none focus:border-[#1f5a49] focus:ring-2 focus:ring-[#1f5a49]/10 resize-none transition-all placeholder:text-gray-400"
              />
            </section>
          </div>

          {/* Pie fijo con resumen y acciones */}
          <div className="shrink-0 px-5 sm:px-6 py-4 border-t border-[#eef2ee] bg-[#fbfdfb] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-[#526058] flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-semibold text-[#1b2925]">Resumen:</span>
              <span className="font-mono font-bold text-[#1f5a49]">
                {datePart} · {timePart} hs
              </span>
              <span aria-hidden="true">·</span>
              <span>{guestsCount} pax</span>
              <span aria-hidden="true">·</span>
              <span>
                {selectedTables.length > 0
                  ? `Mesa${selectedTables.length > 1 ? 's' : ''} #${selectedTables.map((t) => t.number).join(', #')}`
                  : 'Sin mesa'}
              </span>
            </div>

            <div className="flex items-center justify-end gap-2.5 shrink-0">
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                className="px-4 py-2.5 text-xs font-semibold rounded-xl bg-white border border-[#dce4dd] text-[#1b2925] hover:bg-[#f4f6f4] transition-colors"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busy || selectedTableIds.length === 0}
                className="px-5 py-2.5 text-xs font-bold rounded-xl bg-[#1f5a49] text-white hover:bg-[#174639] disabled:opacity-50 shadow-sm flex items-center gap-2 transition-all"
              >
                {busy ? (
                  <>
                    <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>Registrando...</span>
                  </>
                ) : (
                  <>
                    <Check size={15} className="stroke-[2.5]" />
                    <span>Confirmar Reserva</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
