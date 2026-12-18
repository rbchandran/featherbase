// Credentials must never fall back to a published default on a hosted
// instance. Local development keeps its zero-setup defaults; a process with
// NODE_ENV=production (the server image sets it) fails closed instead:
//   • JWT_SECRET missing or short → the server refuses to start, because the
//     dev default is in this public repository and would let anyone mint an
//     Administrator session;
//   • ADMIN_PASSWORD missing → Administrator password login stays locked
//     (set one later with `cli set-password`); weak → the release refuses.

export const DEV_JWT_SECRET = 'dev-secret-change-me'
const MIN_SECRET = 32
const MIN_ADMIN_PASSWORD = 12

type Env = Record<string, string | undefined>

export function isProduction(env: Env = process.env): boolean {
  return env.NODE_ENV === 'production'
}

export function jwtSecret(env: Env = process.env): string {
  const v = env.JWT_SECRET?.trim()
  if (v && (v.length >= MIN_SECRET || !isProduction(env))) return v
  if (isProduction(env))
    throw new Error(
      `JWT_SECRET must be set to at least ${MIN_SECRET} random characters in production ` +
        `(generate one with: openssl rand -hex 32)`,
    )
  return DEV_JWT_SECRET
}

export type AdminPasswordDecision =
  | { action: 'set'; password: string }
  | { action: 'lock'; reason: string }

// What the Administrator bootstrap migration should do. Throws on a weak
// production password so the release fails loudly rather than shipping it.
export function adminPasswordDecision(env: Env = process.env): AdminPasswordDecision {
  const v = env.ADMIN_PASSWORD?.trim()
  if (!isProduction(env)) return { action: 'set', password: v || 'admin' }
  if (!v)
    return {
      action: 'lock',
      reason: 'ADMIN_PASSWORD is not set: Administrator password login stays locked until `cli set-password` sets one',
    }
  if (v.length < MIN_ADMIN_PASSWORD || v.toLowerCase() === 'admin')
    throw new Error(`ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD} characters and not "admin" in production`)
  return { action: 'set', password: v }
}
