import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, test } from 'orca/testing'
import { MAX_HTML, MAX_IMAGE, readAsset } from '../src/assets'
import { setLang } from '../src/lang'
import { addEntry, changeField, listTasks, loadTask } from '../src/store'

setLang('ko')
let root = ''
let file = ''
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'task-docs-test-'))
  fs.cpSync(join(import.meta.dirname, 'fixtures/tasks'), join(root, 'tasks'), { recursive: true })
  file = join(root, 'tasks/T1/C1-1.md')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const text = () => fs.readFileSync(file, 'utf8')
const code = (expected: string) => (error: any) => error.code === expected
const leftovers = () => fs.readdirSync(join(root, 'tasks/T1')).filter((name) => name.startsWith('.'))
const replaceFile = (content: string) => {
  fs.writeFileSync(`${file}.agent`, content)
  fs.renameSync(`${file}.agent`, file)
}

test('lists the fixtures and reports a malformed one without hiding it', () => {
  const { folders, problems } = listTasks(root)
  const files = folders.flatMap((folder) => folder.files)
  assert.deepEqual(files.map(({ id }) => id).sort(), ['B2-1', 'C1-1', 'C1-2', 'C2-1', 'D1-1', 'D1-2', 'P1-1', 'T1', 'T2', 'U1-1', 'U1-2'])
  assert.deepEqual(problems, [])
  assert.ok(loadTask(root, 'C2-1').errors.length > 0)
  assert.equal(listTasks(join(root, 'nowhere')).exists, false)
})

test('changes a field and leaves no temporary files', () => {
  const before = text()
  changeField(root, 'C1-1', 'status', 'doing', 'review')
  assert.equal(text(), before.replace('status: doing', 'status: review'))
  assert.deepEqual(leftovers(), [])
})

test('refuses when the agent already changed the same field', () => {
  fs.writeFileSync(file, text().replace('status: doing', 'status: blocked'))
  assert.throws(() => changeField(root, 'C1-1', 'status', 'doing', 'done'), code('conflict'))
  assert.match(text(), /status: blocked/)
})

for (const step of ['read', 'moved', 'linked'] as const) {
  for (const how of ['in place', 'by rename'] as const) {
    test(`keeps an agent write ${how} at "${step}"`, () => {
      const before = text()
      const theirs = `${before}\n에이전트가 쓴 줄\n`
      // An agent that already has the file open writes to that inode wherever it has moved.
      const fd = fs.openSync(file, 'r+')
      let once = true
      changeField(root, 'C1-1', 'status', 'doing', 'review', (at) => {
        if (at === step && once) {
          once = false
          if (how === 'in place') fs.writeSync(fd, theirs, 0)
          else replaceFile(step === 'linked' ? theirs.replace('status: doing', 'status: review') : theirs)
        }
      })
      fs.closeSync(fd)
      assert.equal(text(), theirs.replace('status: doing', 'status: review'))
      assert.deepEqual(leftovers(), [])
    })
  }
}

test('gives up without damage when the same field changes mid-write', () => {
  const theirs = text().replace('status: doing', 'status: blocked')
  assert.throws(() => changeField(root, 'C1-1', 'status', 'doing', 'done', (at) => at === 'moved' && replaceFile(theirs)), code('conflict'))
  assert.equal(text(), theirs)
  assert.deepEqual(leftovers(), [])
})

test('puts a file back after a crash in the middle of a change', () => {
  const before = text()
  fs.renameSync(file, join(root, 'tasks/T1/.C1-1.md.task-docs-old'))
  assert.ok(listTasks(root).folders.flatMap(({ files }) => files).some(({ id }) => id === 'C1-1'))
  assert.equal(text(), before)
  assert.deepEqual(leftovers(), [])
})

test('answers go to the user file and never touch the agent file', () => {
  const before = text()
  addEntry(root, 'C1-1', { kind: 'comment', meta: {}, text: '첫째' })
  addEntry(root, 'C1-1', { kind: 'comment', meta: {}, text: '둘째\n## 줄' })
  assert.deepEqual(loadTask(root, 'C1-1').entries.map((entry) => entry.text), ['첫째', '둘째\n## 줄'])
  assert.equal(text(), before)
})

