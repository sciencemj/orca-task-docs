import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, hostError, mockHost, mountWorker, test } from 'orca/testing'
import { sendScript } from '../src/delivery'
import { setLang } from '../src/lang'
import type { Board, Doc } from '../src/protocol'
import { hashOf, listTasks } from '../src/store'
import * as main from '../src/worker'
import { OLD_AFTER, OLD_ROUNDS } from '../src/worker'

setLang('ko')
const RUN = 'run_000000000000'
let root = ''
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "task-docs-it's-"))
  fs.cpSync(join(import.meta.dirname, 'fixtures/tasks'), join(root, 'tasks'), { recursive: true })
  fs.mkdirSync(join(root, 'bin'))
})
afterEach(() => {
  setLang('ko')
  fs.rmSync(root, { recursive: true, force: true })
})

/** Stands in for the orca CLI inside the terminal: records its arguments, then answers. */
const fakeOrca = (answer: string, code: number) =>
  fs.writeFileSync(join(root, 'bin/orca'), `#!/bin/sh\nfor a in "$@"; do echo "$a"; done >> '${join(root, 'args').replace(/'/g, `'\\''`)}'\nwhile [ $# -gt 0 ]; do [ "$1" = --body-file ] && cat "$2" > "$(dirname "$0")/body"; shift; done\necho '${answer}'\nexit ${code}\n`, { mode: 0o755 })

function setup(options: { storage?: any; create?: () => unknown; results?: Record<string, unknown> } = {}) {
  const row = { id: 'w1', kind: 'worktree', name: 'main', project: 'demo', projectId: 'p1', path: root, branch: 'main', hostId: 'local' }
  const host = mockHost({
    storage: options.storage ?? {},
    results: {
      'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'main', terminals: [] },
      'workspace.list': { workspaces: [row, { ...row, id: 'w2', path: '/remote', hostId: 'ssh:x' }], truncated: false },
      'project.list': { projects: [{ id: 'p1', name: 'demo', kind: 'git', hostId: 'local', path: root }], truncated: false },
      'terminal.create': options.create ?? ((params: any) => {
        execFile('/bin/sh', ['-c', params.command], { env: { PATH: `${join(root, 'bin')}:/usr/bin:/bin` } })
        return { terminalId: 't1' }
      }),
      'terminal.close': { closed: true },
      ...options.results
    }
  })
  return mountWorker(main, { host })
}
type Worker = Awaited<ReturnType<typeof setup>>
const doc = (worker: Worker, id: string) => worker.request('doc.get', { workspaceId: 'w1', id }) as Promise<Doc>
async function settled(worker: Worker, id: string): Promise<Doc> {
  for (let i = 0; i < 100; i++) {
    const now = await doc(worker, id)
    if (now.entries.length && now.entries.every(({ delivery }) => delivery && delivery.state !== 'sending')) return now
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('delivery never settled')
}
const decide = async (worker: Worker, text: string) =>
  worker.request('answer.add', { workspaceId: 'w1', id: 'U1-1', kind: 'decision', choices: ['A'], text, hash: (await doc(worker, 'U1-1')).hash })

test('saves, delivers through a file, and closes the terminal', async () => {
  fakeOrca('{"ok":true,"result":{"message":{"id":"msg_1"}}}', 0)
  const worker = await setup()
  const evil = `# 제목\n\n'; touch ${root}/pwned; $(touch ${root}/pwned) \`id\`\n\n`
  await decide(worker, evil)
  const { entries } = await settled(worker, 'U1-1')
  assert.equal(entries[0]!.text, evil)
  assert.deepEqual([entries[0]!.delivery!.state, entries[0]!.delivery!.messageId], ['sent', 'msg_1'])
  assert.ok(!fs.existsSync(join(root, 'pwned')))
  assert.ok(!fs.readFileSync(join(root, 'args'), 'utf8').includes('touch'))
  assert.ok(fs.readFileSync(join(root, 'bin/body'), 'utf8').includes(evil))
  assert.ok(!JSON.stringify(worker.host.callsOf('terminal.create')).includes('touch'))
  assert.equal(worker.host.callsOf('terminal.close').length, 1)
  assert.deepEqual(worker.refusals, [])
  const board = (await worker.request('board.load', {})) as Extract<Board, { unchanged: false }>
  assert.equal(board.tasks.find(({ id }) => id === 'U1-1')!.open, 0)
  assert.deepEqual(board.places.map(({ id }) => id), ['w1'])
})

test('keeps the answer when delivery fails, and retry sends the same one', async () => {
  fakeOrca('{"ok":false,"error":{"message":"Run was not found."}}', 1)
  const worker = await setup()
  await decide(worker, '이유')
  const failed = await settled(worker, 'U1-1')
  assert.deepEqual([failed.entries[0]!.delivery!.state, failed.entries[0]!.delivery!.error], ['failed', 'Run was not found.'])
  assert.match(fs.readFileSync(join(root, 'tasks/T1/U1-1.user.md'), 'utf8'), /> 이유/)
  const before = (await worker.request('board.load', {})) as Extract<Board, { unchanged: false }>
  assert.equal(before.tasks.find(({ id }) => id === 'U1-1')!.undelivered, 'failed')

  fakeOrca('{"ok":true,"result":{}}', 0)
  await worker.request('answer.retry', { workspaceId: 'w1', id: 'U1-1', entryId: failed.entries[0]!.id })
  const { entries } = await settled(worker, 'U1-1')
  assert.deepEqual([entries.length, entries[0]!.delivery!.state], [1, 'sent'])
  assert.equal(((await worker.request('board.load', { rev: before.rev })) as Board).unchanged, false)
})

test('keeps the answer when no terminal opens or the document has no run', async () => {
  const worker = await setup({ create: () => { throw hostError('action_failed', '터미널 없음') } })
  await decide(worker, 'x')
  assert.equal((await settled(worker, 'U1-1')).entries[0]!.delivery!.state, 'failed')
  const file = join(root, 'tasks/T1/C1-1.md')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(RUN, "x; touch pwned"))
  await worker.request('answer.add', { workspaceId: 'w1', id: 'C1-1', kind: 'comment', text: 'x', hash: '' })
  assert.match((await settled(worker, 'C1-1')).entries[0]!.delivery!.error!, /run/)
  assert.equal(worker.host.callsOf('terminal.create').length, 1)
})

test('a send cut off by a restart shows as unknown, not as sent', async () => {
  fakeOrca('{"ok":true,"result":{}}', 0)
  const first = await setup()
  await decide(first, 'x')
  const { entries } = await settled(first, 'U1-1')
  const storage = { deliveries: { [`${root}\nU1-1\n${entries[0]!.id}`]: { state: 'sending', at: 1 } } }
  const second = await setup({ storage })
  assert.equal((await doc(second, 'U1-1')).entries[0]!.delivery!.state, 'unknown')
  assert.equal((await doc(await setup(), 'U1-1')).entries[0]!.delivery, null)
})

test('refuses a decision on a question that changed, and unsafe requests', async () => {
  const worker = await setup()
  const { hash } = await doc(worker, 'U1-1')
  const file = join(root, 'tasks/T1/U1-1.md')
  const refuse = (name: string, input: any, code: string) => assert.rejects(worker.request(name as any, { workspaceId: 'w1', ...input }), (error: any) => error.code === code)
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('tags: [저장]', 'tags: [다름]'))
  assert.equal((await doc(worker, 'U1-1')).hash, hash)
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('자동 저장.', '저장 안 함.'))
  await refuse('answer.add', { id: 'U1-1', kind: 'decision', choices: ['A'], text: '', hash }, 'conflict')
  await refuse('answer.add', { id: '../../x', kind: 'comment', text: 'x', hash }, 'invalid_params')
  await refuse('answer.add', { id: 'C1-1', kind: 'decision', text: 'x', hash: (await doc(worker, 'C1-1')).hash }, 'invalid_params')
  await refuse('field.set', { id: 'C1-1', key: 'run', from: RUN, to: 'run_x' }, 'invalid_params')
  await refuse('field.set', { id: 'U1-1', key: 'status', from: '', to: 'done' }, 'invalid_params')
  await refuse('asset.get', { id: 'C1-1', path: '../../../x.png', offset: 0 }, 'not_permitted')
  assert.equal((await worker.request('asset.get', { workspaceId: 'w1', id: 'D1-2', path: 'save-time.html', offset: 0 }) as any).mime, 'text/html')
  await assert.rejects(worker.request('doc.get', { workspaceId: 'w2', id: 'T1' }), (error: any) => error.code === 'not_permitted')
  assert.ok(!fs.existsSync(join(root, 'tasks/T1/U1-1.user.md')))
  assert.throws(() => sendScript('run_1234; x', 'C1-1', '/tmp'))
  assert.throws(() => sendScript(RUN, "C1-1'", '/tmp'))
})

