import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import { columns as lay } from '../editor/view'
import { DEFAULT_COLUMNS, checkColumns, columnName, formatColumns, parseColumns, type ColumnDef } from '../src/columns'
import { setLang } from '../src/lang'
import type { Board, Doc, Summary } from '../src/protocol'
import { changeField, loadTask, readColumns, writeColumns } from '../src/store'
import * as main from '../src/worker'
import { OLD_AFTER } from '../src/worker'

setLang('en')
let root = ''
const file = () => join(root, 'tasks/columns.json')
beforeEach(() => {
  setLang('en')
  root = fs.mkdtempSync(join(tmpdir(), 'task-docs-columns-'))
  fs.mkdirSync(join(root, 'tasks'))
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const PIPELINE: ColumnDef[] = [
  { status: 'Ideas' },
  { status: 'To shop', color: '#3b82f6' },
  { status: 'Sauté and simmer' },
  { status: 'In the oven' },
  { status: 'Chilling' },
  { status: 'Tasting' },
  { status: 'Plating up' },
  { status: 'Cookbook', closed: true }
]

function add(id: string, status: string): string {
  const dir = join(root, 'tasks', `T${/\d+/.exec(id)![0]}`)
  fs.mkdirSync(dir, { recursive: true })
  const path = join(dir, `${id}.md`)
  fs.writeFileSync(path, `---\nid: ${id}\ntitle: Example ${id}\nstatus: ${status}\n---\n\nText.\n`)
  return path
}
function age(id: string, days: number): void {
  const dir = join(root, 'tasks', id)
  const at = (Date.now() - days * 24 * 60 * 60 * 1000) / 1000
  for (const name of fs.readdirSync(dir)) fs.utimesSync(join(dir, name), at, at)
  fs.utimesSync(dir, at, at)
}

function setup() {
  const row = { id: 'w1', kind: 'worktree', name: 'main', project: 'demo', projectId: 'p1', path: root, branch: 'main', hostId: 'local' }
  const host = mockHost({
    storage: {},
    results: {
      'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'main', terminals: [] },
      'workspace.list': { workspaces: [row], truncated: false },
      'project.list': { projects: [{ id: 'p1', name: 'demo', kind: 'git', hostId: 'local', path: root }], truncated: false }
    }
  })
  return mountWorker(main, { host })
}
type Full = Extract<Board, { unchanged: false }>
type Worker = Awaited<ReturnType<typeof setup>>
const load = async (worker: Worker, input = {}) => (await worker.request('board.load', { workspaceId: 'w1', ...input })) as Full
const set = (worker: Worker, from: string, list: unknown) =>
  worker.request('columns.set', { workspaceId: 'w1', from, columns: list as ColumnDef[] }) as Promise<{ version: string }>

test('without a columns file the board is the built-in one and nothing is written', async () => {
  add('C1-1', 'doing')
  const worker = await setup()
  const board = await load(worker)
  assert.deepEqual([board.columns, board.columnsVersion, board.problems], [DEFAULT_COLUMNS, '', []])
  changeField(root, 'C1-1', 'status', 'doing', 'done')
  await load(worker)
  assert.ok(!fs.existsSync(file()))
  assert.deepEqual(DEFAULT_COLUMNS.map(columnName), ['To do', 'In progress', 'Review', 'Blocked', 'Done'])
})

test('names with accents and spaces are written to the card as they are', () => {
  writeColumns(root, '', PIPELINE)
  const path = add('C1-1', 'Ideas')
  changeField(root, 'C1-1', 'status', 'Ideas', 'Sauté and simmer')
  assert.match(fs.readFileSync(path, 'utf8'), /^status: Sauté and simmer$/m)
  assert.deepEqual(loadTask(root, 'C1-1').errors, [])
  assert.throws(() => changeField(root, 'C1-1', 'status', 'Sauté and simmer', 'doing'), /no such status/)
  // The same accent typed as two characters is the same status, and the file is left as it is.
  add('C1-2', 'Sauté and simmer'.normalize('NFD'))
  assert.deepEqual(loadTask(root, 'C1-2').errors, [])
  writeColumns(root, readColumns(root).version, [...PIPELINE, { status: 'Soufflé rising' }])
  add('C1-3', 'Soufflé rising'.normalize('NFD'))
  assert.deepEqual(loadTask(root, 'C1-3').errors, [])
})

test('the file says how to use it, and reads back the same', () => {
  const text = formatColumns(PIPELINE)
  assert.match(JSON.parse(text).about, /write "status:"/)
  assert.deepEqual(parseColumns(text), { columns: PIPELINE })
})

test('refuses lists that would lose a column or break a property line', () => {
  const bad = (list: unknown) => assert.ok('error' in checkColumns(list), JSON.stringify(list))
  bad([])
  bad(null)
  bad([null])
  bad([{ status: '' }])
  bad([{ status: ' x' }])
  bad([{ status: 'a: b' }])
  bad([{ status: ':waiting' }])
  bad([{ status: 'a"b' }])
  bad([{ status: "'a'" }])
  bad([{ status: 'a\nstatus: done' }])
  bad([{ status: 'x'.repeat(41) }])
  bad([{ status: 'a' }, { status: 'A' }])
  bad([{ status: 'a', name: 'Same' }, { status: 'b', name: 'same' }])
  bad([{ status: 'todo' }, { status: 'x', name: 'To do' }])
  bad([{ status: 'a', color: 'red;}' }])
  bad([{ status: 'a', closed: 'yes' }])
  for (const status of ["Chef's pick", '🔥 Hot', 'A/B #1', '- traço', '[x]']) {
    writeColumns(root, readColumns(root).version, [{ status }])
    const path = add('C1-1', 'x')
    changeField(root, 'C1-1', 'status', 'x', status)
    assert.deepEqual(loadTask(root, 'C1-1').errors, [], status)
    assert.equal(loadTask(root, 'C1-1').fields.status, status)
    fs.rmSync(path)
  }
})

test('renaming changes the label only, so no card file is touched', async () => {
  const path = add('C1-1', 'Ideas')
  const worker = await setup()
  const { version } = await set(worker, '', PIPELINE)
  const before = fs.readFileSync(path, 'utf8')
  await set(worker, version, PIPELINE.map((column) => (column.status === 'Ideas' ? { ...column, name: 'Inspiration' } : column)))
  assert.equal(fs.readFileSync(path, 'utf8'), before)
  const board = await load(worker)
  assert.equal(board.tasks[0]!.error, '')
  const [first] = lay(board.tasks, 'status', { tag: '', agent: '', parent: '' }, board.columns)
  assert.deepEqual([first!.key, first!.label, first!.tasks.length], ['Ideas', 'Inspiration', 1])
})

test('removing a column keeps and shows its cards', async () => {
  const path = add('C1-1', 'In the oven')
  const worker = await setup()
  const { version } = await set(worker, '', PIPELINE)
  const before = fs.readFileSync(path, 'utf8')
  const rev = (await load(worker)).rev
  await set(worker, version, PIPELINE.filter(({ status }) => status !== 'In the oven'))
  const board = await load(worker, { rev })
  assert.equal(fs.readFileSync(path, 'utf8'), before)
  assert.match(board.tasks[0]!.error, /status must be one of Ideas, To shop/)
  const other = lay(board.tasks, 'status', { tag: '', agent: '', parent: '' }, board.columns).at(-1)!
  assert.deepEqual([other.key, other.drop, other.tasks.map(({ id }) => id)], [':other', false, ['C1-1']])
  // And it can be dragged out.
  await worker.request('field.set', { workspaceId: 'w1', id: 'C1-1', key: 'status', from: 'In the oven', to: 'Chilling' })
  assert.equal((await load(worker)).tasks[0]!.error, '')
})

test('an answered decision shows whatever the columns are', () => {
  const decision: Summary = { id: 'U1-1', fields: {}, error: '', open: 0, undelivered: null }
  const where = (defs: ColumnDef[]) =>
    lay([decision], 'status', { tag: '', agent: '', parent: '' }, defs).find(({ tasks }) => tasks.length)!.key
  assert.equal(where(DEFAULT_COLUMNS), 'done')
  assert.equal(where(PIPELINE), 'Cookbook')
  assert.equal(where([{ status: 'Ideas' }]), 'done')
  assert.equal(lay([], 'status', { tag: '', agent: '', parent: '' }, [{ status: 'Ideas' }]).length, 1)
})

test('a column marked closed decides which old tasks are left out, also after a change', async () => {
  const month = OLD_AFTER / (24 * 60 * 60 * 1000)
  add('T1', 'Cookbook')
  add('T2', 'done')
  add('T3', 'Plating up')
  for (const id of ['T1', 'T2', 'T3']) age(id, month + 1)
  const worker = await setup()
  assert.deepEqual((await load(worker)).old, ['T2'])
  const { version } = await set(worker, '', PIPELINE)
  let board = await load(worker)
  assert.deepEqual([board.old, board.tasks.map(({ id }) => id).sort()], [['T1'], ['T2', 'T3']])
  // Also marked closed: the next look leaves it out too.
  const closing = PIPELINE.map((column) => (column.status === 'Plating up' ? { ...column, closed: true } : column))
  const second = await set(worker, version, closing)
  board = await load(worker, { rev: board.rev })
  assert.deepEqual(board.old, ['T1', 'T3'])
  // Taken away: what was left out is back at once, not after twenty polls.
  await set(worker, second.version, PIPELINE.filter(({ status }) => status !== 'Cookbook'))
  board = await load(worker, { rev: board.rev })
  assert.deepEqual([board.old, board.tasks.map(({ id }) => id).sort()], [[], ['T1', 'T2', 'T3']])
})

test('a broken columns file is reported, never written over, and leaves nothing out', async () => {
  add('T1', 'done')
  age('T1', 400)
  fs.writeFileSync(file(), '{ not json')
  const worker = await setup()
  const board = await load(worker)
  assert.deepEqual([board.columns, board.columnsVersion, board.old, board.problems[0]!.path], [DEFAULT_COLUMNS, 'broken', [], 'tasks/columns.json'])
  await assert.rejects(set(worker, 'broken', PIPELINE), /Fix or delete/)
  assert.equal(fs.readFileSync(file(), 'utf8'), '{ not json')
})

test('a change made elsewhere is not overwritten', async () => {
  const worker = await setup()
  const { version } = await set(worker, '', PIPELINE)
  await assert.rejects(set(worker, '', DEFAULT_COLUMNS), (error: any) => error.code === 'conflict')
  await assert.rejects(set(worker, version, []), (error: any) => error.code === 'invalid_params')
  assert.deepEqual(readColumns(root).columns, PIPELINE)
  assert.deepEqual(fs.readdirSync(join(root, 'tasks')), ['columns.json'])
})

test('the columns file is not reached through a link, and a missing tasks folder is made', () => {
  const outside = join(root, 'outside.json')
  fs.writeFileSync(outside, formatColumns(PIPELINE))
  fs.symlinkSync(outside, file())
  assert.ok(readColumns(root).error)
  assert.throws(() => writeColumns(root, 'broken', DEFAULT_COLUMNS))
  fs.rmSync(join(root, 'tasks'), { recursive: true })
  fs.mkdirSync(join(root, 'elsewhere'))
  fs.symlinkSync(join(root, 'elsewhere'), join(root, 'tasks'))
  assert.throws(() => writeColumns(root, '', PIPELINE), /symbolic link/)
  assert.deepEqual(fs.readdirSync(join(root, 'elsewhere')), [])
  fs.rmSync(join(root, 'tasks'))
  writeColumns(root, '', PIPELINE)
  assert.deepEqual(readColumns(root).columns, PIPELINE)
})

test('a document names the statuses it may have', async () => {
  add('C1-1', 'doing')
  const worker = await setup()
  await set(worker, '', PIPELINE)
  const doc = (await worker.request('doc.get', { workspaceId: 'w1', id: 'C1-1' })) as Doc
  assert.match(doc.errors[0]!, /status must be one of Ideas, .*, Cookbook\./)
})
