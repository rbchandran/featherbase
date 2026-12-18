import { describe, expect, it } from 'vitest'
import { adminPasswordDecision, jwtSecret, DEV_JWT_SECRET } from '../src/production-guard'

// A hosted instance must never run on a credential published in this repo.
describe('production credential guard', () => {
  it('development keeps the zero-setup defaults', () => {
    expect(jwtSecret({ NODE_ENV: 'development' })).toBe(DEV_JWT_SECRET)
    expect(adminPasswordDecision({})).toEqual({ action: 'set', password: 'admin' })
  })
  it('production refuses to start without a strong JWT_SECRET', () => {
    expect(() => jwtSecret({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/)
    expect(() => jwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/)
    const strong = 'a'.repeat(64)
    expect(jwtSecret({ NODE_ENV: 'production', JWT_SECRET: strong })).toBe(strong)
  })
  it('production locks Administrator login when ADMIN_PASSWORD is unset', () => {
    expect(adminPasswordDecision({ NODE_ENV: 'production' }).action).toBe('lock')
    expect(adminPasswordDecision({ NODE_ENV: 'production', ADMIN_PASSWORD: '  ' }).action).toBe('lock')
  })
  it('production refuses a weak ADMIN_PASSWORD rather than shipping it', () => {
    expect(() => adminPasswordDecision({ NODE_ENV: 'production', ADMIN_PASSWORD: 'admin' })).toThrow()
    expect(() => adminPasswordDecision({ NODE_ENV: 'production', ADMIN_PASSWORD: 'short1' })).toThrow()
    expect(adminPasswordDecision({ NODE_ENV: 'production', ADMIN_PASSWORD: 'correct-horse-battery' })).toEqual({
      action: 'set',
      password: 'correct-horse-battery',
    })
  })
})