test('a property edit is written, recorded, and seen as a change', async () => {
  const worker = await setup()
  const before = (await worker.request('board.load', {})) as Board
  assert.equal(((await worker.request('board.load', { workspaceId: 'w1', rev: before.rev })) as Board).unchanged, true)
  await worker.request('field.set', { workspaceId: 'w1', id: 'C1-1', key: 'status', from: 'doing', to: 'review' })
  const { fields, entries } = await doc(worker, 'C1-1')
  assert.equal(fields.status, 'review')
  assert.deepEqual(entries[0]!.meta, { property: 'status', from: 'doing', to: 'review' })
  assert.equal(((await worker.request('board.load', { workspaceId: 'w1', rev: before.rev })) as Board).unchanged, false)
  assert.equal(worker.host.callsOf('terminal.create').length, 0)
})

const asked = (doc: Doc) => doc.blocks.flatMap((block) => ('question' in block ? [block.question] : []))

test('answers to several questions: each its own, changed, and never moved to a new wording', async () => {
  fakeOrca('{"ok":true,"result":{}}', 0)
  const worker = await setup()
  const file = join(root, 'tasks/T1/C1-2.md')
  const answer = (index: number, choices: string[], text = '', from?: Doc) =>
    doc(worker, 'C1-2').then((now) => {
      const { name, hash } = asked(from ?? now)[index]!
      return worker.request('answer.add', { workspaceId: 'w1', id: 'C1-2', kind: 'decision', choices, text, hash, question: name })
    })
  const open = async () => ((await worker.request('board.load', {})) as Extract<Board, { unchanged: false }>).tasks.find(({ id }) => id === 'C1-2')!.open
  assert.equal(await open(), 3)
  await answer(0, ['A'])
  await settled(worker, 'C1-2')
  await answer(1, ['A', 'B'], '시각은 필요 없습니다.')
  let now = await settled(worker, 'C1-2')
  assert.deepEqual([await open(), now.open], [1, 1])
  const { meta, text } = now.entries[1]!
  assert.deepEqual([meta.question, meta.form, meta.choice, meta['choice A'], meta['choice B'], text], ['알림에 넣을 것', '여러 개 선택', 'A, B', '실패한 이유', '**다시 시도** 버튼', '시각은 필요 없습니다.'])
  const body = fs.readFileSync(join(root, 'bin/body'), 'utf8')
  for (const line of ['C1-2의 질문에 답했습니다', '질문: 알림에 넣을 것', '선택: A, B', '선택 B: **다시 시도** 버튼', '아직 답하지 않은 질문: 실패했을 때의 문구', '시각은 필요 없습니다.']) assert.ok(body.includes(line), line)

  // Changing an answer keeps the first one.
  await answer(0, ['B'])
  now = await settled(worker, 'C1-2')
  assert.equal(now.entries.length, 3)
  assert.equal(now.entries[2]!.meta['earlier answer'], now.entries[0]!.id)
  assert.equal(asked(now)[0]!.answer, now.entries[2]!.id)
  assert.match(fs.readFileSync(join(root, 'bin/body'), 'utf8'), /이전 답\(항목 [0-9a-f]{8}\)을 대신합니다/)
  await answer(2, [], '저장 실패')
  assert.equal(await open(), 0)

  // Other text may change; the question may not.
  const before = await doc(worker, 'C1-2')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('아직 없습니다.', '있습니다.'))
  assert.equal(await open(), 0)
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('B: 화면 오른쪽 아래에', 'B: 화면 왼쪽 아래에'))
  now = await doc(worker, 'C1-2')
  assert.deepEqual([now.open, asked(now)[0]!.answer, now.entries[2]!.meta['choice B']], [1, null, '화면 오른쪽 아래에 잠깐 표시'])
  await assert.rejects(answer(0, ['B'], '', before), (error: any) => error.code === 'conflict')
  for (const [index, choices] of [[0, ['A', 'B']], [0, ['Z']], [2, ['A']]] as [number, string[]][]) {
    await assert.rejects(answer(index, choices, 'x'), (error: any) => error.code === 'invalid_params')
  }
  assert.equal((await doc(worker, 'C1-2')).entries.length, 4)
})

