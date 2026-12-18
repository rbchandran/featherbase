import { describe, expect } from 'vitest'
import { test } from './pg-test'
import type { TestClient } from 'feather-testing-postgres'

// Segregation of duties: a transition with allow_self_approval = false is
// refused (hidden from the actions list AND rejected by the server) for the
// row's creator and for whoever performed the transition into the current
// state. Everyone else holding the role may take it.

const DT = 'SoD Wf Claim'
const MAKER = 'SoD Maker'
const CHECKER = 'SoD Checker'
const enc = encodeURIComponent

async function setup(admin: TestClient) {
  await admin.post('/api/doctype', {
    name: DT,
    id_pattern: 'prompt',
    columns: [{ column_name: 'title', column_type: 'Data' }],
  })
  for (const role of [MAKER, CHECKER]) await admin.post('/api/save_doc', { doctype: 'Role', doc: { name: role } })
  await admin.post('/api/save_doc', {
    doctype: 'Permission',
    doc: { ref_table: DT, role: MAKER, can_read: true, can_write: true, can_create: true },
  })
  await admin.post('/api/save_doc', {
    doctype: 'Permission',
    doc: { ref_table: DT, role: CHECKER, can_read: true },
  })
  await admin.post('/api/save_doc', {
    doctype: 'Workflow',
    doc: {
      name: 'SoD Flow',
      ref_table: DT,
      is_active: true,
      states: [
        { state: 'Draft', target_status: 'draft' },
        { state: 'Submitted', target_status: 'draft' },
        { state: 'Approved', target_status: 'draft' },
      ],
      transitions: [
        // Submit stays self-service (default allow_self_approval).
        { state: 'Draft', action: 'Submit', next_state: 'Submitted', allowed: MAKER },
        { state: 'Submitted', action: 'Approve', next_state: 'Approved', allowed: CHECKER, allow_self_approval: false },
      ],
    },
  })
}

const act = (c: TestClient, name: string, action: string) =>
  c.post(`/api/table/${enc(DT)}/${enc(name)}:apply_workflow_action`, { action })
const actions = async (c: TestClient, name: string) =>
  (await c.get<{ actions: { action: string }[] }>(`/api/workflow/${enc(DT)}/${enc(name)}`)).actions.map(
    (a) => a.action,
  )

describe('workflow allow_self_approval', () => {
  test('the creator cannot approve their own row, even holding the approving role', async ({
    admin,
    createUser,
  }) => {
    await setup(admin)
    const both = await createUser({ roles: [MAKER, CHECKER] })
    const checker = await createUser({ roles: [CHECKER] })
    await both.post(`/api/table/${enc(DT)}`, { name: 'c1', title: 'Claim' })
    await act(both, 'c1', 'Submit')

    expect(await actions(both, 'c1')).toEqual([])
    await expect(act(both, 'c1', 'Approve')).rejects.toMatchObject({ status: 403 })

    expect(await actions(checker, 'c1')).toEqual(['Approve'])
    await act(checker, 'c1', 'Approve')
  })

  test('whoever performed the previous step cannot take the next restricted one', async ({
    admin,
    createUser,
  }) => {
    await setup(admin)
    const maker = await createUser({ roles: [MAKER] })
    const submitter = await createUser({ roles: [MAKER, CHECKER] })
    const checker = await createUser({ roles: [CHECKER] })
    await maker.post(`/api/table/${enc(DT)}`, { name: 'c2', title: 'Claim' })
    await act(submitter, 'c2', 'Submit') // a different maker submits
    await expect(act(submitter, 'c2', 'Approve')).rejects.toMatchObject({ status: 403 })
    await act(checker, 'c2', 'Approve')
  })

  test('Administrator is bound too: the role gate is waived, segregation of duties is not', async ({
    admin,
  }) => {
    await setup(admin)
    await admin.post(`/api/table/${enc(DT)}`, { name: 'c3', title: 'Claim' })
    await act(admin, 'c3', 'Submit')
    expect(await actions(admin, 'c3')).toEqual([])
    await expect(act(admin, 'c3', 'Approve')).rejects.toMatchObject({ status: 403 })
  })
})
