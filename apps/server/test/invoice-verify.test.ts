// Invoice Verify (src/sample-apps/invoice-verify): installed through the real
// installApp() path inside each test's rolled-back transaction, then driven
// through HTTP as the users who would really work it.
import { describe, expect } from 'vitest'
import { test } from './pg-test'
import type { TestClient } from 'feather-testing-postgres'
import { installApp, uninstallApp } from '../src/apps'
import { sql } from '../src/db'
import { fiscalYear, matchInvoice } from '../src/sample-apps/invoice-verify/match'
import { IV_ROLES } from '../src/sample-apps/invoice-verify'

const enc = encodeURIComponent
const T = 'IV Invoice'

// Always a fresh install inside the test's rolled-back transaction: a dev
// database may already have the app installed (e.g. from a manual e2e run),
// and "already installed" in the database does not mean its hooks are wired
// in this test process.
async function install() {
  const [have] = await sql`select 1 from installed_app where name = 'invoice-verify'`
  if (have) await uninstallApp('invoice-verify')
  await installApp('invoice-verify')
}

type Inv = {
  name: string
  invoice_no: string
  match_status: string
  open_exceptions: number
  invoice_state: string
  exception_summary: string | null
  eligible_value: string
  lines: { eligible_qty: number; line_result: string; po_line: string }[]
}

async function demo(admin: TestClient, invoiceNo: string) {
  const { data } = await admin.get<{ data: { name: string }[] }>(
    `/api/table/${enc(T)}?filters=${enc(JSON.stringify([['invoice_no', '=', invoiceNo]]))}&order_by=${enc('created_at asc')}`,
  )
  return Promise.all(data.map((d) => admin.get<Inv>(`/api/table/${enc(T)}/${enc(d.name)}`)))
}

const act = (c: TestClient, name: string, action: string) =>
  c.post(`/api/table/${enc(T)}/${enc(name)}:apply_workflow_action`, { action })

const toorDal = (qty: number, invoice_no = `KAV-T-${Math.random().toString(36).slice(2, 7)}`) => ({
  invoice_no,
  invoice_date: '2026-12-18',
  vendor_gstin: '32KAVDE1234F1Z8',
  vendor_name: 'Kaveri Foods',
  po_number: '4500012346',
  site: 'EKL 9151',
  bank_suffix: '5678',
  invoice_total: qty * 120 * 1.05,
  lines: [{ article_code: '100102', description: 'Toor Dal 1kg', qty, rate: 120, gst_rate: 5, hsn: '0713', discount: 0 }],
})

describe('Invoice Verify: install', () => {
  test('installs its tables, a role-scoped launcher page, and demo data already matched', async ({ admin }) => {
    await install()
    const [page] = await sql`select label, module from home_page where name = 'invoice-verify'`
    expect(page).toMatchObject({ label: 'Invoice Verify', module: 'Invoice Verify' })
    const roles = await sql`select role from home_page_role where parent = 'invoice-verify' order by role`
    expect(roles.map((r) => r.role)).toEqual(Object.values(IV_ROLES).sort())

    const [clean] = await demo(admin, 'ME-310')
    expect(clean).toMatchObject({ match_status: 'Matched', invoice_state: 'Review' })
    expect(Number(clean.open_exceptions)).toBe(0)
    expect(clean.lines[0]).toMatchObject({ line_result: 'Matched', eligible_qty: 80 })

    const [bad] = await demo(admin, 'INV-4582')
    expect(bad.match_status).toBe('Exception')
    expect(bad.exception_summary).toMatch(/Quantity mismatch/)
    expect(bad.exception_summary).toMatch(/Rate mismatch/)
    expect(bad.exception_summary).toMatch(/HSN mismatch/)

    const [first, copy] = await demo(admin, 'KAV-1938')
    expect(first.match_status).toBe('Matched')
    expect(copy.match_status).toBe('Duplicate')

    const [gst] = await demo(admin, 'ME-309')
    expect(gst.exception_summary).toMatch(/GST mismatch/)
    const [grn] = await demo(admin, 'KAV-1940')
    expect(grn.exception_summary).toMatch(/GRN pending/)

    // The workbench holds one routed row per issue.
    const ex = await sql`select owner_team, sla from iv_exception where invoice = ${bad.name} order by name`
    expect(ex.map((e) => e.owner_team)).toEqual(expect.arrayContaining(['Receiving', 'Procurement', 'Tax']))
  })

  test('uninstall removes the tables, the launcher page and every role nobody holds', async () => {
    await install()
    await uninstallApp('invoice-verify')
    expect(await sql`select 1 from table_def where name like 'IV %'`).toHaveLength(0)
    expect(await sql`select 1 from home_page where name = 'invoice-verify'`).toHaveLength(0)
    // A role still held by a user outlives the app (shared roles); every
    // role nobody holds is gone.
    expect(
      await sql`select 1 from role r where r.name like 'IV %'
                and not exists (select 1 from has_role h where h.role = r.name)`,
    ).toHaveLength(0)
  })
})

