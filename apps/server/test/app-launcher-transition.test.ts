import { describe, expect } from 'vitest'
import { test } from './pg-test'
import { installAppFromManifest, uninstallApp } from '../src/apps'
import { registerController, unregisterController, type TableController } from '../src/controllers'
import { sql } from '../src/db'

// Two generic pieces Invoice Verify needed, tested on their own:
//  • an app manifest's `home_page` — the app's own launcher entry, scoped to
//    roles and removed on uninstall;
//  • the `before_transition` hook — runs inside the workflow step's
//    transaction; throwing refuses the step and leaves no audit trace.

describe('app manifest home_page (launcher entry)', () => {
  test('creates a curated, role-scoped page instead of a module page, and uninstall removes it', async ({
    createUser,
  }) => {
    await installAppFromManifest({
      name: 'launcher-demo',
      tables: [{ name: 'Launcher Demo Item', module: 'Launcher Demo', columns: [{ column_name: 'title', column_type: 'Data' }] }],
      roles: ['Launcher Demo User'],
      permissions: [{ table: 'Launcher Demo Item', role: 'Launcher Demo User', can_read: true }],
      home_page: {
        name: 'launcher-demo',
        label: 'Launcher Demo',
        roles: ['Launcher Demo User'],
        links: [{ label: 'Items', link_to: 'Launcher Demo Item' }],
      },
    })
    // No auto module page alongside the curated one.
    expect(await sql`select name from home_page where module = 'Launcher Demo'`).toEqual([{ name: 'launcher-demo' }])

    const outsider = await createUser({ roles: [] })
    const insider = await createUser({ roles: ['Launcher Demo User'] })
    const names = async (c: typeof outsider) =>
      (await c.get<{ pages: { name: string }[] }>('/api/home_pages')).pages.map((p) => p.name)
    expect(await names(outsider)).not.toContain('launcher-demo')
    expect(await names(insider)).toContain('launcher-demo')

    await uninstallApp('launcher-demo')
    expect(await sql`select 1 from home_page where name = 'launcher-demo'`).toHaveLength(0)
  })
})

describe('before_transition hook', () => {
  test('sees the step, can veto it atomically, and can write alongside it', async ({ admin }) => {
    const DT = 'Bt Wf Doc'
    await admin.post('/api/doctype', {
      name: DT,
      id_pattern: 'prompt',
      columns: [{ column_name: 'title', column_type: 'Data' }, { column_name: 'note', column_type: 'Data', read_only: true }],
    })
    await admin.post('/api/save_doc', {
      doctype: 'Workflow',
      doc: {
        name: 'Bt Flow', ref_table: DT, is_active: true,
        states: [{ state: 'Open', target_status: 'draft' }, { state: 'Done', target_status: 'draft' }],
        transitions: [{ state: 'Open', action: 'Finish', next_state: 'Done', allowed: 'System Manager' }],
      },
    })
    await admin.post(`/api/table/${encodeURIComponent(DT)}`, { name: 'veto', title: 'x' })
    await admin.post(`/api/table/${encodeURIComponent(DT)}`, { name: 'ok', title: 'y' })
    const seen: unknown[] = []
    const ctl: TableController = {
      table: DT,
      hooks: {
        before_transition: async (ctx) => {
          seen.push(ctx.transition)
          if (ctx.row.name === 'veto') throw new Error('vetoed')
          await ctx.tx`update bt_wf_doc set note = 'stamped' where name = ${String(ctx.row.name)}`
        },
      },
    }
    registerController(ctl)
    try {
      const url = (n: string) => `/api/table/${encodeURIComponent(DT)}/${n}:apply_workflow_action`
      await expect(admin.post(url('veto'), { action: 'Finish' })).rejects.toBeTruthy()
      const [vetoed] = await sql`select workflow_state from bt_wf_doc where name = 'veto'`
      expect(vetoed.workflow_state).not.toBe('Done')
      expect(await sql`select 1 from workflow_action where ref_name = 'veto'`).toHaveLength(0)

      await admin.post(url('ok'), { action: 'Finish' })
      const [ok] = await sql`select workflow_state, note from bt_wf_doc where name = 'ok'`
      expect(ok).toEqual({ workflow_state: 'Done', note: 'stamped' })
      expect(seen[0]).toEqual({ action: 'Finish', from: 'Open', to: 'Done' })
    } finally {
      unregisterController(ctl)
    }
  })
})
