// Invoice Verify — purchase-to-pay invoice verification as an installable
// Featherbase app. Ported from the standalone JEYARAMA prototype, with its
// control gaps closed on the server:
//   • the 3-way match (PO ↔ GRN ↔ invoice) runs in a controller, never the
//     browser, and its results are read-only derived columns;
//   • maker → checker → controller is a workflow with allow_self_approval =
//     false on every approving step (no one approves their own work);
//   • forward steps re-match against live data (before_transition), and
//     quantity is reserved from Submitted onward;
//   • the audit trail is the platform's Version + Workflow Action history.
//
// ACCESS IS RESTRICTED BY DESIGN: no grant names the implicit 'All' role, and
// the launcher page is visible only to holders of the three IV roles. Assign
// those roles to the people who should see the app; everyone else sees
// nothing (Administrator excepted, as everywhere).
//
// REGISTERED at boot, NOT installed: POST /api/install_app
// { name: 'invoice-verify' } brings it up; uninstall removes exactly what
// install created.
import type { AppManifest, AppPermission } from '../../apps'
import { invoiceHooks } from './hooks'
import { lineGross, round2 } from './match'

export const IV_ROLES = {
  maker: 'IV AP Maker',
  checker: 'IV Finance Checker',
  controller: 'IV Finance Controller',
} as const
const ALL_IV = Object.values(IV_ROLES)
const MODULE = 'Invoice Verify'

const STATES = ['Review', 'Submitted', 'Approved', 'Posted', 'Paid', 'Rejected']

// --- Demo master data (synthetic; Phase 3 replaces it with a live SAP feed) ---
const vendors = [
  { gstin: '32ABCDE1234F1Z5', vendor_name: 'ABC Distributors', bank_suffix: '1234' },
  { gstin: '32KAVDE1234F1Z8', vendor_name: 'Kaveri Foods', bank_suffix: '5678' },
  { gstin: '32MALDE1234F1Z2', vendor_name: 'Malabar Essentials', bank_suffix: '9012' },
]
const poLines = [
  { po_number: '4500012345', po_line_no: 10, vendor: '32ABCDE1234F1Z5', site: 'ATK 1501', article_code: '100101', article_desc: 'Premium Rice 5kg', ordered_qty: 100, grn_number: '5000211001', received_qty: 95, previously_billed_qty: 0, rate: 500, gst_rate: 5, hsn: '1006' },
  { po_number: '4500012346', po_line_no: 10, vendor: '32KAVDE1234F1Z8', site: 'EKL 9151', article_code: '100102', article_desc: 'Toor Dal 1kg', ordered_qty: 200, grn_number: '5000211002', received_qty: 200, previously_billed_qty: 20, rate: 120, gst_rate: 5, hsn: '0713' },
  { po_number: '4500012347', po_line_no: 10, vendor: '32MALDE1234F1Z2', site: 'ATK 1501', article_code: '100103', article_desc: 'Dish Wash 500ml', ordered_qty: 80, grn_number: '5000211003', received_qty: 80, previously_billed_qty: 0, rate: 85, gst_rate: 18, hsn: '3402' },
  { po_number: '4500012348', po_line_no: 10, vendor: '32KAVDE1234F1Z8', site: 'EKL 9151', article_code: '100104', article_desc: 'Sugar 1kg', ordered_qty: 150, grn_number: null, received_qty: 0, previously_billed_qty: 0, rate: 42, gst_rate: 5, hsn: '1701' },
]

