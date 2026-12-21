// A total's days moved by a percent (the change-a-total form's "Some days"): every subcategory under the total, on
// each day chosen, gets an ordinary day change of that percent on its own Feather Forecast for the day, all sharing
// the batch that names the total (totals.ts). A day change sets its own day; the line's month change, if it has one,
// covers its other days (data model, "From changes to days"). Pure: no React, no fetching.

/** One subcategory's Feather Forecast by day (YYYY-MM-DD → rupees before tax), by the line's rowId. */
export type DayForecasts = Map<string, Map<string, number>>

/** A day change standing on a line: its day, Feather Forecast that day, the number it sets, and its batch. */
export interface DayChange { line: string; date: string; engine: number; value: number; batch?: string | null }

/** The day after a percent, as the server works it out (whole rupees). */
export const dayAfter = (engine: number, percent: number) => Math.round(engine * (1 + percent / 100))

/** The last day of the month a day is in (YYYY-MM-DD). */
export const lastOfMonth = (day: string) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).toISOString().slice(0, 10)

/** Each line's month spread evenly over the days from `from` to `to`: the made-up chain's day forecasts (it has no day copy). */
export const evenDays = (horizon: string) => async (lines: { rowId: string; fc: number }[], from: string, to: string): Promise<DayForecasts> => {
  const n = Number(lastOfMonth(horizon).slice(8, 10)), out: DayForecasts = new Map()
  for (const l of lines) {
    const m = new Map<string, number>()
    for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) m.set(d.toISOString().slice(0, 10), Math.round(l.fc / n))
    out.set(l.rowId, m)
  }
  return out
}

/** Today in India (YYYY-MM-DD): a day is over once it ends there, as the server checks. */
export const todayIST = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now)

/**
 * The day changes a percent on these days makes: one per line and day whose number moves (a day too small to move a
 * rupee is left at Feather Forecast, which the server would refuse as no change), and each day's total before and
 * after, for the preview.
 */
export function spreadDays(lines: string[], fc: DayForecasts, days: string[], percent: number) {
  const items: { line: string; date: string; engine: number; value: number }[] = []
  const byDay = days.map(date => {
    let before = 0, after = 0
    for (const line of lines) {
      const engine = fc.get(line)?.get(date)
      if (engine == null) continue
      const value = dayAfter(engine, percent)
      before += engine; after += Math.round(engine) === value ? engine : value
      if (Math.round(engine) !== value) items.push({ line, date, engine, value })
    }
    return { date, before, after }
  })
  return { items, byDay }
}