describe('Invoice Verify: access is restricted to IV role holders', () => {
  test('a user without an IV role sees neither the launcher nor any invoice', async ({ client, createUser }) => {
    await install()
    await expect(client.get(`/api/table/${enc(T)}`)).rejects.toMatchObject({ status: 403 })
    await expect(client.get(`/api/table/${enc('IV Exception')}`)).rejects.toMatchObject({ status: 403 })
    const pages = await client.get<{ pages: { name: string }[] }>('/api/home_pages')
    expect(pages.pages.map((p) => p.name)).not.toContain('invoice-verify')

    const tester = await createUser({ roles: [IV_ROLES.checker] })
    const seen = await tester.get<{ pages: { name: string; cards: { links: { link_to: string }[] }[] }[] }>('/api/home_pages')
    const iv = seen.pages.find((p) => p.name === 'invoice-verify')
    expect(iv?.cards.flatMap((c) => c.links.map((l) => l.link_to))).toEqual(
      expect.arrayContaining(['IV Invoice', 'IV Exception', 'IV PO Line']),
    )
  })

  test('no grant names the implicit All role', async () => {
    await install()
    expect(await sql`select 1 from permission where ref_table like 'IV %' and role = 'All'`).toHaveLength(0)
  })

  test('computed columns cannot be set by the client', async ({ createUser }) => {
    await install()
    const maker = await createUser({ roles: [IV_ROLES.maker] })
    const doc = await maker.post<Inv>('/api/save_doc', {
      doctype: T,
      doc: { ...toorDal(500), match_status: 'Matched', open_exceptions: 0 },
    })
    expect(doc.match_status).toBe('Exception')
    expect(Number(doc.open_exceptions)).toBeGreaterThan(0)
  })
})

describe('Invoice Verify: maker → checker → controller with segregation of duties', () => {
  test('the full happy path, each step by a different person', async ({ createUser }) => {
    await install()
    const maker = await createUser({ roles: [IV_ROLES.maker] })
    const checker = await createUser({ roles: [IV_ROLES.checker] })
    const controller = await createUser({ roles: [IV_ROLES.controller] })
    const doc = await maker.post<Inv>('/api/save_doc', { doctype: T, doc: toorDal(10) })
    expect(doc.match_status).toBe('Matched')

    await act(maker, doc.name, 'Submit for Approval')
    await act(checker, doc.name, 'Approve')
    await act(controller, doc.name, 'Post to ERP')
    await act(controller, doc.name, 'Mark Paid')
    const done = await controller.get<Inv & { sap_document: string }>(`/api/table/${enc(T)}/${enc(doc.name)}`)
    expect(done.invoice_state).toBe('Paid')
    expect(done.sap_document).toMatch(/^SAP-DEMO-/)
  })

  test('an invoice with exceptions cannot be submitted', async ({ createUser }) => {
    await install()
    const maker = await createUser({ roles: [IV_ROLES.maker] })
    const doc = await maker.post<Inv>('/api/save_doc', { doctype: T, doc: toorDal(999) })
    await expect(act(maker, doc.name, 'Submit for Approval')).rejects.toMatchObject({ status: 417 })
  })

  test('a tester holding every IV role still cannot approve their own invoice', async ({ createUser }) => {
    await install()
    const allRoles = await createUser({ roles: Object.values(IV_ROLES) })
    const approver = await createUser({ roles: [IV_ROLES.checker, IV_ROLES.controller] })
    const poster = await createUser({ roles: [IV_ROLES.controller] })
    const doc = await allRoles.post<Inv>('/api/save_doc', { doctype: T, doc: toorDal(5) })
    await act(allRoles, doc.name, 'Submit for Approval')
    await expect(act(allRoles, doc.name, 'Approve')).rejects.toMatchObject({ status: 403 })
    await expect(act(allRoles, doc.name, 'Reject')).rejects.toMatchObject({ status: 403 })
    await act(approver, doc.name, 'Approve')
    // Neither the creator nor the approver may post it.
    await expect(act(allRoles, doc.name, 'Post to ERP')).rejects.toMatchObject({ status: 403 })
    await expect(act(approver, doc.name, 'Post to ERP')).rejects.toMatchObject({ status: 403 })
    await act(poster, doc.name, 'Post to ERP')
  })

  test('the maker cannot reject; a submitted invoice is locked against edits', async ({ createUser }) => {
    await install()
    const maker = await createUser({ roles: [IV_ROLES.maker] })
    const doc = await maker.post<Inv>('/api/save_doc', { doctype: T, doc: toorDal(5) })
    await act(maker, doc.name, 'Submit for Approval')
    await expect(act(maker, doc.name, 'Reject')).rejects.toMatchObject({ status: 403 })
    const cur = await maker.get<{ updated_at: string }>(`/api/table/${enc(T)}/${enc(doc.name)}`)
    await expect(
      maker.post('/api/save_doc', { doctype: T, doc: { name: doc.name, updated_at: cur.updated_at, invoice_total: 1 } }),
    ).rejects.toMatchObject({ status: 417 })
  })
})

