import { expect, test, type APIRequestContext } from '@playwright/test'
import { readFileSync } from 'node:fs'
import * as XLSX from 'xlsx'

const ADMIN_PWD = process.env.ADMIN_PASSWORD ?? 'admin'
const DT = 'List Export DT'
const N = 25 // more than one list page (20), so the export must page

let auth: Record<string, string>

// The List view exports every row matching the current filters — not just
// the visible page — with the visible columns, as CSV or XLSX, and records
// the export in the Access Log.

test.beforeAll(async ({ request }: { request: APIRequestContext }) => {
  const login = await request.post('/api/login', { data: { usr: 'Administrator', pwd: ADMIN_PWD } })
  auth = { Authorization: `Bearer ${((await login.json()) as { token: string }).token}` }
  const dt = await request.post('/api/doctype', {
    headers: auth,
    data: {
      name: DT,
      columns: [
        { column_name: 'title', column_type: 'Data', label: 'Title', in_list_view: true },
        { column_name: 'stage', column_type: 'Data', label: 'Stage', in_list_view: true },
        { column_name: 'qty', column_type: 'Int', label: 'Qty', in_list_view: true },
      ],
    },
  })
  if (![201, 409].includes(dt.status())) throw new Error(`doctype: ${dt.status()}`)
  const listed = (await (
    await request.get(`/api/table/${encodeURIComponent(DT)}?limit_page_length=500`, { headers: auth })
  ).json()) as { data: { name: string }[] }
  for (const row of listed.data)
    await request.delete(`/api/table/${encodeURIComponent(DT)}/${row.name}`, { headers: auth })
  for (let i = 1; i <= N; i++) {
    await request.post(`/api/table/${encodeURIComponent(DT)}`, {
      headers: auth,
      data: { title: `item, "${i}"`, stage: i <= 5 ? 'hot' : 'cold', qty: i },
    })
  }
})

async function login(page: import('@playwright/test').Page) {
  await page.goto('/login')
  await page.fill('input[name=email]', 'Administrator')
  await page.fill('input[name=password]', ADMIN_PWD)
  await page.click('button[type=submit]')
  await page.waitForURL(/\/admin/)
}

test('List export: CSV and XLSX carry every matching row, beyond the visible page', async ({
  page,
  request,
}) => {
  await login(page)
  await page.goto(`/admin/${encodeURIComponent(DT)}`)
  await expect(page.getByTestId('list-total')).toContainText(`${N} total`)
  await expect(page.getByTestId('row-check')).toHaveCount(20)

  await page.getByTestId('list-export').click()
  const [csvDl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('list-export-csv').click(),
  ])
  expect(csvDl.suggestedFilename()).toBe('list-export-dt.csv')
  const raw = readFileSync((await csvDl.path())!, 'utf8')
  expect(raw.startsWith('\uFEFF')).toBe(true)
  const lines = raw.slice(1).split('\n')
  expect(lines[0]).toBe('Name,Title,Stage,Qty')
  expect(lines).toHaveLength(N + 1)
  // Commas and quotes in values are CSV-escaped.
  expect(lines.some((l) => l.includes('"item, ""25"""'))).toBe(true)

  await page.getByTestId('list-export').click()
  const [xlsxDl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('list-export-xlsx').click(),
  ])
  expect(xlsxDl.suggestedFilename()).toBe('list-export-dt.xlsx')
  const wb = XLSX.read(readFileSync((await xlsxDl.path())!), { type: 'buffer' })
  const grid = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets[wb.SheetNames[0]], {
    header: 1,
  })
  expect(grid[0]).toEqual(['Name', 'Title', 'Stage', 'Qty'])
  expect(grid).toHaveLength(N + 1)
  // Numbers stay numbers in Excel.
  expect(grid.slice(1).map((r) => r[3]).reduce((a, b) => Number(a) + Number(b), 0)).toBe(
    (N * (N + 1)) / 2,
  )

  // PLAT-007: both exports are in the Access Log.
  const log = (await (
    await request.get(
      `/api/table/Access%20Log?filters=${encodeURIComponent(JSON.stringify([['ref_table', '=', DT]]))}&fields=${encodeURIComponent(JSON.stringify(['method']))}&limit_page_length=50`,
      { headers: auth },
    )
  ).json()) as { data: { method: string }[] }
  const methods = log.data.map((r) => r.method)
  expect(methods).toContain('csv')
  expect(methods).toContain('xlsx')
})

test('List export respects the active filter', async ({ page }) => {
  await login(page)
  const filters = encodeURIComponent(JSON.stringify([['stage', '=', 'hot']]))
  await page.goto(`/admin/${encodeURIComponent(DT)}?filters=${filters}`)
  await expect(page.getByTestId('list-total')).toContainText('5 total')
  await page.getByTestId('list-export').click()
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('list-export-csv').click(),
  ])
  const lines = readFileSync((await dl.path())!, 'utf8').slice(1).split('\n')
  expect(lines).toHaveLength(6)
  expect(lines.slice(1).every((l) => l.includes(',hot,'))).toBe(true)
})
