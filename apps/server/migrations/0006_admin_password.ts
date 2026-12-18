// API-004: give Administrator a login password. Local development keeps the
// zero-setup default ('admin'); in production (NODE_ENV=production) a missing
// ADMIN_PASSWORD leaves password login locked and a weak one fails the
// release — see src/production-guard.ts. Only an UNSET hash is ever filled,
// so this never rotates an existing password (use `cli set-password`).
import { sql } from '../src/db'
import { hashPassword } from '../src/auth'
import { adminPasswordDecision } from '../src/production-guard'

export async function up() {
  const decision = adminPasswordDecision()
  if (decision.action === 'lock') {
    console.warn(`[migrate] ${decision.reason}`)
    return
  }
  await sql`
    update "user" set password_hash = ${hashPassword(decision.password)}
    where name = 'Administrator' and password_hash is null`
}
