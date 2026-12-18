// Invoice Verify — the 3-way match (PO ↔ GRN ↔ invoice), computed on the
// SERVER from master data, never trusted from the client. `matchInvoice` is a
// pure function over already-loaded inputs so the rules are unit-testable;
// `loadMatchInputs` gathers those inputs through the caller's transaction.
import type { sql } from '../../db'

type Sql = typeof sql
type Row = Record<string, unknown>

// Matching policy. Constants for Phase 1; candidates for a Settings Table
// owned by the Finance Controller once tolerances need tuning per format.
export const POLICY = {
  rateTolerance: 0.01, // ₹ per unit
  totalTolerance: 0.05, // ₹ on the invoice header total
  rateAnomalyPct: 0.15, // >15% off PO rate is escalated, not just flagged
} as const

// Invoice states whose quantity is RESERVED against the GRN: anything past
// the maker's desk. Reserving from Submitted (not just Approved) means two
// invoices cannot both be submitted against the same received quantity.
export const RESERVING_STATES = ['Submitted', 'Approved', 'Posted', 'Paid'] as const

export type Team =
  | 'Accounts Payable'
  | 'Buyer'
  | 'Procurement'
  | 'Receiving'
  | 'Master Data'
  | 'Tax'
  | 'Finance Controller'

export interface Issue {
  code: string
  owner: Team
  detail: string
  line_no: number | null
  // 0 = immediate (fraud / duplicate risk); otherwise hours to resolve.
  sla_hours: number
}

export interface PoLine {
  name: string
  po_number: string
  vendor: string
  site: string | null
  article_code: string | null
  article_desc: string | null
  ordered_qty: number
  received_qty: number
  previously_billed_qty: number
  rate: number
  gst_rate: number
  hsn: string | null
}

export interface Vendor {
  gstin: string
  vendor_name: string
  bank_suffix: string | null
  blocked: boolean
}

export interface InvoiceLineIn {
  article_code?: unknown
  description?: unknown
  qty?: unknown
  rate?: unknown
  discount?: unknown
  gst_rate?: unknown
  hsn?: unknown
}

export interface LineResult {
  po_line: string | null
  eligible_qty: number
  eligible_value: number
  line_result: string
}

export interface MatchInputs {
  invoice: Row
  lines: InvoiceLineIn[]
  vendor: Vendor | null
  poLines: PoLine[]
  aliases: { alias: string; article_code: string }[]
  // Quantity already reserved by OTHER invoices, keyed by PO line name.
  reserved: Map<string, number>
  duplicateOf: string | null
}

export interface MatchResult {
  issues: Issue[]
  lines: LineResult[]
  billed_total: number
  eligible_value: number
  variance: number
  match_status: 'Matched' | 'Exception' | 'Duplicate'
  fiscal_year: string | null
}

