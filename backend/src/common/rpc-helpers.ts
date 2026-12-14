import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common'
import crypto from 'node:crypto'

export interface PostgrestLikeError {
  code?: string
  message?: string
  details?: string | null
  hint?: string | null
}

export function canonicalize(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item))
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sortedKeys = Object.keys(record).sort()
    const result: Record<string, unknown> = {}
    for (const key of sortedKeys) {
      if (record[key] !== undefined) {
        result[key] = canonicalize(record[key])
      }
    }
    return result
  }
  return value
}

export function computeRequestHash(payload: unknown): string {
  const canonicalJson = JSON.stringify(canonicalize(payload))
  return crypto.createHash('sha256').update(canonicalJson).digest('hex')
}

export function extractIdempotencyKey(
  idempotencyKey?: string,
  xIdempotencyKey?: string,
): string {
  const raw = (idempotencyKey || xIdempotencyKey || '').trim()
  if (raw.length >= 8 && raw.length <= 128) {
    return raw
  }
  return crypto.randomUUID()
}

export function throwMappedRpcError(
  pgError: PostgrestLikeError | null | undefined,
  fallbackMessage = 'Error de persistencia en PostgreSQL.',
): never {
  if (!pgError) {
    throw new InternalServerErrorException(fallbackMessage)
  }

  const code = (pgError.code || '').toUpperCase()
  const message = pgError.message?.trim() || fallbackMessage

  switch (code) {
    case 'SF409':
    case '23P01':
    case '23505':
    case 'P0001':
      throw new ConflictException({ message, code })

    case 'SF422':
      throw new UnprocessableEntityException({ message, code })

    case 'P0002':
      throw new NotFoundException({ message, code })

    case '42501':
      throw new ForbiddenException({ message, code })

    case '22023':
    case '22003':
    case '22P02':
      throw new BadRequestException({ message, code })

    case 'SF500':
    case '55000':
    case '40P01':
    default:
      throw new InternalServerErrorException({ message, code: code || undefined })
  }
}
