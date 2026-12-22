// The one rule that turns approved forecast changes into a line's final day numbers (data model, "From changes to
// days"; RB, 21-Dec-2026). The warehouse runs the same rule as SQL (data-warehouse:
// dbt_runner/dbt/models/marts_forecasting/forecast_edited_day_derived.sql), and both are tested against the same
// vectors (fixtures/edited-days-vectors.json, copied byte for byte to the warehouse's tests), so a page's Final and
// the warehouse's edited number cannot drift apart. Pure: no React, no fetching.
//
//   1. Only approved, live changes count (sent, rejected, replaced, withdrawn and retired ones change nothing).
//   2. A day change sets its own day, ± % of the engine's day or the ₹ given, closed days included: an approved day
//      change takes precedence over the month change on that day.
//   3. A month change covers every other day of the month, closed days included: ± % moves each; a month total shares
//      what is left after the day changes over those days in the engine's own day shape (never below nothing).
//   4. Two approved changes on one scope (one line's month, or one line's day): the later one counts.
//   5. Quantity moves with value on each day, so the day's selling price stays the engine's.
//   6. Whole rupees, half to even; the rounding remainder goes to the largest day, so a month total is met exactly.

export interface RuleChange {
  id: string
  scope: 'month' | 'day'
  method: 'percent' | 'set_value'
  percent?: number | null
  value?: number | null
  /** YYYY-MM-DD, for a day change */
  date?: string | null
  status: string
  /** when it was made (ISO); the later of two on one scope counts */
  createdAt: string
  retired?: boolean
}
export interface EngineDay { date: string; value: number; qty: number }
export interface EditedDay { date: string; value: number; qty: number; monthChange: string | null; dayChange: string | null }

/** Half to even, as the warehouse's round_even and the reference rule (Python's round) do. */
export function roundEven(x: number): number {
  const f = Math.floor(x), d = x - f
  if (Math.abs(d - 0.5) > 1e-9) return Math.round(x)
  return f % 2 === 0 ? f : f + 1
}

const later = (a: RuleChange, b: RuleChange) => (a.createdAt === b.createdAt ? (a.id > b.id ? a : b) : a.createdAt > b.createdAt ? a : b)
const live = (c: RuleChange) => c.status === 'approved' && !c.retired
const moved = (engine: number, c: RuleChange) => (c.method === 'percent' ? engine * (1 + Number(c.percent) / 100) : Number(c.value))

/** Every day of one line, as its approved changes leave it. */
export function editedDays(engine: EngineDay[], changes: RuleChange[]): EditedDay[] {
  const approved = changes.filter(live)
  const byDay = new Map<string, RuleChange>()
  let month: RuleChange | null = null
  for (const c of approved) {
    if (c.scope === 'day' && c.date) byDay.set(c.date, byDay.has(c.date) ? later(byDay.get(c.date)!, c) : c)
    else if (c.scope === 'month') month = month ? later(month, c) : c
  }
  const daySum = engine.reduce((t, d) => t + (byDay.has(d.date) ? moved(d.value, byDay.get(d.date)!) : 0), 0)
  const restBase = engine.reduce((t, d) => t + (byDay.has(d.date) ? 0 : d.value), 0)
  const exact = engine.map(d => {
    const dc = byDay.get(d.date)
    if (dc) return { d, x: moved(d.value, dc), monthChange: null, dayChange: dc.id }
    if (!month) return { d, x: d.value, monthChange: null, dayChange: null }
    const x = month.method === 'percent' ? d.value * (1 + Number(month.percent) / 100)
      : restBase > 0 ? d.value * Math.max(Number(month.value) - daySum, 0) / restBase : 0
    return { d, x, monthChange: month.id, dayChange: null }
  })
  const rounded = exact.map(e => roundEven(e.x))
  const gap = roundEven(exact.reduce((t, e) => t + e.x, 0)) - rounded.reduce((t, v) => t + v, 0)
  if (gap && rounded.length) {
    let top = 0
    for (let i = 1; i < rounded.length; i++)
      if (rounded[i] > rounded[top] || (rounded[i] === rounded[top] && exact[i].d.date < exact[top].d.date)) top = i
    rounded[top] += gap
  }
  return exact.map((e, i) => ({ date: e.d.date, value: rounded[i], qty: e.d.value ? (e.d.qty * e.x) / e.d.value : 0,
    monthChange: e.monthChange, dayChange: e.dayChange }))
}

/** The days whose number differs from the engine's: the rows the warehouse keeps (forecast_edited_day_derived). */
export const editedRows = (engine: EngineDay[], changes: RuleChange[]) =>
  editedDays(engine, changes).filter((e, i) => e.value !== roundEven(engine[i].value))

/** A month change as a page holds it: a month total, or a ± % of the month. */
export type MonthChange = { method: 'set_value'; value: number } | { method: 'percent'; percent: number }

/**
 * A line's month after its changes, from the month's Feather Forecast and only the days its day changes set: what
 * the sum of editedDays comes to (before its rounding), so a page needs no other day of the line. A month total stands
 * (its other days make room) unless the day changes alone are more than it, or set every day (`everyDay`); a ± %
 * moves the days no day change sets.
 */
export function lineFinal(fc: number, month: MonthChange | null, days: { engine: number; value: number }[], everyDay = false): number {
  const daySum = days.reduce((t, d) => t + d.value, 0), dayEngine = days.reduce((t, d) => t + d.engine, 0)
  if (!month) return fc - dayEngine + daySum
  // day changes on every day of the month leave a month total no day to share: the days stand
  if (month.method === 'set_value') return everyDay ? daySum : Math.max(month.value, daySum)
  return (fc - dayEngine) * (1 + month.percent / 100) + daySum
}