export const n = (x: unknown): number => {
  const v = Number(x)
  return Number.isFinite(v) ? v : 0
}
export const round2 = (x: number): number => Math.round((x + Number.EPSILON) * 100) / 100
export const norm = (x: unknown): string => String(x ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const rupees = (x: number) =>
  '₹' + x.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Indian fiscal year (April–March) of an ISO date, e.g. 2026-12-18 → 2026-27.
export function fiscalYear(date: unknown): string | null {
  const d = date instanceof Date ? date.toISOString().slice(0, 10) : String(date ?? '')
  const m = /^(\d{4})-(\d{2})/.exec(d)
  if (!m) return null
  const start = Number(m[2]) < 4 ? Number(m[1]) - 1 : Number(m[1])
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

export function lineGross(l: InvoiceLineIn): number {
  return (n(l.qty) * n(l.rate) - n(l.discount)) * (1 + n(l.gst_rate) / 100)
}

export function matchInvoice(input: MatchInputs): MatchResult {
  const { invoice: inv, lines, vendor, poLines, aliases, reserved } = input
  const issues: Issue[] = []
  const add = (code: string, owner: Team, detail: string, sla_hours = 24, line_no: number | null = null) =>
    issues.push({ code, owner, detail, line_no, sla_hours })

  if (input.duplicateOf)
    add('Duplicate invoice', 'Accounts Payable', `Same file or same GSTIN + invoice no. + fiscal year as ${input.duplicateOf}.`, 0)

  if (!inv.invoice_no || !inv.vendor_gstin || !inv.invoice_date || !lines.length || !(n(inv.invoice_total) > 0))
    add('Extraction review', 'Accounts Payable', 'Invoice no., GSTIN, date, total or line items are missing.')

  if (inv.vendor_gstin && !vendor)
    add('Vendor not in master', 'Master Data', `GSTIN ${String(inv.vendor_gstin)} is not an approved vendor.`)
  if (vendor?.blocked)
    add('Vendor blocked', 'Finance Controller', `${vendor.vendor_name} is blocked for payment.`, 0)
  if (vendor && inv.bank_suffix && vendor.bank_suffix && String(inv.bank_suffix).trim() !== vendor.bank_suffix)
    add('Bank anomaly', 'Finance Controller', 'Bank account on the invoice differs from the approved vendor master.', 0)

  if (!poLines.length) {
    if (inv.po_number) add('PO missing', 'Buyer', `No confirmed PO ${String(inv.po_number)} in the master.`)
    else add('PO missing', 'Buyer', 'Invoice does not quote a purchase order.')
  } else {
    if (norm(poLines[0].vendor) !== norm(inv.vendor_gstin))
      add('Vendor mismatch', 'Accounts Payable', 'Invoice GSTIN differs from the purchase order vendor.')
    if (inv.site && poLines[0].site && norm(inv.site) !== norm(poLines[0].site))
      add('Location mismatch', 'Receiving', `Invoice site ${String(inv.site)} vs PO site ${poLines[0].site}.`)
  }

  const used = new Map<string, number>()
  const results: LineResult[] = []
  let eligible = 0
  lines.forEach((l, i) => {
    const no = i + 1
    const before = issues.length
    const fault = (code: string, owner: Team, detail: string, sla = 24) =>
      add(code, owner, `Line ${no} · ${detail}`, sla, no)
    const mapped = aliases.find((a) => norm(a.alias) === norm(l.description))?.article_code
    const code = norm(l.article_code) || norm(mapped)
    const po = poLines.find(
      (p) => (code && norm(p.article_code) === code) || (l.description && norm(p.article_desc) === norm(l.description)),
    )
    let avail = 0
    let value = 0
    if (!po) {
      if (poLines.length) fault('Article mapping missing', 'Master Data', 'Article is not on the purchase order.')
    } else {
      const q = n(l.qty)
      avail = Math.max(
        0,
        Math.min(po.ordered_qty, po.received_qty) - po.previously_billed_qty - (reserved.get(po.name) ?? 0) - (used.get(po.name) ?? 0),
      )
      used.set(po.name, (used.get(po.name) ?? 0) + q)
      if (!po.received_qty) fault('GRN pending', 'Receiving', 'No goods receipt posted against this PO line.')
      else if (q > avail) fault('Quantity mismatch', 'Receiving', `Billed ${q}; eligible ${avail}.`)
      if (q <= 0 || n(l.rate) <= 0 || n(l.discount) < 0 || n(l.discount) > q * n(l.rate) || n(l.gst_rate) < 0 || n(l.gst_rate) > 100)
        fault('Invalid line', 'Accounts Payable', 'Quantity, rate, discount or tax rate is out of range.')
      const diff = Math.abs(n(l.rate) - po.rate)
      if (diff > POLICY.rateTolerance)
        fault('Rate mismatch', 'Procurement', `PO ${rupees(po.rate)} vs invoice ${rupees(n(l.rate))}.`)
      if (po.rate > 0 && diff / po.rate > POLICY.rateAnomalyPct)
        fault('Unusual purchase rate', 'Finance Controller', `Variance exceeds ${POLICY.rateAnomalyPct * 100}% of PO rate.`, 0)
      if (norm(l.hsn) !== norm(po.hsn)) fault('HSN mismatch', 'Tax', `Expected ${po.hsn ?? '—'} vs ${String(l.hsn ?? '—')}.`)
      if (n(l.gst_rate) !== po.gst_rate) fault('GST mismatch', 'Tax', `Expected ${po.gst_rate}% vs ${n(l.gst_rate)}%.`)
      if (n(l.discount) !== 0) fault('Discount review', 'Procurement', 'PO carries no agreed discount.')
      value = round2(Math.max(0, Math.min(q, avail)) * po.rate * (1 + po.gst_rate / 100))
    }
    eligible += value
    results.push({
      po_line: po?.name ?? null,
      eligible_qty: avail,
      eligible_value: value,
      line_result: issues.length > before ? 'Exception' : po ? 'Matched' : '—',
    })
  })

  const billed = round2(lines.reduce((s, l) => s + lineGross(l), 0))
  if (lines.length && Math.abs(billed - n(inv.invoice_total)) > POLICY.totalTolerance)
    add('Total mismatch', 'Accounts Payable', `Line items total ${rupees(billed)} vs header ${rupees(n(inv.invoice_total))}.`)

  const eligibleTotal = round2(eligible)
  return {
    issues,
    lines: results,
    billed_total: billed,
    eligible_value: eligibleTotal,
    variance: round2(n(inv.invoice_total) - eligibleTotal),
    match_status: input.duplicateOf ? 'Duplicate' : issues.length ? 'Exception' : 'Matched',
    fiscal_year: fiscalYear(inv.invoice_date),
  }
}

// Gather everything matchInvoice needs, through the caller's transaction.
export async function loadMatchInputs(tx: Sql, invoice: Row, lines: InvoiceLineIn[]): Promise<MatchInputs> {
  const name = String(invoice.name ?? '')
  const gstin = norm(invoice.vendor_gstin)
  const [v] = gstin
    ? await tx`select gstin, vendor_name, bank_suffix, blocked from iv_vendor
               where upper(regexp_replace(gstin, '[^A-Za-z0-9]', '', 'g')) = ${gstin} limit 1`
    : []
  const poLines = invoice.po_number
    ? // FOR UPDATE serializes every match on this PO: a concurrent submit or
      // approve waits here until the other commits, and its reservation
      // query below then sees the quantity that one reserved (READ
      // COMMITTED takes a fresh snapshot per statement). Without it two
      // submits could both pass against the same received quantity.
      (await tx`select * from iv_po_line where po_number = ${String(invoice.po_number).trim()} order by name for update`)
        .sort((a, b) => Number(a.po_line_no ?? 0) - Number(b.po_line_no ?? 0) || String(a.name).localeCompare(String(b.name)))
        .map(
        (p): PoLine => ({
          name: p.name as string,
          po_number: p.po_number as string,
          vendor: p.vendor as string,
          site: (p.site as string) ?? null,
          article_code: (p.article_code as string) ?? null,
          article_desc: (p.article_desc as string) ?? null,
          ordered_qty: n(p.ordered_qty),
          received_qty: n(p.received_qty),
          previously_billed_qty: n(p.previously_billed_qty),
          rate: n(p.rate),
          gst_rate: n(p.gst_rate),
          hsn: (p.hsn as string) ?? null,
        }),
      )
    : []
  const aliases = v
    ? ((await tx`select alias, article_code from iv_article_alias where vendor = ${v.gstin as string}`) as unknown as {
        alias: string
        article_code: string
      }[])
    : []
  const reserved = new Map<string, number>()
  if (poLines.length) {
    const rows = await tx`
      select l.po_line, sum(l.qty)::float8 as qty
      from iv_invoice_line l join iv_invoice i on i.name = l.parent
      where l.parenttype = 'IV Invoice' and i.name <> ${name}
        and i.invoice_state in ${tx([...RESERVING_STATES])}
        and l.po_line in ${tx(poLines.map((p) => p.name))}
      group by l.po_line`
    for (const r of rows) reserved.set(r.po_line as string, n(r.qty))
  }
  const fy = fiscalYear(invoice.invoice_date)
  const hash = invoice.file_hash ? String(invoice.file_hash) : null
  const invNo = norm(invoice.invoice_no)
  // Only an EARLIER live invoice makes this one a duplicate: the first copy
  // is the one to process, and re-saving it must not flag it against its
  // own later copy.
  const createdAt =
    invoice.created_at instanceof Date
      ? invoice.created_at
      : invoice.created_at
        ? new Date(String(invoice.created_at))
        : new Date()
  let duplicateOf: string | null = null
  if (hash || (gstin && invNo && fy)) {
    const [dup] = await tx`
      select name from iv_invoice
      where name <> ${name} and coalesce(invoice_state, 'Review') <> 'Rejected'
        and (created_at, name) < (${createdAt}, ${name})
        and (
          (${hash}::text is not null and file_hash = ${hash})
          or (${invNo} <> '' and ${gstin} <> ''
              and upper(regexp_replace(vendor_gstin, '[^A-Za-z0-9]', '', 'g')) = ${gstin}
              and upper(regexp_replace(invoice_no, '[^A-Za-z0-9]', '', 'g')) = ${invNo}
              and fiscal_year = ${fy})
        )
      order by created_at asc limit 1`
    duplicateOf = (dup?.name as string) ?? null
  }
  return {
    invoice,
    lines,
    vendor: v
      ? {
          gstin: v.gstin as string,
          vendor_name: v.vendor_name as string,
          bank_suffix: (v.bank_suffix as string) ?? null,
          blocked: Boolean(v.blocked),
        }
      : null,
    poLines,
    aliases,
    reserved,
    duplicateOf,
  }
}