test('never leaves tasks/: bad ids and symlinks at every level', () => {
  const outside = join(root, 'outside')
  fs.mkdirSync(join(outside, 'T1'), { recursive: true })
  fs.writeFileSync(join(outside, 'secret.md'), '---\nid: C1-9\ntitle: 비밀\nstatus: todo\n---\n')
  for (const id of ['../../outside/secret', '/etc/passwd', 'C1-1/../../x', '', 'C1-1.md']) {
    assert.throws(() => loadTask(root, id), code('invalid_params'))
    assert.throws(() => addEntry(root, id, { kind: 'comment', meta: {}, text: 'x' }), code('invalid_params'))
  }
  fs.symlinkSync(join(outside, 'secret.md'), join(root, 'tasks/T1/C1-9.md'))
  assert.throws(() => loadTask(root, 'C1-9'), code('not_permitted'))
  assert.throws(() => changeField(root, 'C1-9', 'status', 'todo', 'done'), code('not_permitted'))
  fs.symlinkSync(join(outside, 'secret.md'), join(root, 'tasks/T1/C1-1.user.md'))
  assert.throws(() => addEntry(root, 'C1-1', { kind: 'comment', meta: {}, text: 'x' }), code('not_permitted'))
  fs.symlinkSync(join(outside, 'T1'), join(root, 'tasks/T7'))
  assert.throws(() => addEntry(root, 'T7', { kind: 'comment', meta: {}, text: 'x' }), code('not_permitted'))
  const { folders, problems: top } = listTasks(root)
  const files = folders.flatMap((folder) => folder.files)
  const problems = [...top, ...folders.flatMap((folder) => folder.problems)]
  assert.ok(!files.some(({ id }) => id === 'C1-9' || id === 'T7'))
  assert.deepEqual(problems.map(({ path }) => path).sort(), ['tasks/T1/C1-1.user.md', 'tasks/T1/C1-9.md', 'tasks/T7'])
  fs.renameSync(join(root, 'tasks'), join(root, 'real'))
  fs.symlinkSync(join(root, 'real'), join(root, 'tasks'))
  assert.throws(() => loadTask(root, 'T1'), code('not_permitted'))
  assert.equal(listTasks(root).exists, false)
  assert.equal(fs.readdirSync(join(outside, 'T1')).length, 0)
  assert.match(fs.readFileSync(join(outside, 'secret.md'), 'utf8'), /status: todo/)
})

test('images and pages come only from files inside the project', () => {
  const at = (name: string) => join(root, name)
  const outside = fs.mkdtempSync(join(tmpdir(), 'task-docs-out-'))
  try {
    fs.writeFileSync(join(outside, 'secret.png'), 'secret')
    fs.mkdirSync(at('docs'))
    fs.writeFileSync(at('docs/그림 1.png'), 'image')
    fs.writeFileSync(at('.env'), 'KEY=1')
    fs.symlinkSync(join(outside, 'secret.png'), at('docs/link.png'))
    fs.symlinkSync(outside, at('docs/dir'))
    fs.symlinkSync(at('docs/그림 1.png'), at('docs/inside.png'))
    fs.symlinkSync(at('.env'), at('docs/env.png'))
    fs.mkdirSync(at('docs/folder.png'))
    fs.writeFileSync(at('docs/big.png'), '')
    fs.truncateSync(at('docs/big.png'), MAX_IMAGE + 1)
    fs.writeFileSync(at('docs/big.html'), Buffer.alloc(MAX_HTML + 1))
    const read = (path: string) => Buffer.from(readAsset(root, 'C1-1', path).data, 'base64').toString()
    assert.equal(read('../../docs/%EA%B7%B8%EB%A6%BC%201.png'), 'image')
    assert.equal(read('../../docs/그림 1.png'), 'image')
    assert.equal(read('../../docs/inside.png'), 'image')
    assert.equal(readAsset(root, 'D1-2', 'assets/save-flow.svg').mime, 'image/svg+xml')
    const way = `../../../${outside.split('/').at(-1)}/secret.png`
    for (const path of [way, way.replace(/\.\./g, '%2e%2e'), join(outside, 'secret.png'), `file://${outside}/secret.png`, '../../docs/link.png', '../../docs/dir/secret.png', '../../docs/env.png', '../../docs/folder.png', '../../.env', 'C1-1.md', '..\\x.png', 'a\0.png', '%00.png', '', 'https://a.invalid/a.png']) {
      assert.throws(() => readAsset(root, 'C1-1', path), code('not_permitted'))
    }
    // Outside, a missing file and an existing one look the same.
    assert.throws(() => readAsset(root, 'C1-1', '../../../none.png'), code('not_permitted'))
    assert.throws(() => readAsset(root, 'C1-1', '../../docs/none.png'), code('invalid_params'))
    assert.throws(() => readAsset(root, '../x', 'a.png'), code('invalid_params'))
    for (const path of ['../../docs/big.png', '../../docs/big.html']) assert.throws(() => readAsset(root, 'C1-1', path), code('too_large'))
  } finally {
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a large image arrives in pieces that fit one answer', () => {
  const image = Buffer.from(Array.from({ length: 1_500_000 }, (_, index) => index % 251))
  fs.writeFileSync(join(root, 'a.webp'), image)
  const parts: Buffer[] = []
  for (let offset = 0; offset < image.length; ) {
    const piece = readAsset(root, 'C1-1', '../../a.webp', offset)
    assert.ok(JSON.stringify(piece).length < 1024 * 1024)
    parts.push(Buffer.from(piece.data, 'base64'))
    offset += parts.at(-1)!.length
  }
  assert.ok(Buffer.concat(parts).equals(image))
  assert.throws(() => readAsset(root, 'C1-1', '../../a.webp', -1), code('invalid_params'))
})