const DAY = 24 * 60 * 60 * 1000
/** A finished task in its own folder, last touched `days` ago. */
function finished(name: string, days: number, files: Record<string, string> = {}): string {
  const dir = join(root, 'tasks', `T${name}`)
  fs.mkdirSync(dir)
  const task = (id: string) => `---\nid: ${id}\ntitle: 제목\nstatus: done\nrun: ${RUN}\n---\n`
  const all: Record<string, string> = { [`T${name}.md`]: task(`T${name}`), [`C${name}-1.md`]: task(`C${name}-1`), ...files }
  for (const [file, text] of Object.entries(all)) fs.writeFileSync(join(dir, file), text)
  age(dir, days)
  return dir
}
function age(dir: string, days: number): void {
  const at = (Date.now() - days * DAY) / 1000
  for (const file of fs.readdirSync(dir)) fs.utimesSync(join(dir, file), at, at)
  fs.utimesSync(dir, at, at)
}
type Full = Extract<Board, { unchanged: false }>
const load = async (worker: Worker, input = {}) => (await worker.request('board.load', { workspaceId: 'w1', ...input })) as Full

test('old finished tasks are left out, and nothing unfinished ever is', async () => {
  const month = OLD_AFTER / DAY
  const u = (status: string) => `---\nid: U20-1\ntitle: 질문\n---\n\n## 질문\n${status}`
  finished('10', month + 1)
  finished('11', month - 1)
  finished('12', 400, { 'C12-1.md': '---\nid: C12-1\ntitle: x\nstatus: review\n---\n' })
  finished('13', 400, { 'C13-1.md': '---\nid: C13-1\ntitle: x\nstatus: done\n---\n\n## 가 [직접 답]\n' })
  finished('20', 400, { 'U20-1.md': u('') })
  finished('21', 400, { 'C21-1.md': '형식 없음' })
  finished('22', 400, { 'T22.md': '' })
  fs.rmSync(join(finished('23', 400), 'T23.md'))
  age(join(root, 'tasks/T23'), 400)
  // One new file makes the whole folder new, an answer too.
  fs.utimesSync(join(finished('14', 400, { 'C14-1.user.md': '' }), 'C14-1.user.md'), new Date(), new Date())
  finished('15', 400)
  const storage = { deliveries: { [`${root}\nC15-1\nffffffff`]: { state: 'failed', at: 1 } } }

  const worker = await setup({ storage })
  const board = await load(worker)
  assert.deepEqual(board.old, ['T10'])
  assert.ok(!board.tasks.some(({ id }) => id === 'T10' || id === 'C10-1'))
  for (const id of ['T11', 'T12', 'T13', 'T20', 'T21', 'T22', 'C23-1', 'T14', 'T15']) assert.ok(board.tasks.some((task) => task.id === id), id)
  const all = await load(worker, { all: true })
  assert.deepEqual([all.old, all.tasks.some(({ id }) => id === 'C10-1')], [[], true])
  // Its documents still open by id.
  assert.equal((await doc(worker, 'C10-1')).fields.title, '제목')
})

