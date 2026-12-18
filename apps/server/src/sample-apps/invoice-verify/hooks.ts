// Invoice Verify lifecycle hooks. The match result is DERIVED data: computed
// here on every save from master data and written to read-only columns, the
// per-line results, and the IV Exception workbench. Clients cannot set any of
// it (read-only columns are dropped from client payloads by the engine).
import { createHash, randomUUID } from 'node:crypto'
import { AppError } from '../../errors'
import { readStored } from '../../storage'
import type { Hook, HookContext } from '../../controllers'
import { loadMatchInputs, matchInvoice, type InvoiceLineIn, type MatchResult } from './match'

type Row = Record<string, unknown>

// validate computes, after_save persists the derived rows: the same ctx object
// flows through both hooks of one save.
const pending = new WeakMap<HookContext, MatchResult>()

async function currentLines(ctx: HookContext): Promise<InvoiceLineIn[]> {
  const sent = ctx.row.lines
  if (Array.isArray(sent)) return sent as InvoiceLineIn[]
  if (ctx.isNew) return []
  return (await ctx.tx`
    select article_code, description, qty, rate, discount, gst_rate, hsn from iv_invoice_line
    where parent = ${String(ctx.row.name)} and parenttype = 'IV Invoice' and parentfield = 'lines'
    order by position`) as unknown as InvoiceLineIn[]
}

// SHA-256 of the attached original, so the same PDF uploaded twice is caught
// as a duplicate whatever was typed into the header.
async function fileHash(row: Row, old: Row | undefined): Promise<string | null> {
  const url = row.attachment ? String(row.attachment) : ''
  if (!url) return null
  if (old && old.attachment === row.attachment && old.file_hash) return String(old.file_hash)
  try {
    return createHash('sha256').update(await readStored(url)).digest('hex')
  } catch {
    return null // external URL or missing file: no hash, header identity still applies
  }
}

const validate: Hook = async (ctx) => {
  ctx.row.file_hash = await fileHash(ctx.row, ctx.old)
  const lines = await currentLines(ctx)
  const result = matchInvoice(await loadMatchInputs(ctx.tx, ctx.row, lines))
  Object.assign(ctx.row, {
    match_status: result.match_status,
    open_exceptions: result.issues.length,
    billed_total: result.billed_total,
    eligible_value: result.eligible_value,
    variance: result.variance,
    fiscal_year: result.fiscal_year,
    exception_summary: result.issues.map((i) => `${i.code} — ${i.detail}`).join('\n') || null,
  })
  pending.set(ctx, result)
}

async function writeExceptions(ctx: HookContext, invoice: Row, result: MatchResult) {
  const name = String(invoice.name)
  await ctx.tx`delete from iv_exception where invoice = ${name}`
  const created = invoice.created_at instanceof Date ? invoice.created_at : new Date(String(invoice.created_at ?? Date.now()))
  const now = new Date()
  for (const [i, issue] of result.issues.entries()) {
    await ctx.tx`insert into iv_exception ${ctx.tx({
      name: `${name}-${String(i + 1).padStart(2, '0')}`,
      created_by: ctx.user,
      updated_by: ctx.user,
      created_at: now,
      updated_at: now,
      status: 'draft',
      position: i + 1,
      invoice: name,
      invoice_no: (invoice.invoice_no as string) ?? null,
      vendor_name: (invoice.vendor_name as string) ?? null,
      check_code: issue.code,
      owner_team: issue.owner,
      detail: issue.detail,
      line_no: issue.line_no,
      sla: issue.sla_hours ? `${issue.sla_hours}h` : 'Immediate',
      due_by: new Date(created.getTime() + issue.sla_hours * 3600e3),
    })}`
  }
}

const afterSave: Hook = async (ctx) => {
  const result = pending.get(ctx)
  if (!result) return
  pending.delete(ctx)
  await writeExceptions(ctx, ctx.row, result)
  const lines = await ctx.tx`
    select name from iv_invoice_line
    where parent = ${String(ctx.row.name)} and parenttype = 'IV Invoice' and parentfield = 'lines'
    order by position`
  for (const [i, l] of lines.entries()) {
    const r = result.lines[i]
    if (!r) continue
    await ctx.tx`update iv_invoice_line set ${ctx.tx({
      po_line: r.po_line,
      eligible_qty: r.eligible_qty,
      eligible_value: r.eligible_value,
      line_result: r.line_result,
    })} where name = ${l.name as string}`
  }
}

// A workflow step skips the save lifecycle, and other invoices' approvals can
// consume the same GRN quantity after this one was matched. So every
// forward step re-runs the match against LIVE data and refuses on any issue.
const FORWARD = new Set(['Submitted', 'Approved', 'Posted'])

const beforeTransition: Hook = async (ctx) => {
  const t = ctx.transition
  if (!t) return
  if (FORWARD.has(t.to)) {
    const lines = await currentLines({ ...ctx, row: { ...ctx.row, lines: undefined } })
    const result = matchInvoice(await loadMatchInputs(ctx.tx, ctx.row, lines))
    if (result.issues.length)
      throw new AppError(
        'ValidationError',
        `${t.action} blocked — the live re-match found ${result.issues.length} issue(s): ` +
          result.issues.map((i) => i.code).join(', ') +
          '. Return the invoice to Review and save it to refresh the exceptions.',
      )
  }
  if (t.to === 'Posted') {
    // Simulated ERP posting: a demo document number, no external call.
    const doc = `SAP-DEMO-${randomUUID().slice(0, 8).toUpperCase()}`
    await ctx.tx`update iv_invoice set sap_document = ${doc} where name = ${String(ctx.row.name)}`
  }
  if (t.to === 'Rejected') await ctx.tx`delete from iv_exception where invoice = ${String(ctx.row.name)}`
}

export const invoiceHooks = { validate, after_save: afterSave, before_transition: beforeTransition }
