// Segregation of duties on workflow transitions. A Workflow Transition may
// set `allow_self_approval = false`: the transition is then refused to the
// user who CREATED the row and to the user who performed the transition that
// brought the row into its current state (maker ≠ checker, checker ≠
// poster). Default true keeps every existing workflow unchanged. Idempotent:
// adds the column + column_def only if missing.
import { sql } from '../src/db'

export async function up() {
  const [dt] = await sql`select 1 from table_def where name = 'Workflow Transition'`
  if (!dt) return
  await sql.unsafe(
    `alter table workflow_transition add column if not exists "allow_self_approval" boolean default true`,
  )
  const existing = await sql`
    select 1 from column_def where parent = 'Workflow Transition' and column_name = 'allow_self_approval'`
  if (existing.length) return
  const [{ maxidx }] = await sql`
    select coalesce(max(position), 0)::int as maxidx from column_def where parent = 'Workflow Transition'`
  await sql`insert into column_def ${sql({
    parent: 'Workflow Transition',
    position: (maxidx as number) + 1,
    column_name: 'allow_self_approval',
    label: 'Allow Self Approval',
    column_type: 'Check',
    reqd: false,
    unique: false,
    default_value: '1',
    read_only: false,
    hidden: false,
    in_list_view: true,
    tier: 'basic',
  })}`
}