test('a changed old task comes back by itself, and a restart need not read the others', async () => {
  const dir = finished('10', 400)
  finished('30', 400)
  const worker = await setup()
  let { rev, old } = await load(worker)
  assert.deepEqual(old, ['T10', 'T30'])
  assert.equal((await load(worker, { rev })).unchanged as boolean, true)
  fs.appendFileSync(join(dir, 'C10-1.md'), '\n다시 시작\n')
  let polls = 0
  for (; old.includes('T10') && polls <= OLD_ROUNDS; polls++) {
    const next = (await worker.request('board.load', { workspaceId: 'w1', rev })) as Board
    if (!next.unchanged) ({ rev, old } = next)
  }
  assert.ok(polls <= OLD_ROUNDS, `${polls} polls`)
  assert.deepEqual(old, ['T30'])

  const key = `finished:${hashOf(root)}`
  const kept = worker.host.data().storage[key] as Record<string, string>
  assert.deepEqual(Object.keys(kept), ['T30'])

  // The kept verdict is used without reading: here it is planted for a task that is not finished.
  finished('40', 400, { 'C40-1.md': '---\nid: C40-1\ntitle: x\nstatus: todo\n---\n' })
  const sign = hashOf(JSON.stringify(listTasks(root).folders.find(({ name }) => name === 'T40')!.files))
  assert.deepEqual((await load(await setup({ storage: { [key]: { ...kept, T40: sign } } }))).old, ['T30', 'T40'])
  assert.deepEqual((await load(await setup({ storage: { [key]: { ...kept, T40: 'other' } } }))).old, ['T30'])
})

