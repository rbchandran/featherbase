// The forecast edit rule (editedDays.ts) against the vectors the warehouse's SQL is tested on too
// (fixtures/edited-days-vectors.json, a byte-identical copy in data-warehouse dbt_runner/tests/fixtures), and a page's
// month Final (lineFinal) against the day-by-day rule it summarises.
import { describe, expect, it } from 'vitest'
import shared from '../../fixtures/edited-days-vectors.json'
import { editedDays, editedRows, lineFinal, roundEven, type EngineDay, type MonthChange, type RuleChange } from './editedDays'

const vectors = shared as unknown as {
  engine: EngineDay[]; cases: { name: string; changes: RuleChange[]; expected: { date: string; value: number; qty: number; monthChange: string | null; dayChange: string | null }[] }[]
}
const EIGHT_DAYS = ['2026-12-15', '2026-12-16', '2026-12-18', '2026-12-19', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']

describe('the forecast edit rule, on the vectors the warehouse shares', () => {
  for (const c of vectors.cases)
    it(c.name, () => {
      const got = editedRows(vectors.engine, c.changes)
      expect(got.map(({ qty, ...r }) => r)).toEqual(c.expected.map(({ qty, ...r }) => r))
      got.forEach((r, i) => expect(r.qty).toBeCloseTo(c.expected[i].qty, 2))
    })
})

describe('eight scattered days (15, 16, 18, 19, 28, 29, 30, 31 December)', () => {
  const withTotal = vectors.cases.find(c => c.name.startsWith('eight scattered days on a line with a month total'))!
  const days = editedDays(vectors.engine, withTotal.changes)
  it('takes each of the eight from its day change, past and future alike', () => {
    for (const date of EIGHT_DAYS) expect(days.find(d => d.date === date)).toMatchObject({ dayChange: `D${date.slice(-2)}`, monthChange: null })
  })
  it('keeps the month total exactly, the other 23 days sharing what is left, the closed ones too', () => {
    const total = withTotal.changes.find(c => c.id === '3')!.value!
    expect(days.reduce((t, d) => t + d.value, 0)).toBe(total)
    expect(days.filter(d => !EIGHT_DAYS.includes(d.date)).every(d => d.monthChange === '3')).toBe(true)
    expect(days.find(d => d.date === '2026-12-01')!.monthChange).toBe('3') // a closed day the month total reshapes
  })
})

describe("a page's month Final (lineFinal) is the day rule's total", () => {
  const fc = vectors.engine.reduce((t, d) => t + d.value, 0)
  const at = new Map(vectors.engine.map(d => [d.date, d.value]))
  for (const c of vectors.cases) {
    const live = c.changes.filter(x => x.status === 'approved' && !x.retired)
    const latest = (xs: RuleChange[]) => xs.sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1)).at(-1)
    const m = latest(live.filter(x => x.scope === 'month'))
    const byDay = new Map<string, RuleChange>()
    for (const x of live.filter(y => y.scope === 'day')) byDay.set(x.date!, latest([...(byDay.get(x.date!) ? [byDay.get(x.date!)!] : []), x])!)
    const month: MonthChange | null = !m ? null : m.method === 'percent' ? { method: 'percent', percent: m.percent! } : { method: 'set_value', value: m.value! }
    const days = [...byDay].map(([date, x]) => { const engine = at.get(date)!; return { engine, value: x.method === 'percent' ? engine * (1 + x.percent! / 100) : x.value! } })
    it(c.name, () => {
      const total = editedDays(vectors.engine, c.changes).reduce((t, d) => t + d.value, 0)
      expect(Math.abs(lineFinal(fc, month, days, byDay.size === vectors.engine.length) - total)).toBeLessThanOrEqual(0.5)
    })
  }
  it('lets day changes on every day stand over a month total', () => {
    expect(lineFinal(1000, { method: 'set_value', value: 900 }, [{ engine: 400, value: 500 }, { engine: 600, value: 700 }], true)).toBe(1200)
  })
})

describe('roundEven', () => {
  it('rounds halves to even, like the warehouse and the reference rule', () => {
    expect([0.5, 1.5, 2.5, 3.5, -0.5, 2.4999, 2.5001].map(roundEven)).toEqual([0, 2, 2, 4, 0, 2, 3])
  })
})
