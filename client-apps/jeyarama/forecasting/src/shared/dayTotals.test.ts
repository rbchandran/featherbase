import { describe, expect, it } from 'vitest'
import { dayAfter, lastOfMonth, spreadDays, todayIST } from './dayTotals'
import { lineFinal } from './editedDays'

describe("a total's days moved by a percent", () => {
  const fc = new Map([
    ['a', new Map([['2026-12-18', 3000], ['2026-12-19', 5000]])],
    ['b', new Map([['2026-12-18', 4], ['2026-12-19', 1000]])],
  ])
  it('makes one day change per line and day that moves, as the server rounds it', () => {
    const { items, byDay } = spreadDays(['a', 'b'], fc, ['2026-12-18', '2026-12-19'], 10)
    // b's ₹4 on the 18th moves by 40 paise: no change there
    expect(items).toEqual([
      { line: 'a', date: '2026-12-18', engine: 3000, value: 3300 },
      { line: 'a', date: '2026-12-19', engine: 5000, value: 5500 },
      { line: 'b', date: '2026-12-19', engine: 1000, value: 1100 },
    ])
    expect(byDay).toEqual([{ date: '2026-12-18', before: 3004, after: 3304 }, { date: '2026-12-19', before: 6000, after: 6600 }])
    expect(dayAfter(64.3, -39.18)).toBe(39)
  })
  it('skips a line with no Feather Forecast that day', () => {
    expect(spreadDays(['a', 'c'], fc, ['2026-12-18'], -50).items).toEqual([{ line: 'a', date: '2026-12-18', engine: 3000, value: 1500 }])
  })
  it("takes a line's day changes into its Final: beside no month change, a ± % month, or under a month total that stands", () => {
    const cs = [{ line: 'a', date: '2026-12-18', engine: 3000, value: 3300 }, { line: 'a', date: '2026-12-19', engine: 5000, value: 4000 }]
    expect(lineFinal(100_000, null, cs)).toBe(99_300)
    expect(lineFinal(100_000, { method: 'percent', percent: 10 }, cs)).toBe(92_000 * 1.1 + 7300)
    expect(lineFinal(100_000, { method: 'set_value', value: 120_000 }, cs)).toBe(120_000)
    expect(lineFinal(100_000, null, [])).toBe(100_000)
  })
  it("knows a month's last day and today in India", () => {
    expect(lastOfMonth('2026-12-01')).toBe('2026-12-31')
    expect(lastOfMonth('2028-02-10')).toBe('2028-02-29')
    expect(todayIST(new Date('2026-12-18T20:00:00Z'))).toBe('2026-12-19')
  })
})
