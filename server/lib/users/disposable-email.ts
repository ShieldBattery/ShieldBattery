import { readFileSync } from 'node:fs'
import path from 'node:path'
import { asciiEmailDomain } from './email-normalization'

// Read through `__dirname` because the compiled server mirrors the source tree and copies this
// file next to the module (see `copy` in tsdown.server.config.ts).
const DISPOSABLE_DOMAINS_PATH = path.join(__dirname, 'disposable-email-domains.txt')

const disposableDomains = new Set(
  readFileSync(DISPOSABLE_DOMAINS_PATH, 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0),
)

/**
 * Returns whether `email` is at a known disposable email domain, or at a subdomain of one. The list
 * names each service's registered domain and is meant to cover the hosts under it, which includes
 * shared parents that hand out subdomains to anyone. This is a lookup against a community-maintained
 * list, not validation: an address with no `@` is simply not disposable.
 */
export function isDisposableEmail(email: string): boolean {
  const at = email.lastIndexOf('@')
  if (at < 0) {
    return false
  }

  // The list holds internationalized domains in their ASCII form
  const labels = asciiEmailDomain(email.slice(at + 1)).split('.')
  // Test the full domain, then each parent that still has two labels (never a bare TLD)
  for (let i = 0; i < labels.length - 1; i++) {
    if (disposableDomains.has(labels.slice(i).join('.'))) {
      return true
    }
  }
  return false
}
