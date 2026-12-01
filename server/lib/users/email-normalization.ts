import { createHash } from 'node:crypto'
import normalizeEmail from 'validator/lib/normalizeEmail'

/**
 * Returns the form two email addresses are compared in: addresses that reach the same mailbox at a
 * provider with known aliasing rules (Gmail dots and `+tags`, Outlook, Yahoo and iCloud
 * subaddresses) normalize to the same string. Other domains are only trimmed and lowercased, since
 * a `+tag` there may be a different mailbox.
 */
export function normalizeEmailForComparison(email: string): string {
  const trimmed = email.trim().toLowerCase()
  return normalizeEmail(trimmed) || trimmed
}

/** Returns the SHA-256 hash of `email`'s normalized form. */
export function hashNormalizedEmail(email: string): Buffer {
  return createHash('sha256').update(normalizeEmailForComparison(email)).digest()
}
