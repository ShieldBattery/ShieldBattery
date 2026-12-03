// Re-downloads the community list of disposable email domains (CC0) and rewrites the data file the
// server reads, one lowercase ASCII domain per line, sorted and deduplicated.
//
// Usage: node tools/update-disposable-email-domains.mjs
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { domainToASCII, fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUTPUT = path.join(ROOT, 'server', 'lib', 'users', 'disposable-email-domains.txt')
const SOURCE =
  'https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf'

const response = await fetch(SOURCE)
if (!response.ok) {
  throw new Error(`Failed to download ${SOURCE}: ${response.status} ${response.statusText}`)
}

const domains = new Set()
for (const rawLine of (await response.text()).split(/\r?\n/)) {
  const line = rawLine.trim().toLowerCase()
  if (line && !line.startsWith('#')) {
    // The server looks domains up in their ASCII form
    domains.add(domainToASCII(line) || line)
  }
}
if (domains.size < 1000) {
  throw new Error(`Downloaded list looks truncated (${domains.size} domains), not writing it`)
}

writeFileSync(OUTPUT, [...domains].sort().join('\n') + '\n')
console.log(`Wrote ${domains.size} domains to ${path.relative(ROOT, OUTPUT)}`)