/** A worker whose storage stops answering once `dead` says so, and what had reached the disk by then. */
async function dying(dead: () => boolean) {
  const disk: Record<string, any> = {}
  const results = {
    'storage.get': ({ key }: any) => ({ value: disk[key] ?? null }),
    'storage.set': ({ key, value }: any) => {
      if (dead()) return new Promise(() => {})
      disk[key] = structuredClone(value)
      return { ok: true }
    }
  }
  return { worker: await setup({ results }), disk }
}

test('killed right after the answer is saved: unknown, never left out, and sent again only by hand', async () => {
  const file = join(finished('50', 400, { 'C50-1.md': `---\nid: C50-1\ntitle: x\nstatus: done\nrun: ${RUN}\n---\n` }), 'C50-1.user.md')
  const { worker, disk } = await dying(() => fs.existsSync(file))
  void worker.request('answer.add', { workspaceId: 'w1', id: 'C50-1', kind: 'comment', text: '꼭 읽어 주세요', hash: '' }).catch(() => {})
  for (let i = 0; i < 100 && !fs.existsSync(file); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.match(fs.readFileSync(file, 'utf8'), /꼭 읽어 주세요/)
  age(join(root, 'tasks/T50'), 400)

  fakeOrca('{"ok":true,"result":{}}', 0)
  const next = await setup({ storage: disk })
  const { entries } = await doc(next, 'C50-1')
  assert.equal(entries[0]!.delivery?.state, 'unknown')
  const board = await load(next)
  assert.equal(board.tasks.find(({ id }) => id === 'C50-1')?.undelivered, 'unknown')
  assert.equal(next.host.callsOf('terminal.create').length, 0)

  await next.request('answer.retry', { workspaceId: 'w1', id: 'C50-1', entryId: entries[0]!.id })
  assert.equal((await settled(next, 'C50-1')).entries[0]!.delivery!.state, 'sent')
  assert.ok((await load(next)).old.includes('T50'))
})

test('killed just before the answer is saved: nothing is left waiting', async () => {
  const storage = { deliveries: { [`${root}\nU1-1\nffffffff`]: { state: 'sending', at: 1 } } }
  assert.equal((await load(await setup({ storage }))).tasks.find(({ id }) => id === 'U1-1')!.undelivered, null)
})

test('an answer whose delivery cannot be recorded is refused, not saved without a trace', async () => {
  const worker = await setup({ results: { 'storage.set': () => { throw hostError('action_failed', '저장소 오류') } } })
  await assert.rejects(decide(worker, 'x'))
  assert.ok(!fs.existsSync(join(root, 'tasks/T1/U1-1.user.md')))
  assert.equal((await load(worker)).tasks.find(({ id }) => id === 'U1-1')!.undelivered, null)
})

test('a board too large for one answer arrives in pages', async () => {
  for (let n = 100; n < 1400; n++) {
    fs.mkdirSync(join(root, `tasks/T${n}`))
    for (const id of [`T${n}`, `C${n}-1`]) fs.writeFileSync(join(root, `tasks/T${n}/${id}.md`), `---\nid: ${id}\ntitle: ${'가'.repeat(80)}\nstatus: todo\n---\n`)
  }
  const worker = await setup()
  const board = await load(worker)
  const tasks = [...board.tasks]
  while (tasks.length < board.total) {
    const page = (await worker.request('board.more', { rev: board.rev, from: tasks.length })) as { tasks: Full['tasks'] }
    assert.ok(page.tasks.length > 0 && JSON.stringify(page).length < 1024 * 1024)
    tasks.push(...page.tasks)
  }
  assert.ok(board.tasks.length < board.total && JSON.stringify(board).length < 1024 * 1024)
  assert.equal(new Set(tasks.map(({ id }) => id)).size, board.total)
  await assert.rejects(worker.request('board.more', { rev: 'x', from: 0 }), (error: any) => error.code === 'conflict')
})

test('in an English Orca everything the plugin writes is English, and answers in either language count', async () => {
  fakeOrca('{"ok":true,"result":{}}', 0)
  fs.cpSync(join(import.meta.dirname, '../examples/tasks'), join(root, 'tasks'), { recursive: true })
  const worker = await setup()
  const board = await load(worker, { lang: 'en-US' })
  const examples = fs.readdirSync(join(import.meta.dirname, '../examples/tasks'), { recursive: true }) as string[]
  const ids = examples.flatMap((path) => /([A-Z][\d-]+)\.md$/.exec(path)?.[1] ?? [])
  assert.ok(ids.length >= 10)
  for (const id of ids) assert.equal(board.tasks.find((task) => task.id === id)?.error, '', id)
  assert.match(board.tasks.find(({ id }) => id === 'C2-1')!.error, /^Not a one-line/)

  const id = 'C12-2'
  const file = join(root, `tasks/T12/${id}.user.md`)
  const answer = async (index: number, choices: string[], text: string, lang: string) => {
    const { name, hash } = asked(await doc(worker, id))[index]!
    await worker.request('answer.add', { workspaceId: 'w1', id, kind: 'decision', choices, text, hash, question: name, lang })
    return settled(worker, id)
  }
  assert.deepEqual(asked(await doc(worker, id)).map(({ form }) => form), ['one', 'many', 'text'])
  await answer(0, ['A'], 'Fine.', 'en')
  const saved = fs.readFileSync(file, 'utf8')
  assert.match(saved, /· decision ·[^]*- form: choose one\n- choice: A\n- choice A: /)
  assert.ok(!/[가-힣]/.test(saved + fs.readFileSync(join(root, 'bin/body'), 'utf8')))
  assert.match(fs.readFileSync(join(root, 'bin/body'), 'utf8'), /The user answered a question in C12-2 in Task Docs\./)
  await answer(1, ['A', 'B'], '', 'ko')
  assert.match(fs.readFileSync(file, 'utf8'), /· 결정 ·[^]*- 형식: 여러 개 선택\n- 선택: A, B\n- 선택 A: /)
  const now = await doc(worker, id)
  assert.deepEqual([now.open, now.entries.map(({ kind, meta }) => [kind, meta.choice])], [1, [['decision', 'A'], ['decision', 'A, B']]])
  const wrong = worker.request('answer.add', { workspaceId: 'w1', id, kind: 'comment', text: '', hash: '', lang: 'en' })
  await assert.rejects(wrong, /Please write something/)
})

test('several answers at once: saved together, one message, and all or none', async () => {
  fakeOrca('{"ok":true,"result":{}}', 0)
  const worker = await setup()
  const file = join(root, 'tasks/T1/C1-2.user.md')
  const [where, what, words] = asked(await doc(worker, 'C1-2')).map(({ name, hash }) => ({ question: name, hash, text: '' }))
  const all = (answers: object[]) => worker.request('answer.all' as any, { workspaceId: 'w1', id: 'C1-2', answers })
  const refuse = (answers: object[], code: string) => assert.rejects(all(answers), (error: any) => error.code === code)
  const good = { ...where, choices: ['A'], text: '한 줄로' }
  await refuse([], 'invalid_params')
  await refuse([good, good], 'invalid_params')
  await refuse([good, { ...what, choices: [] }], 'invalid_params')
  await refuse([good, { hash: 'x', choices: ['A'], text: '' }], 'invalid_params')
  await refuse([good, { ...what, choices: ['A'], hash: 'old' }], 'conflict')
  assert.ok(!fs.existsSync(file))
  assert.equal((await load(worker)).tasks.find(({ id }) => id === 'C1-2')!.undelivered, null)

  await all([good, { ...what, choices: ['A', 'B'] }])
  const now = await settled(worker, 'C1-2')
  assert.deepEqual(now.entries.map(({ meta, text, delivery }) => [meta.choice, text, delivery!.state]), [['A', '한 줄로', 'sent'], ['A, B', '', 'sent']])
  assert.equal(now.open, 1)
  assert.equal(worker.host.callsOf('terminal.create').length, 1)
  const body = fs.readFileSync(join(root, 'bin/body'), 'utf8')
  for (const line of ['C1-2의 질문 2개에 답했습니다', ...now.entries.map(({ id }) => `항목: ${id}`), '질문: 알림 위치', '한 줄로', '질문: 알림에 넣을 것', '선택: A, B', '아직 답하지 않은 질문: 실패했을 때의 문구']) assert.ok(body.includes(line), line)

  // One that changes an earlier answer says so, next to that answer only.
  await all([{ ...where, choices: ['B'] }, { ...words, choices: [], text: '저장 실패' }])
  await settled(worker, 'C1-2')
  const second = fs.readFileSync(join(root, 'bin/body'), 'utf8')
  assert.equal(second.split(`이전 답(항목 ${now.entries[0]!.id})`).length, 2)
  assert.ok(second.includes('이 문서의 질문에 모두 답했습니다.'))
})

test('killed right after several answers are saved: every one is unknown', async () => {
  const file = join(root, 'tasks/T1/C1-2.user.md')
  const { worker, disk } = await dying(() => fs.existsSync(file))
  const answers = asked(await doc(worker, 'C1-2')).slice(0, 2).map(({ name, hash }) => ({ question: name, hash, choices: ['A'], text: '' }))
  void worker.request('answer.all' as any, { workspaceId: 'w1', id: 'C1-2', answers }).catch(() => {})
  for (let i = 0; i < 100 && !fs.existsSync(file); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual((await doc(await setup({ storage: disk }), 'C1-2')).entries.map(({ delivery }) => delivery?.state), ['unknown', 'unknown'])
})
