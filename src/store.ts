// All file access. Callers name a task by id; paths are built here and never leave tasks/.
import { createHash, randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_COLUMNS, checkColumns, formatColumns, parseColumns, type ColumnDef } from './columns'
import { t } from './lang'
import type { Doc } from './protocol'
import {
  ID,
  formatEntry,
  invalidValue,
  localTime,
  normalize,
  parseBlocks,
  parentOf,
  parseEntries,
  parseTask,
  setField,
  type EditableKey,
  type Entry,
  type Task
} from './tasks'

const MAX_BYTES = 256 * 1024

export class StoreError extends Error {
  constructor(
    readonly code: 'conflict' | 'invalid_params' | 'too_large' | 'not_permitted',
    message: string
  ) {
    super(message)
  }
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
export const hashOf = (text: string | Buffer) =>
  createHash('sha256').update(text).digest('hex').slice(0, 16)

function realDirectory(path: string): boolean {
  try {
    return fs.lstatSync(path).isDirectory()
  } catch (error) {
    if (missing(error)) {
      return false
    }
    throw error
  }
}

/** tasks/ and tasks/T<n>/ must be real folders: a symlink there could lead anywhere. */
export function folderOf(root: string, id: string): string {
  const parent = parentOf(id)
  if (!parent) {
    throw new StoreError('invalid_params', t('The task ID is malformed.', '작업 ID 형식이 틀립니다.'))
  }
  const tasks = join(root, 'tasks')
  const folder = join(tasks, parent)
  if (!realDirectory(tasks) || !realDirectory(folder)) {
    throw new StoreError('not_permitted', t(`tasks/${parent} is missing or a symbolic link.`, `tasks/${parent} 폴더가 없거나 심볼릭 링크입니다.`))
  }
  return folder
}

function openRegular(path: string, flags: number): number {
  let fd: number
  try {
    // O_NONBLOCK: opening a FIFO must not hang the worker.
    fd = fs.openSync(path, flags | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o644)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
      throw new StoreError('not_permitted', t('Symbolic links are not opened.', '심볼릭 링크는 열지 않습니다.'))
    }
    throw error
  }
  if (!fs.fstatSync(fd).isFile()) {
    fs.closeSync(fd)
    throw new StoreError('not_permitted', t('This is not a regular file.', '일반 파일이 아닙니다.'))
  }
  return fd
}