type DemoLine = { article_code: string; description: string; qty: number; rate: number; gst_rate: number; hsn: string; discount?: number }
function demoInvoice(po: (typeof poLines)[number], invoice_no: string, line: Omit<DemoLine, 'article_code' | 'description'>) {
  const v = vendors.find((x) => x.gstin === po.vendor)!
  const l: DemoLine = { article_code: po.article_code, description: po.article_desc, discount: 0, ...line }
  return {
    invoice_no,
    invoice_date: '2026-12-18',
    vendor_gstin: v.gstin,
    vendor_name: v.vendor_name,
    po_number: po.po_number,
    site: po.site,
    bank_suffix: v.bank_suffix,
    invoice_total: round2(lineGross(l)),
    source: 'Demo',
    lines: [l],
  }
}
// One clean invoice per outcome the workbench should show.
const demoInvoices = [
  demoInvoice(poLines[1], 'KAV-1938', { qty: 150, rate: 120, gst_rate: 5, hsn: '0713' }), // Matched
  demoInvoice(poLines[2], 'ME-310', { qty: 20, rate: 85, gst_rate: 18, hsn: '3402' }), // Matched
  demoInvoice(poLines[0], 'INV-4582', { qty: 100, rate: 520, gst_rate: 5, hsn: '1007' }), // qty + rate + HSN
  demoInvoice(poLines[2], 'ME-309', { qty: 60, rate: 85, gst_rate: 12, hsn: '3402' }), // GST
  demoInvoice(poLines[3], 'KAV-1940', { qty: 50, rate: 42, gst_rate: 5, hsn: '1701' }), // GRN pending
  demoInvoice(poLines[1], 'KAV-1938', { qty: 150, rate: 120, gst_rate: 5, hsn: '0713' }), // Duplicate
]

const read = (table: string, role: string): AppPermission => ({ table, role, can_read: true })
const collab = (table: string): AppPermission[] =>
  ALL_IV.map((role) => ({ table, role, can_read: true, can_write: true, can_create: true }))

