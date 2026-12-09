import { createHash } from 'node:crypto'
import { domainToASCII } from 'node:url'
import normalizeEmail from 'validator/lib/normalizeEmail'

/**
 * Returns `domain` lowercased in its ASCII form, so an internationalized domain compares equal
 * whether it was written in Unicode or as `xn--` labels. Text that isn't a valid domain is only
 * trimmed and lowercased.
 */
export function asciiEmailDomain(domain: string): string {
  const lowercased = domain.trim().toLowerCase()
  return domainToASCII(lowercased) || lowercased
}

/** Domains whose mailboxes take `+tag` subaddresses and that `normalizeEmail` has no rules for. */
const SUBADDRESS_DOMAINS: ReadonlySet<string> = new Set([
  'proton.me',
  'protonmail.com',
  'protonmail.ch',
  'pm.me',
])

/** Returns `address` without its `+tag` if its domain is one of `SUBADDRESS_DOMAINS`. */
function dropSubaddress(address: string): string {
  const at = address.lastIndexOf('@')
  const plus = address.indexOf('+')
  // A tag with nothing before it is not a subaddress of any mailbox
  if (plus <= 0 || plus > at || !SUBADDRESS_DOMAINS.has(address.slice(at + 1))) {
    return address
  }
  return address.slice(0, plus) + address.slice(at)
}

/**
 * Returns the form two email addresses are compared in: addresses that reach the same mailbox at a
 * provider with known aliasing rules (Gmail dots and `+tags`, Outlook, Yahoo, iCloud and Proton
 * subaddresses) normalize to the same string, and so do the Unicode and `xn--` spellings of one
 * domain. Other domains keep their local part as written apart from case and Unicode composition,
 * since a `+tag` there may be a different mailbox.
 */
export function normalizeEmailForComparison(email: string): string {
  const trimmed = email.trim().normalize('NFC').toLowerCase()
  const at = trimmed.lastIndexOf('@')
  const address =
    at < 0 ? trimmed : trimmed.slice(0, at + 1) + asciiEmailDomain(trimmed.slice(at + 1))
  return dropSubaddress(normalizeEmail(address) || address)
}

/** Returns the SHA-256 hash of `email`'s normalized form. */
export function hashNormalizedEmail(email: string): Buffer {
  return createHash('sha256').update(normalizeEmailForComparison(email)).digest()
}
