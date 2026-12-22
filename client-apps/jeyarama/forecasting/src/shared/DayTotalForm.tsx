// Change a total's days (the change-a-total form's "Some days"): pick the days, type a change in %, and every
// subcategory under the total moves by that % on each day, on its own Feather Forecast for the day, as one batch of
// day changes. The same parts as the month's form (#1509): 1 · the days; 2 · the change, with a preview of each
// day's total; 3 · why, the reasons for the way it goes; 4 · one Comment. Nothing is ticked for the person.
import { useEffect, useState } from 'react'
import { Button, Notice, cellClasses, cx, deltaClasses, fmtColumn, headCellClasses, inputClasses, labelClasses } from '@featherbase/shop-floor'
import { day, inr, type Line } from './model'
import { offeredFor, reasonUses, useReasons, type Reason } from './reasons'
import { CommentBox, ReasonTiles, proposedReasonFrom } from './ReasonPicker'
import { daysBetween, typedNumber } from './review'
import { batchIdOf, batchRandom, type TotalPath } from './totals'
import { lastOfMonth, spreadDays, todayIST, type DayForecasts } from './dayTotals'

/** What Save hands the page: each line's day that moves (with its Feather Forecast that day), the % and the batch. */
export interface DayTotalChange { items: { l: Line; date: string; engine: number; value: number }[]; percent: number; reasons: string[]; note: string; batch: string }
/** What a page offering day changes on its totals gives the form: the Run's first day, the day copy and the save. */
export interface DayTotals {
  /** The Run's first day (YYYY-MM-DD): its month is the one a day is picked from. */
  horizon: string
  load: (lines: Line[], from: string, to: string) => Promise<DayForecasts>
  onSave: (c: DayTotalChange) => Promise<void>
  /** Days already over may be picked too: the Chief Executive's retrospective correction (RB, 21-Dec-2026), which the
   *  server allows them alone, with a comment. */
  pastDays?: boolean
}

