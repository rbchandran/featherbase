// #1509: the Change total form's first paint, and the new total a box's text asks for. Rendered to markup (no
// browser); the spread, the reasons by direction and the comment rule are tested where they live (totals.test.ts,
// reasons.test.ts, server.test.ts).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Line } from './model'
import { TotalChangeForm, totalFrom } from './TotalChangeForm'
import { DayTotalForm } from './DayTotalForm'

const L = (name: string, fc: number) => ({ rowId: `L-${name}`, name, store: 'LKS', category: 'Kurti', fc, ly: fc * 0.9, aop: fc * 1.2, r31: fc }) as unknown as Line
const lines = [L('Cotton Kurti', 600_000), L('Silk Kurti', 400_000)]
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('the Change total form (#1509)', () => {
  it('takes a total in lakh or a change in % on Feather Forecast, never below nothing', () => {
    expect(totalFrom('115.50', 1_000_000)).toBe(11_550_000)
    expect(totalFrom('-5%', 1_000_000)).toBe(950_000)
    expect(totalFrom('−5', 1_000_000)).toBe(950_000)
    expect(totalFrom('10%', 1_000_000)).toBe(1_100_000)
    expect(totalFrom('-150%', 1_000_000)).toBeNull()
    expect(totalFrom('abc', 1_000_000)).toBeNull()
  })
  it("opens on #1500's parts: the hint, valued quick picks, a preview of every line, a kept line marked kept", () => {
    const html = text(renderToStaticMarkup(<TotalChangeForm path={[['Store', 'LKS'], ['Category', 'Kurti']]} lines={lines}
      finalOf={l => (l.name === 'Silk Kurti' ? 450_000 : l.fc)} hrefFor={() => '#'} onSave={async () => {}} onCancel={() => {}} />))
    expect(html).toContain('Change the total · Store LKS · Category Kurti')
    expect(html).toContain('Type the amount in lakh, like 115.50 · or a change, like 10% or −5%')
    expect(html).toMatch(/Last year ₹9\.00 L/)
    expect(html).toMatch(/AOP ₹12\.00 L/)
    expect(html).toMatch(/−10% ₹9\.00 L/)
    expect(html).toMatch(/\+10% ₹11\.00 L/)
    expect(html).toContain('Cotton Kurti')
    expect(html).toContain('kept')
    expect(html).toContain('Set the new total.')
  })
  it("reads a level in the page's own words (My Section: LOB, Main Category)", () => {
    const html = text(renderToStaticMarkup(<TotalChangeForm path={[['Store', 'LKS'], ['Section', 'Sarees'], ['Subdivision', 'Womenswear']]} lines={lines}
      finalOf={l => l.fc} hrefFor={() => '#'} wordFor={lv => (lv === 'Subdivision' ? 'Main Category' : lv)} onSave={async () => {}} onCancel={() => {}} />))
    expect(html).toContain('Change the total · Store LKS · Section Sarees · Main Category Womenswear')
    expect(html).toContain('Main Category total')
    expect(html).not.toContain('Subdivision')
  })
  it('offers some days only where the page gives the day copy, opening on the whole month', () => {
    const props = { path: [['Store', 'LKS']] as [string, string][], lines, finalOf: (l: Line) => l.fc, hrefFor: () => '#', onSave: async () => {}, onCancel: () => {} }
    expect(text(renderToStaticMarkup(<TotalChangeForm {...props} />))).not.toContain('Some days')
    const days = { horizon: '2026-12-01', load: async () => new Map(), onSave: async () => {} }
    const html = text(renderToStaticMarkup(<TotalChangeForm {...props} days={days} />))
    expect(html).toContain('Whole month Some days')
    expect(html).toContain('Change the total · Store LKS')
  })
  describe('days already over (RB, 21-Dec-2026)', () => {
    afterEach(() => { vi.useRealTimers() })
    const form = (pastDays?: boolean) => {
      vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-21T06:00:00Z'))
      const days = { horizon: '2026-12-01', load: async () => new Map(), onSave: async () => {}, pastDays }
      return renderToStaticMarkup(<DayTotalForm path={[['Store', 'LKS']]} words="Store LKS" lines={lines} days={days} onCancel={() => {}} />)
    }
    it("opens on the Run's first day for the Chief Executive, saying a closed day is a correction after it", () => {
      const html = form(true)
      expect(html).toContain('min="2026-12-01"')
      expect(text(html)).toContain('Any day from 01-Dec-2026 to 31-Dec-2026: a day before today (21-Dec-2026) has its sales in, so changing it is a correction after the day.')
    })
    it('opens on today for everyone else', () => {
      const html = form()
      expect(html).toContain('min="2026-12-21"')
      expect(text(html)).toContain('From today (21-Dec-2026) to 31-Dec-2026: a day already over has its sales in.')
    })
  })
  it("asks for the days first, from today: a day already over has its sales in", () => {
    const days = { horizon: '2099-12-01', load: async () => new Map(), onSave: async () => {} }
    const html = text(renderToStaticMarkup(<DayTotalForm path={[['Store', 'LKS']]} words="Store LKS" lines={lines} days={days} onCancel={() => {}} />))
    expect(html).toContain('Change some days · Store LKS')
    expect(html).toContain('2 subcategories · each moves by the same % on its own Feather Forecast for the day')
    expect(html).toContain('to 31-Dec-2099')
    expect(html).toContain('Pick the days.')
    expect(html).toContain('2 · The change, in %')
  })
})