const invoiceVerify: AppManifest = {
  name: 'invoice-verify',

  tables: [
    {
      name: 'IV Vendor',
      module: MODULE,
      id_pattern: 'field:gstin',
      title_column: 'vendor_name',
      columns: [
        { column_name: 'gstin', label: 'GSTIN', column_type: 'Data', reqd: true, unique: true, in_list_view: true },
        { column_name: 'vendor_name', label: 'Vendor', column_type: 'Data', reqd: true, in_list_view: true },
        { column_name: 'bank_suffix', label: 'Approved Bank A/c (last 4)', column_type: 'Data', in_list_view: true },
        { column_name: 'blocked', label: 'Blocked for Payment', column_type: 'Check', in_list_view: true },
      ],
    },
    {
      name: 'IV PO Line',
      module: MODULE,
      id_pattern: 'IVPO-.#####',
      title_column: 'article_desc',
      description: 'Purchase order lines with their goods receipt (GRN) quantity — the master the match runs against.',
      columns: [
        { column_name: 'po_number', label: 'PO Number', column_type: 'Data', reqd: true, in_list_view: true },
        { column_name: 'po_line_no', label: 'PO Line', column_type: 'Int' },
        { column_name: 'vendor', label: 'Vendor', column_type: 'Reference', reference_table: 'IV Vendor', reqd: true, in_list_view: true },
        { column_name: 'site', label: 'Receiving Site', column_type: 'Data', in_list_view: true },
        { column_name: 'article_code', label: 'Article', column_type: 'Data', in_list_view: true },
        { column_name: 'article_desc', label: 'Description', column_type: 'Data' },
        { column_name: 'grn_section', label: 'Goods Receipt', column_type: 'Section Break' },
        { column_name: 'ordered_qty', label: 'Ordered Qty', column_type: 'Float' },
        { column_name: 'grn_number', label: 'GRN', column_type: 'Data' },
        { column_name: 'received_qty', label: 'Received Qty', column_type: 'Float', in_list_view: true },
        { column_name: 'previously_billed_qty', label: 'Previously Billed Qty', column_type: 'Float' },
        { column_name: 'price_section', label: 'Price & Tax', column_type: 'Section Break' },
        { column_name: 'rate', label: 'PO Rate', column_type: 'Currency', in_list_view: true },
        { column_name: 'gst_rate', label: 'GST %', column_type: 'Float' },
        { column_name: 'hsn', label: 'HSN', column_type: 'Data' },
      ],
    },
    {
      name: 'IV Article Alias',
      module: MODULE,
      id_pattern: 'hash',
      title_column: 'alias',
      description: "A vendor's printed description confirmed as one of our articles; the match uses it for that vendor's future invoices.",
      columns: [
        { column_name: 'vendor', label: 'Vendor', column_type: 'Reference', reference_table: 'IV Vendor', reqd: true, in_list_view: true },
        { column_name: 'alias', label: 'Vendor Description', column_type: 'Data', reqd: true, in_list_view: true },
        { column_name: 'article_code', label: 'Our Article', column_type: 'Data', reqd: true, in_list_view: true },
      ],
    },
    {
      name: 'IV Invoice Line',
      module: MODULE,
      kind: 'sub_table',
      columns: [
        { column_name: 'article_code', label: 'Article', column_type: 'Data', in_list_view: true },
        { column_name: 'description', label: 'Description', column_type: 'Data', in_list_view: true },
        { column_name: 'qty', label: 'Qty', column_type: 'Float', in_list_view: true },
        { column_name: 'rate', label: 'Rate', column_type: 'Currency', in_list_view: true },
        { column_name: 'discount', label: 'Discount ₹', column_type: 'Currency' },
        { column_name: 'gst_rate', label: 'GST %', column_type: 'Float', in_list_view: true },
        { column_name: 'hsn', label: 'HSN', column_type: 'Data', in_list_view: true },
        { column_name: 'po_line', label: 'Matched PO Line', column_type: 'Data', read_only: true },
        { column_name: 'eligible_qty', label: 'Eligible Qty', column_type: 'Float', read_only: true, in_list_view: true },
        { column_name: 'eligible_value', label: 'Eligible Value', column_type: 'Currency', read_only: true },
        { column_name: 'line_result', label: 'Result', column_type: 'Data', read_only: true, in_list_view: true },
      ],
    },
    {
      name: 'IV Invoice',
      module: MODULE,
      id_pattern: 'IVI-.#####',
      title_column: 'invoice_no',
      columns: [
        { column_name: 'invoice_no', label: 'Invoice No.', column_type: 'Data', reqd: true, in_list_view: true },
        { column_name: 'invoice_date', label: 'Invoice Date', column_type: 'Date', reqd: true },
        { column_name: 'vendor_gstin', label: 'Vendor GSTIN', column_type: 'Data', reqd: true },
        { column_name: 'vendor_name', label: 'Vendor', column_type: 'Data', in_list_view: true },
        { column_name: 'col_1', column_type: 'Column Break' },
        { column_name: 'po_number', label: 'PO Number', column_type: 'Data', in_list_view: true },
        { column_name: 'site', label: 'Receiving Site', column_type: 'Data' },
        { column_name: 'bank_suffix', label: 'Bank A/c on Invoice (last 4)', column_type: 'Data' },
        { column_name: 'invoice_total', label: 'Invoice Total', column_type: 'Currency', reqd: true, in_list_view: true },
        { column_name: 'col_2', column_type: 'Column Break' },
        { column_name: 'attachment', label: 'Original Invoice', column_type: 'Attach' },
        { column_name: 'source', label: 'Source', column_type: 'Choice', choices: 'Manual\nUpload\nDemo', default_value: 'Manual' },
        { column_name: 'lines_section', label: 'Invoice Lines', column_type: 'Section Break' },
        { column_name: 'lines', label: 'Lines', column_type: 'Sub-table', row_table: 'IV Invoice Line' },
        { column_name: 'match_section', label: 'Verification (computed by the server)', column_type: 'Section Break' },
        {
          column_name: 'invoice_state', label: 'Stage', column_type: 'Choice', choices: STATES.join('\n'),
          default_value: 'Review', read_only: true, in_list_view: true,
        },
        { column_name: 'match_status', label: 'Match', column_type: 'Choice', choices: 'Matched\nException\nDuplicate', read_only: true, in_list_view: true },
        { column_name: 'open_exceptions', label: 'Open Exceptions', column_type: 'Int', read_only: true },
        { column_name: 'col_3', column_type: 'Column Break' },
        { column_name: 'billed_total', label: 'Line Items Total', column_type: 'Currency', read_only: true },
        { column_name: 'eligible_value', label: 'Eligible Value', column_type: 'Currency', read_only: true },
        { column_name: 'variance', label: 'Variance (Total − Eligible)', column_type: 'Currency', read_only: true },
        { column_name: 'col_4', column_type: 'Column Break' },
        { column_name: 'fiscal_year', label: 'Fiscal Year', column_type: 'Data', read_only: true },
        { column_name: 'sap_document', label: 'ERP Document (simulated)', column_type: 'Data', read_only: true },
        { column_name: 'file_hash', label: 'File SHA-256', column_type: 'Data', read_only: true, hidden: true },
        { column_name: 'exception_summary', label: 'Exceptions', column_type: 'Long Text', read_only: true },
      ],
    },
    {
      name: 'IV Exception',
      module: MODULE,
      id_pattern: 'prompt',
      title_column: 'check_code',
      description: 'Open match exceptions routed to the owning team. Derived from the invoice — recomputed on every save.',
      columns: [
        { column_name: 'invoice', label: 'Invoice', column_type: 'Reference', reference_table: 'IV Invoice', read_only: true, in_list_view: true },
        { column_name: 'invoice_no', label: 'Invoice No.', column_type: 'Data', read_only: true },
        { column_name: 'vendor_name', label: 'Vendor', column_type: 'Data', read_only: true },
        { column_name: 'check_code', label: 'Check', column_type: 'Data', read_only: true, in_list_view: true },
        { column_name: 'owner_team', label: 'Owner', column_type: 'Data', read_only: true, in_list_view: true },
        { column_name: 'sla', label: 'SLA', column_type: 'Data', read_only: true, in_list_view: true },
        { column_name: 'due_by', label: 'Due By', column_type: 'Datetime', read_only: true, in_list_view: true },
        { column_name: 'line_no', label: 'Line', column_type: 'Int', read_only: true },
        { column_name: 'detail', label: 'Detail', column_type: 'Text', read_only: true },
      ],
    },
  ],

  roles: [...ALL_IV],

  // Deliberately NO grant to 'All': only holders of an IV role see any data.
  permissions: [
    { table: 'IV Invoice', role: IV_ROLES.maker, can_read: true, can_write: true, can_create: true },
    read('IV Invoice', IV_ROLES.checker),
    read('IV Invoice', IV_ROLES.controller),
    ...ALL_IV.map((r) => read('IV Exception', r)),
    // Masters are read-only to every IV role: in Phase 1 an Administrator
    // maintains the demo master; Phase 3 replaces it with a live ERP feed.
    // Letting an approver edit PO/GRN/bank data would defeat the match.
    ...ALL_IV.map((r) => read('IV PO Line', r)),
    ...ALL_IV.map((r) => read('IV Vendor', r)),
    { table: 'IV Article Alias', role: IV_ROLES.maker, can_read: true, can_write: true, can_create: true },
    read('IV Article Alias', IV_ROLES.checker),
    read('IV Article Alias', IV_ROLES.controller),
    // Collaboration on invoices: attachments, comments, history, dashboard.
    ...collab('File'),
    ...collab('Comment'),
    ...ALL_IV.map((r) => read('Version', r)),
    ...ALL_IV.map((r) => read('Dashboard', r)),
  ],

  doc_events: { 'IV Invoice': invoiceHooks },

  home_page: {
    name: 'invoice-verify',
    label: 'Invoice Verify',
    icon: '🧾',
    module: MODULE,
    sequence: 40,
    roles: [...ALL_IV],
    links: [
      { label: 'Work', type: 'Card Break' },
      { label: 'Invoices', link_to: 'IV Invoice' },
      { label: 'Exceptions', link_to: 'IV Exception' },
      { label: 'Masters', type: 'Card Break' },
      { label: 'Purchase Orders & GRN', link_to: 'IV PO Line' },
      { label: 'Vendors', link_to: 'IV Vendor' },
      { label: 'Vendor Article Aliases', link_to: 'IV Article Alias' },
    ],
    shortcuts: [{ label: 'Verification Overview', type: 'dashboard', link_to: 'Invoice Verify Overview' }],
  },

  fixtures: [
    {
      table: 'Workflow',
      rows: [
        {
          name: 'IV Invoice Approval',
          ref_table: 'IV Invoice',
          is_active: true,
          state_field: 'invoice_state',
          states: [
            { state: 'Review', target_status: 'draft' },
            { state: 'Submitted', target_status: 'submitted' },
            { state: 'Approved', target_status: 'submitted' },
            { state: 'Posted', target_status: 'submitted' },
            { state: 'Paid', target_status: 'submitted' },
            { state: 'Rejected', target_status: 'cancelled' },
          ],
          transitions: [
            { state: 'Review', action: 'Submit for Approval', next_state: 'Submitted', allowed: IV_ROLES.maker, condition: 'Number(doc.open_exceptions) === 0' },
            { state: 'Submitted', action: 'Approve', next_state: 'Approved', allowed: IV_ROLES.checker, condition: 'Number(doc.open_exceptions) === 0', allow_self_approval: false },
            { state: 'Submitted', action: 'Return to Maker', next_state: 'Review', allowed: IV_ROLES.checker, allow_self_approval: false },
            // Rejection is a checker decision on a submitted invoice — the
            // maker cannot unilaterally reject (a prototype gap).
            { state: 'Submitted', action: 'Reject', next_state: 'Rejected', allowed: IV_ROLES.checker, allow_self_approval: false },
            { state: 'Approved', action: 'Post to ERP', next_state: 'Posted', allowed: IV_ROLES.controller, condition: 'Number(doc.open_exceptions) === 0', allow_self_approval: false },
            { state: 'Posted', action: 'Mark Paid', next_state: 'Paid', allowed: IV_ROLES.controller },
          ],
        },
      ],
    },
    {
      table: 'Dashboard',
      rows: [
        {
          name: 'Invoice Verify Overview',
          label: 'Invoice Verify Overview',
          config: {
            cards: [
              { label: 'Ready to submit', doctype: 'IV Invoice', filters: [['invoice_state', '=', 'Review'], ['match_status', '=', 'Matched']] },
              { label: 'Exceptions', doctype: 'IV Invoice', filters: [['invoice_state', '=', 'Review'], ['match_status', '=', 'Exception']] },
              { label: 'Duplicates', doctype: 'IV Invoice', filters: [['invoice_state', '=', 'Review'], ['match_status', '=', 'Duplicate']] },
              { label: 'Awaiting approval', doctype: 'IV Invoice', filters: [['invoice_state', '=', 'Submitted']] },
              { label: 'Awaiting posting', doctype: 'IV Invoice', filters: [['invoice_state', '=', 'Approved']] },
              { label: 'Open exception lines', doctype: 'IV Exception' },
            ],
            charts: [
              { label: 'Invoices by stage', doctype: 'IV Invoice', group_by: 'invoice_state' },
              { label: 'Open exceptions by owner', doctype: 'IV Exception', group_by: 'owner_team' },
              { label: 'Open exceptions by check', doctype: 'IV Exception', group_by: 'check_code' },
            ],
          },
        },
      ],
    },
    { table: 'IV Vendor', rows: vendors },
    { table: 'IV PO Line', rows: poLines },
    // Demo invoices go through the real save lifecycle, so they arrive
    // already matched by the controller above.
    { table: 'IV Invoice', rows: demoInvoices },
  ],
}

export default invoiceVerify