function read(path: string): Buffer {
  const fd = openRegular(path, fs.constants.O_RDONLY)
  try {
    if (fs.fstatSync(fd).size > MAX_BYTES) {
      throw new StoreError('too_large', t('The file is larger than 256 KiB.', '파일이 256 KiB보다 큽니다.'))
    }
    return fs.readFileSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

function readOr(path: string, fallback: string): string {
  try {
    return read(path).toString('utf8')
  } catch (error) {
    if (missing(error)) {
      return fallback
    }
    throw error
  }
}

export type Columns = {
  columns: ColumnDef[]
  /** Of the file's text; '' when there is no file. */
  version: string
  /** Why the file is not used. The built-in columns stand in and nothing is written over it. */
  error: string
}

export function readColumns(root: string): Columns {
  const tasks = join(root, 'tasks')
  const broken = (error: string) => ({ columns: DEFAULT_COLUMNS, version: 'broken', error })
  let text: string
  try {
    if (!realDirectory(tasks)) {
      return { columns: DEFAULT_COLUMNS, version: '', error: '' }
    }
    text = read(join(tasks, COLUMNS_FILE)).toString('utf8')
  } catch (error) {
    return missing(error) ? { columns: DEFAULT_COLUMNS, version: '', error: '' } : broken((error as Error).message)
  }
  const parsed = parseColumns(text)
  return 'error' in parsed ? broken(parsed.error) : { columns: parsed.columns, version: hashOf(text), error: '' }
}

export const COLUMNS_FILE = 'columns.json'

/** Replaces the file as a whole, unless it is no longer the one the board showed (`from`). */
export function writeColumns(root: string, from: string, columns: unknown): Columns {
  const checked = checkColumns(columns)
  if ('error' in checked) {
    throw new StoreError('invalid_params', checked.error)
  }
  const current = readColumns(root)
  if (current.error) {
    throw new StoreError('invalid_params', t(`Fix or delete tasks/${COLUMNS_FILE} first. ${current.error}`, `tasks/${COLUMNS_FILE}을 먼저 고치거나 지워 주세요. ${current.error}`))
  }
  if (current.version !== from) {
    throw new StoreError('conflict', t('The columns were changed elsewhere in the meantime.', '그사이 다른 곳에서 열을 바꿨습니다.'))
  }
  const tasks = join(root, 'tasks')
  if (!realDirectory(tasks)) {
    if (fs.lstatSync(tasks, { throwIfNoEntry: false })) {
      throw new StoreError('not_permitted', t('tasks is not a folder, or it is a symbolic link.', 'tasks가 폴더가 아니거나 심볼릭 링크입니다.'))
    }
    fs.mkdirSync(tasks)
  }
  const text = formatColumns(checked.columns)
  const temp = join(tasks, `.${COLUMNS_FILE}.task-docs-new`)
  fs.rmSync(temp, { force: true })
  fs.writeFileSync(temp, text, { flag: 'wx' })
  fs.renameSync(temp, join(tasks, COLUMNS_FILE))
  return { columns: checked.columns, version: hashOf(text), error: '' }
}

export const statusesOf = ({ columns }: Columns) => columns.map(({ status }) => status)

export type Loaded = Task &
  Pick<Doc, 'id' | 'hash' | 'blocks' | 'open'> & { text: string; entries: Entry[] }

/** The questions with their answers. An answer to an earlier wording does not count as one. */
function ask(id: string, body: string, entries: Entry[]): Pick<Doc, 'blocks' | 'open'> {
  const blocks = parseBlocks(body).map((block) => {
    if (!('question' in block)) {
      return block
    }
    const hash = hashOf(block.question.source)
    const answer = entries.findLast(
      ({ meta }) => meta.question === block.question.name && meta['question hash'] === hash
    )
    return { question: { ...block.question, hash, answer: answer?.id ?? null } }
  })
  const questions = blocks.flatMap((block) => ('question' in block ? [block.question] : []))
  if (questions.length) {
    return { blocks, open: questions.filter(({ answer }) => !answer).length }
  }
  const decided = entries.some(({ kind, meta }) => kind === 'decision' && !meta.question)
  return { blocks: [], open: id.startsWith('U') && !decided ? 1 : 0 }
}

export function loadTask(root: string, id: string, columns = readColumns(root)): Loaded {
  const folder = folderOf(root, id)
  let text: string
  try {
    text = read(join(folder, `${id}.md`)).toString('utf8')
  } catch (error) {
    throw missing(error) ? new StoreError('invalid_params', t(`There is no ${id}.md.`, `${id}.md 파일이 없습니다.`)) : error
  }
  const entries = parseEntries(readOr(join(folder, `${id}.user.md`), ''))
  const task = parseTask(text, id, statusesOf(columns))
  // Only what a person answers to: a tag or agent edit must not void a decision being written.
  const hash = hashOf(`${task.fields.title ?? ''}\n${task.body}`)
  return { id, text, hash, entries, ...ask(id, task.body, entries), ...task }
}

export type Folder = {
  name: string
  files: { id: string; version: string }[]
  problems: { path: string; reason: string }[]
  /** The latest change to anything in the folder, in ms. */
  newest: number
}
export type Listing = {
  exists: boolean
  folders: Folder[]
  /** Folders left out by `skip`. */
  skipped: string[]
  problems: Folder['problems']
}

/** Names and stamps only, so polling an unchanged board reads no file. */
export function listTasks(root: string, skip: (name: string) => boolean = () => false): Listing {
  const tasks = join(root, 'tasks')
  const listing: Listing = { exists: true, folders: [], skipped: [], problems: [] }
  const { problems } = listing
  if (!realDirectory(tasks)) {
    if (fs.existsSync(tasks)) {
      problems.push({ path: 'tasks', reason: t('Not opened: it is not a folder, or it is a symbolic link.', '폴더가 아니거나 심볼릭 링크라서 열지 않았습니다.') })
    }
    return { ...listing, exists: false }
  }
  for (const folder of fs.readdirSync(tasks, { withFileTypes: true })) {
    if (!/^T\d{1,6}$/.test(folder.name)) {
      if (folder.isFile() && ID.test(folder.name.replace(/\.md$/, ''))) {
        const parent = parentOf(folder.name.replace(/\.md$/, ''))
        problems.push({ path: `tasks/${folder.name}`, reason: t(`Put it in tasks/${parent}/.`, `tasks/${parent}/ 안에 두세요.`) })
      }
    } else if (!folder.isDirectory()) {
      problems.push({
        path: `tasks/${folder.name}`,
        reason: t('Not opened: it is not a folder, or it is a symbolic link.', '폴더가 아니거나 심볼릭 링크라서 열지 않았습니다.')
      })
    } else if (skip(folder.name)) {
      listing.skipped.push(folder.name)
    } else {
      listing.folders.push(listFolder(tasks, folder.name))
    }
  }
  return listing
}

function listFolder(tasks: string, name: string): Folder {
  const dir = join(tasks, name)
  const files: Folder['files'] = []
  let entries = fs.readdirSync(dir, { withFileTypes: true })
  const problems: Folder['problems'] = []
  if (entries.some((entry) => entry.name.endsWith(OLD))) {
    for (const left of recover(dir)) {
      problems.push({
        path: `tasks/${name}/${left}`,
        reason: t('A copy left over from two edits at once. Check what is in it, then delete it.', '동시에 고치다 남은 사본입니다. 내용을 확인한 뒤 지워 주세요.')
      })
    }
    entries = fs.readdirSync(dir, { withFileTypes: true })
  }
  // The folder's own time covers files that were added, renamed or removed.
  let newest = fs.lstatSync(dir).mtimeMs
  const stamps = new Map<string, string>()
  for (const entry of entries) {
    const stat = fs.lstatSync(join(dir, entry.name), { throwIfNoEntry: false })
    if (stat) {
      newest = Math.max(newest, stat.mtimeMs)
      stamps.set(entry.name, `${stat.ino}.${stat.size}.${stat.mtimeMs}.${stat.ctimeMs}`)
    }
  }
  for (const file of entries) {
    const id = file.name.replace(/(\.user)?\.md$/, '')
    if (!file.name.endsWith('.md') || file.name.startsWith('.')) {
      continue
    }
    const path = `tasks/${name}/${file.name}`
    if (parentOf(id) !== name) {
      problems.push({ path, reason: t('The file name is not a task ID, or belongs to another T.', '파일 이름이 작업 ID가 아니거나 다른 T의 작업입니다.') })
    } else if (!file.isFile()) {
      problems.push({ path, reason: t('Not opened: it is a symbolic link.', '심볼릭 링크라서 열지 않았습니다.') })
    } else if (!file.name.endsWith('.user.md')) {
      const [task = '-', user = '-'] = [stamps.get(file.name), stamps.get(`${id}.user.md`)]
      files.push({ id, version: `${task}/${user}` })
    }
  }
  return { name, files, problems, newest }
}

const OLD = '.md.task-docs-old'

/** Puts back a file whose rewrite was cut off between the two renames. */
function recover(dir: string): string[] {
  const leftovers: string[] = []
  for (const name of fs.readdirSync(dir)) {
    const id = /^\.(.+)\.md\.task-docs-old$/.exec(name)?.[1]
    if (id && ID.test(id)) {
      try {
        fs.linkSync(join(dir, name), join(dir, `${id}.md`))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error
        }
        leftovers.push(name) // Both exist: keep the old copy for a person to look at.
        continue
      }
      fs.unlinkSync(join(dir, name))
    }
  }
  return leftovers
}

/**
 * Changes one frontmatter field of an agent's file without losing what the agent writes meanwhile.
 * The file is moved aside first, which captures whatever is newest, and the new version is linked
 * into the empty place, which fails if the agent wrote a new file there. Either way the agent's
 * text is re-read and the change is applied to that, or refused if the same field changed.
 * `between` lets tests write at the worst moments.
 */
export function changeField(
  root: string,
  id: string,
  key: EditableKey,
  from: string,
  to: string,
  between: (step: 'read' | 'moved' | 'linked') => void = () => {}
): void {
  const statuses = statusesOf(readColumns(root))
  const reason = invalidValue(key, to, statuses)
  if (reason) {
    throw new StoreError('invalid_params', reason)
  }
  if (key === 'status' && id.startsWith('U')) {
    throw new StoreError('invalid_params', t('The answer decides the status of a decision task.', '결정 작업의 상태는 답으로 정해집니다.'))
  }
  const dir = folderOf(root, id)
  const path = join(dir, `${id}.md`)
  const old = join(dir, `.${id}${OLD}`)
  const temp = join(dir, `.${id}.md.task-docs-new`)
  const apply = (text: Buffer): string => {
    const source = text.toString('utf8')
    if (!Buffer.from(source, 'utf8').equals(text)) {
      throw new StoreError('invalid_params', t('Not changed: the file is not UTF-8.', 'UTF-8 파일이 아니라서 고치지 않았습니다.'))
    }
    const task = parseTask(source, id, statuses)
    // A missing or wrong value is what these edits repair; a frontmatter we cannot read is not.
    if (task.unreadable) {
      throw new StoreError('invalid_params', t('Fix the format errors in the document first.', '문서 형식 오류를 먼저 고쳐 주세요.'))
    }
    if ((task.fields[key] ?? '') !== normalize(key, from)) {
      throw new StoreError('conflict', t('This property was changed elsewhere in the meantime.', '그사이 다른 곳에서 이 속성을 바꿨습니다.'))
    }
    return setField(source, key, to)
  }
  if (fs.existsSync(old)) {
    throw new StoreError('conflict', t(`A copy of an earlier edit (${id}) is still there. Please check it.`, `이전 수정의 사본(${id})이 남아 있습니다. 확인해 주세요.`))
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const seen = read(path)
    const next = apply(seen)
    fs.rmSync(temp, { force: true })
    fs.writeFileSync(temp, next, { flag: 'wx', mode: fs.statSync(path).mode })
    between('read')
    fs.renameSync(path, old)
    let linked = false
    try {
      between('moved')
      if (read(old).equals(seen)) {
        fs.linkSync(temp, path)
        linked = true
        between('linked')
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        restore(old, path)
        throw error
      }
      // The agent replaced the file: its version is newer than the one we moved.
      fs.unlinkSync(old)
      continue
    } finally {
      fs.rmSync(temp, { force: true })
    }
    if (linked && read(old).equals(seen)) {
      fs.unlinkSync(old)
      return
    }
    // The agent wrote into the copy we moved. Bring that back, unless it also wrote after our link.
    if (linked && !read(path).equals(Buffer.from(next))) {
      throw new StoreError('conflict', t('An agent is writing the same file. Please try again.', '에이전트가 같은 파일을 쓰는 중입니다. 다시 시도해 주세요.'))
    }
    if (linked) {
      fs.renameSync(old, path)
    } else {
      restore(old, path)
    }
  }
  throw new StoreError('conflict', t('The file keeps changing. Please try again in a moment.', '파일이 계속 바뀌고 있습니다. 잠시 뒤 다시 시도해 주세요.'))
}

function restore(old: string, path: string): void {
  try {
    fs.linkSync(old, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error
    }
  }
  fs.unlinkSync(old)
}

export const newEntryId = () => randomBytes(4).toString('hex')

export function hasEntry(root: string, id: string, entryId: string): boolean {
  const text = readOr(join(folderOf(root, id), `${id}.user.md`), '')
  return parseEntries(text).some((entry) => entry.id === entryId)
}

type NewEntry = Pick<Entry, 'kind' | 'meta' | 'text'> & { id?: string }

export const addEntry = (root: string, id: string, entry: NewEntry): Entry =>
  addEntries(root, id, [entry])[0]!

/** Appends to the file only this plugin writes, and returns once it is on disk. */
export function addEntries(root: string, id: string, entries: NewEntry[]): Entry[] {
  const path = join(folderOf(root, id), `${id}.user.md`)
  const at = localTime(new Date())
  const full = entries.map((entry): Entry => ({ id: newEntryId(), ...entry, at }))
  const { O_WRONLY, O_APPEND, O_CREAT } = fs.constants
  const fd = openRegular(path, O_WRONLY | O_APPEND | O_CREAT)
  try {
    const text = Buffer.from(full.map(formatEntry).join(''))
    if (fs.fstatSync(fd).size + text.length > MAX_BYTES) {
      throw new StoreError('too_large', t(`${id}.user.md would be larger than 256 KiB.`, `${id}.user.md가 256 KiB를 넘습니다.`))
    }
    fs.writeFileSync(fd, text)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  return full
}