export function DayTotalForm({ path, words, lines, days: { horizon, load, onSave, pastDays = false }, onCancel }: {
  path: TotalPath; words: string; lines: Line[]; days: DayTotals; onCancel: () => void
}) {
  const today = todayIST(), last = lastOfMonth(horizon)
  const first = pastDays || horizon > today ? horizon : today
  const [from, setFrom] = useState(''), [to, setTo] = useState('')
  const [fc, setFc] = useState<DayForecasts | null>(null)
  const [loadProblem, setLoadProblem] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [ticked, setTicked] = useState<string[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const reasons = useReasons()
  const [uses, setUses] = useState<ReadonlyMap<string, number>>(new Map())
  useEffect(() => {
    if (!reasons) return
    const proposed = reasons.filter(r => r.status === 'proposed' && !r.retired && !r.mergedInto).map(r => r.code)
    reasonUses(reasons, proposed).then(m => setUses(new Map([...m].map(([k, u]) => [k, u.uses]))), () => undefined)
  }, [reasons])

  const chosen = from ? daysBetween(from, to && to >= from ? to : from) : []
  // the lines as a key, so a page that hands a fresh array each render does not read the days again
  const linesKey = lines.map(l => l.rowId).join('\u0000')
  // each line's Feather Forecast on the days chosen, read once the days are set
  useEffect(() => {
    if (!chosen.length) { setFc(null); return }
    let gone = false
    setFc(null); setLoadProblem(null)
    load(lines, chosen[0], chosen[chosen.length - 1]).then(m => { if (!gone) setFc(m) }, e => { if (!gone) setLoadProblem(`The days' Feather Forecast could not be read: ${(e as Error).message}`) })
    return () => { gone = true }
  }, [from, to, linesKey])

  const typed = typedNumber(text)
  const percent = typed?.kind === 'percent' && typed.percent >= -100 ? typed.percent : null
  const result = fc && percent != null ? spreadDays(lines.map(l => l.rowId), fc, chosen, percent) : null
  const way = percent == null || percent === 0 || !result?.items.length ? null : percent > 0 ? 'more' : 'fewer'
  const offered: Reason[] = way ? offeredFor(reasons ?? [], way) : []
  const given = ticked.length + picked.length > 0
  // a day already over is corrected with a comment saying why (the server refuses it without one)
  const closed = chosen.filter(d => d < today)
  const ready = Boolean(result && way && (closed.length ? note.trim() : given || note.trim()))
  const status = !chosen.length ? 'Pick the days.' : loadProblem ?? (!fc ? 'Reading the days’ Feather Forecast…'
    : percent == null ? (text.trim() ? 'Type a change in %, like 10% or −5%: each subcategory moves by it.' : 'Set the change in %.')
      : !way ? 'That leaves every day as it is: nothing to change.' : ready ? 'Ready to save.'
        : closed.length ? 'Write a comment: a day already over is corrected with a comment saying why.' : 'Tick a reason, or write a comment.')
  const n = result?.items.length ?? 0

  const setNumber = (next: string) => {
    const t = typedNumber(next), p = t?.kind === 'percent' ? t.percent : null
    if ((p == null || p === 0 ? null : p > 0 ? 'more' : 'fewer') !== way) setTicked([])
    setText(next)
  }
  const save = async () => {
    if (!result || percent == null || !ready) return
    setSaving(true); setProblem(null)
    try {
      const written = !given && note.trim() ? [await proposedReasonFrom(note, reasons)] : []
      const at = new Map(lines.map(l => [l.rowId, l]))
      await onSave({ items: result.items.map(i => ({ l: at.get(i.line)!, date: i.date, engine: i.engine, value: i.value })), percent,
        reasons: [...ticked, ...picked, ...written], note: note.trim(), batch: batchIdOf(path, batchRandom()) })
      onCancel()
    } catch (e) { setProblem(`Not saved: ${(e as Error).message}`) } finally { setSaving(false) }
  }

  const id = `fr-dtotal-${path.map(p => p[1]).join('-').replace(/[^A-Za-z0-9-]/g, '_')}`
  const H = ['Day', 'Feather Forecast', 'After', 'Change'] as const
  const sum = (f: (d: { before: number; after: number }) => number) => (result?.byDay ?? []).reduce((t, d) => t + f(d), 0)
  return (
    <div className="fr-form fr-change fr-total" onClick={e => e.stopPropagation()} data-testid="day-total-form">
      <div className="fr-change-head">
        <b>Change some days · {words}</b>
        <span className="fr-dim">{lines.length} subcategories · each moves by the same % on its own Feather Forecast for the day</span>
      </div>

      <section className="fr-step" aria-labelledby={`${id}-1`}>
        <h5 id={`${id}-1`}>1 · Which days?</h5>
        {first > last ? <Notice tone="caution">Every day of this month is over: there is no day left to change.</Notice>
          : <div className="fr-numrow">
            <label className={labelClasses()} htmlFor={`${id}-from`}>From</label>
            <input id={`${id}-from`} className={inputClasses()} type="date" min={first} max={last} value={from} onChange={e => { setFrom(e.target.value); if (!to || to < e.target.value) setTo(e.target.value) }} />
            <label className={labelClasses()} htmlFor={`${id}-to`}>to</label>
            <input id={`${id}-to`} className={inputClasses()} type="date" min={from || first} max={last} value={to} onChange={e => setTo(e.target.value)} />
          </div>}
        <div className="fr-dim fr-hint">{pastDays ? `Any day from ${day(horizon)} to ${day(last)}: a day before today (${day(today)}) has its sales in, so changing it is a correction after the day.`
          : `From today (${day(today)}) to ${day(last)}: a day already over has its sales in.`}</div>
        {closed.length > 0 && <Notice tone="caution">{closed.length} {closed.length === 1 ? 'day is' : 'days are'} already over ({closed.map(day).join(', ')}): each change is marked made after the day, with your comment, and the Feather Forecast and sales of those days stay as they were beside it.</Notice>}
      </section>

      <section className="fr-step" aria-labelledby={`${id}-2`}>
        <h5 id={`${id}-2`}><label htmlFor={`${id}-value`}>2 · The change, in %</label></h5>
        <input id={`${id}-value`} className={cx(inputClasses(), 'fr-number')} inputMode="decimal" autoComplete="off" value={text} onChange={e => setNumber(e.target.value)}
          placeholder="e.g. 10% or −5%" aria-describedby={`${id}-hint`} />
        <div id={`${id}-hint`} className="fr-dim fr-hint">Type a change, like 10% or −5%; decimals are kept, like 9.34%</div>
        {result && <div className="fr-total-preview">
          <table className="w-full border-separate border-spacing-0" data-testid="day-total-preview">
            <thead><tr>{H.map((h, i) => <th key={h} className={headCellClasses({ kind: i === 0 ? 'text' : i === 3 ? 'delta' : 'money', first: i === 0, last: i === H.length - 1 })}>{h}</th>)}</tr></thead>
            <tbody>{result.byDay.map(d => (
              <tr key={d.date} data-n={d.date}>
                <td className={cellClasses({ kind: 'text', first: true, density: 'compact' })}>{day(d.date)}</td>
                <td className={cellClasses({ kind: 'money', density: 'compact' })}>{inr(d.before)}</td>
                <td className={cellClasses({ kind: 'money', density: 'compact', className: 'font-semibold' })}>{inr(d.after)}</td>
                <td className={cellClasses({ kind: 'delta', last: true, density: 'compact', className: deltaClasses(d.after - d.before) })}>{fmtColumn('delta', d.after - d.before)}</td>
              </tr>))}</tbody>
            <tfoot><tr data-n="total">
              <td className={cellClasses({ kind: 'text', first: true, density: 'compact', className: 'font-semibold' })}>{chosen.length} {chosen.length === 1 ? 'day' : 'days'}</td>
              <td className={cellClasses({ kind: 'money', density: 'compact' })}>{inr(sum(d => d.before))}</td>
              <td className={cellClasses({ kind: 'money', density: 'compact', className: 'font-semibold' })} data-testid="day-total-after">{inr(sum(d => d.after))}</td>
              <td className={cellClasses({ kind: 'delta', last: true, density: 'compact' })}>{fmtColumn('delta', sum(d => d.after - d.before))}</td>
            </tr></tfoot>
          </table>
        </div>}
      </section>

      <section className="fr-step" aria-labelledby={`${id}-3`}>
        <h5 id={`${id}-3`}>{way ? `3 · Why ${way} sales? Tick any that apply` : '3 · Why? Set the change first'}</h5>
        {way && (reasons && !offered.length
          ? <Notice tone="caution">No reasons are set up for {way} sales yet; write a comment, and ask your administrator.</Notice>
          : <ReasonTiles offered={offered} picked={ticked} onToggle={c => setTicked(p => (p.includes(c) ? p.filter(x => x !== c) : [...p, c]))} />)}
      </section>

      <section className="fr-step">
        <CommentBox label="4 · Comment" labelClassName="fr-step-label" reasons={reasons} uses={uses} comment={note} onComment={setNote} picked={picked} onPick={setPicked} given={given}
          placeholder="If no reason above fits, say why here. One comment covers every day of this change." />
      </section>

      <div className="fr-dim" role="status" data-testid="day-total-status">{problem ?? status}</div>
      <div className="fr-buttons">
        <Button variant="primary" disabled={!ready} loading={saving} onClick={() => void save()}>{n ? `Save ${n} day ${n === 1 ? 'change' : 'changes'}` : 'Save the change'}</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}