describe('Invoice Verify: quantity reservation and the live re-match', () => {
  test('two invoices cannot both be approved against the same received quantity', async ({ createUser }) => {
    await install()
    const maker = await createUser({ roles: [IV_ROLES.maker] })
    const checker = await createUser({ roles: [IV_ROLES.checker] })
    // PO 4500012346: received 200, previously billed 20; the demo KAV-1938
    // (150, still in Review) reserves nothing. Eligible = 180.
    const a = await maker.post<Inv>('/api/save_doc', { doctype: T, doc: toorDal(100) })
    const b = await maker.post<Inv>('/api/save_doc', { doctype: T, doc: toorDal(100) })
    expect(a.match_status).toBe('Matched')
    expect(b.match_status).toBe('Matched') // both matched while neither is reserved
    await act(maker, a.name, 'Submit for Approval')
    // b's stored match is now stale: the live re-match refuses it.
    await expect(act(maker, b.name, 'Submit for Approval')).rejects.toMatchObject({ status: 417 })
    await act(checker, a.name, 'Approve')

    // Re-saving b refreshes its exceptions: only 80 remain eligible.
    const cur = await maker.get<{ updated_at: string }>(`/api/table/${enc(T)}/${enc(b.name)}`)
    const fresh = await maker.post<Inv>('/api/save_doc', {
      doctype: T,
      doc: { name: b.name, updated_at: cur.updated_at },
    })
    expect(fresh.match_status).toBe('Exception')
    expect(fresh.exception_summary).toMatch(/Billed 100; eligible 80/)
  })

  test('a vendor alias maps a printed description onto the PO article', async ({ admin, createUser }) => {
    await install()
    const maker = await createUser({ roles: [IV_ROLES.maker] })
    const doc = toorDal(10)
    doc.lines[0] = { ...doc.lines[0], article_code: '', description: 'TUR DAL PREMIUM 1KG' }
    const before = await maker.post<Inv>('/api/save_doc', { doctype: T, doc })
    expect(before.exception_summary).toMatch(/Article mapping missing/)
    await maker.post('/api/save_doc', {
      doctype: 'IV Article Alias',
      doc: { vendor: '32KAVDE1234F1Z8', alias: 'Tur Dal Premium 1kg', article_code: '100102' },
    })
    const cur = await admin.get<{ updated_at: string }>(`/api/table/${enc(T)}/${enc(before.name)}`)
    const after = await maker.post<Inv>('/api/save_doc', {
      doctype: T,
      doc: { name: before.name, updated_at: cur.updated_at },
    })
    expect(after.match_status).toBe('Matched')
  })
})

describe('Invoice Verify: pure match rules', () => {
  const base = {
    invoice: { invoice_no: 'X', vendor_gstin: 'G1', invoice_date: '2026-12-18', invoice_total: 105, bank_suffix: '9999' },
    lines: [{ article_code: 'A', qty: 1, rate: 100, gst_rate: 5, hsn: 'H' }],
    vendor: { gstin: 'G1', vendor_name: 'V', bank_suffix: '1111', blocked: false },
    poLines: [{ name: 'P1', po_number: '1', vendor: 'G1', site: null, article_code: 'A', article_desc: 'a', ordered_qty: 5, received_qty: 5, previously_billed_qty: 0, rate: 100, gst_rate: 5, hsn: 'H' }],
    aliases: [],
    reserved: new Map<string, number>(),
    duplicateOf: null,
  }
  test('a bank account that differs from the vendor master is an immediate escalation', () => {
    const r = matchInvoice(base)
    expect(r.issues).toEqual([expect.objectContaining({ code: 'Bank anomaly', owner: 'Finance Controller', sla_hours: 0 })])
  })
  test('a >15% rate variance escalates beyond a plain rate mismatch', () => {
    const r = matchInvoice({
      ...base,
      invoice: { ...base.invoice, bank_suffix: '1111', invoice_total: 126 },
      lines: [{ ...base.lines[0], rate: 120 }],
    })
    expect(r.issues.map((i) => i.code)).toEqual(['Rate mismatch', 'Unusual purchase rate'])
  })
  test('Indian fiscal year runs April to March', () => {
    expect(fiscalYear('2026-12-18')).toBe('2026-27')
    expect(fiscalYear('2027-03-31')).toBe('2026-27')
    expect(fiscalYear('2027-04-01')).toBe('2027-28')
  })
})
