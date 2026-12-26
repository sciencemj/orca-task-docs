import { join } from 'node:path'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { readAsset } from './assets'
import { sameText } from './columns'
import { deliver, type Delivery } from './delivery'
import { count, setLang, t } from './lang'
import type { Board, SavedEntry, Summary } from './protocol'
import {
  StoreError,
  addEntries,
  addEntry,
  changeField,
  hasEntry,
  hashOf,
  listTasks,
  loadTask,
  newEntryId,
  readColumns,
  writeColumns,
  COLUMNS_FILE,
  type Columns,
  type Folder,
  type Loaded
} from './store'
import { ID, RUN, choiceMeta, formLabel, metaLabel, parentOf, parseOptions, type Entry } from './tasks'

type Workspace = { id: string; path: string }
type Where = {
  workspace: Workspace
  project: string
  places: { id: string; label: string }[]
}

const MAX_ANSWER = 20_000
/** Sent answers remembered; older ones stay in their files and only lose the badge. */
const KEEP_DELIVERIES = 500
/** A finished task is left out of the board after this long without a change. */
export const OLD_AFTER = 30 * 24 * 60 * 60 * 1000
/** Each poll looks at one in this many left-out folders: a change shows within 20 × 1.5 s. */
export const OLD_ROUNDS = 20
/** Orca refuses an answer over 1 MiB or 10,000 objects; a task is two objects. */
const PAGE = { tasks: 2000, bytes: 500_000 }

type Root = {
  /** Left out of the last listing. */
  old: Set<string>
  /** Folders found finished, by a hash of their files' stamps, so a new worker need not read them. */
  finished: Record<string, string>
  round: number
  /** The closed statuses at the last listing; when they change, every folder is looked at again. */
  closed?: string
}

export default async function activate(orca: OrcaWorkerApi) {
  const deliveries = ((await orca.storage.get('deliveries')) ?? {}) as Record<string, Delivery>
  for (const [key, { state }] of Object.entries(deliveries)) {
    if (state === 'sending') {
      cutOff(key)
    }
  }
  const summaries = new Map<string, { version: string; summary: Omit<Summary, 'undelivered'> }>()
  const roots = new Map<string, Root>()
  let latest: { rev: string; tasks: Summary[] } = { rev: '', tasks: [] }
  let queue: Promise<unknown> = Promise.resolve()

  async function locate(workspaceId?: string): Promise<Where> {
    const [{ workspaces }, { projects }] = await Promise.all([
      orca.host.call('workspace.list'),
      orca.host.call('project.list')
    ])
    const start = workspaceId ?? (await orca.host.call('workspace.readContext'))?.workspaceId
    const current = workspaces.find(({ id }) => id === start)
    if (!current) {
      throw new StoreError('invalid_params', t('The workspace was not found.', '작업공간을 찾지 못했습니다.'))
    }
    const local = (hostId: string | null) => hostId === null || hostId === 'local'
    if (!local(current.hostId)) {
      throw new StoreError('not_permitted', t('Remote workspaces are not supported yet.', '원격 작업공간은 아직 지원하지 않습니다.'))
    }
    const siblings = current.projectId
      ? workspaces.filter((row) => row.projectId === current.projectId && local(row.hostId))
      : [current]
    const project = projects.find((row) => row.id === current.projectId && local(row.hostId))
    const original = siblings.find((row) => row.path === project?.path)
    let chosen = current
    if (!workspaceId) {
      const saved = await orca.storage.get(`place:${current.projectId}`)
      chosen = siblings.find((row) => row.id === saved) ?? original ?? current
    }
    return {
      workspace: chosen,
      project: project?.name ?? current.name,
      places: siblings.map((row) => ({
        id: row.id,
        label: row === original ? `${row.name} ${t('(original checkout)', '(원래 체크아웃)')}` : row.name
      }))
    }
  }

  const keyOf = (root: string, id: string, entryId: string) => `${root}\n${id}\n${entryId}`

  async function setDelivery(keys: string[], delivery: Delivery): Promise<void> {
    for (const key of keys) {
      delete deliveries[key]
      deliveries[key] = delivery
    }
    const sent = Object.keys(deliveries).filter((key) => deliveries[key]!.state === 'sent')
    for (const old of sent.slice(0, -KEEP_DELIVERIES)) {
      delete deliveries[old]
    }
    await orca.storage.set('deliveries', deliveries as unknown as JsonValue)
  }

  /** Recorded before the answer is saved, so that no saved answer is ever without a record. */
  async function begin(keys: string[]): Promise<void> {
    try {
      await setDelivery(keys, { state: 'sending', at: Date.now() })
    } catch (error) {
      keys.forEach((key) => cutOff(key, (error as Error).message))
      throw error
    }
  }

  /** A send that stopped halfway may or may not have gone out, unless its answer was never saved. */
  function cutOff(key: string, error?: string): void {
    const [entryId, id, ...root] = key.split('\n').reverse()
    let saved = true
    try {
      saved = hasEntry(root.reverse().join('\n'), id!, entryId!)
    } catch {
      // Not readable now, so it may be there.
    }
    if (saved) {
      deliveries[key] = { state: 'unknown', at: Date.now(), ...(error ? { error } : {}) }
    } else {
      delete deliveries[key]
    }
  }

  function withDelivery(root: string, id: string, entry: Entry): SavedEntry {
    return { ...entry, delivery: deliveries[keyOf(root, id, entry.id)] ?? null }
  }

  function summarize(root: string, id: string, version: string, columns: Columns): Omit<Summary, 'undelivered'> {
    const cacheKey = `${root}\n${id}`
    const cached = summaries.get(cacheKey)
    version += t('en', 'ko') + columns.version // Errors are in one language and name the statuses.
    if (cached?.version === version) {
      return cached.summary
    }
    let summary: Omit<Summary, 'undelivered'>
    try {
      const { fields, errors, blocks, open } = loadTask(root, id, columns)
      const { title = '', status = '', agent = '', tags = '' } = fields
      const malformed = blocks.flatMap((block) => ('question' in block ? block.question.errors : []))
      const error = errors[0] ?? malformed[0] ?? ''
      summary = { id, fields: { title, status, agent, tags }, error, open }
    } catch (error) {
      summary = { id, fields: {}, error: (error as Error).message, open: 0 }
    }
    // A copy: a slice of a string keeps the whole file it came from in memory.
    summary = JSON.parse(JSON.stringify(summary)) as typeof summary
    summaries.set(cacheKey, { version, summary })
    return summary
  }

  /** Answers saved in this checkout but not known to be delivered, newest last. */
  function undelivered(root: string): Map<string, Delivery['state']> {
    const open = new Map<string, Delivery['state']>()
    for (const [key, { state }] of Object.entries(deliveries)) {
      if (state !== 'sent' && key.startsWith(`${root}\n`)) {
        open.set(key.split('\n').at(-2)!, state)
      }
    }
    return open
  }

  async function rootOf(path: string): Promise<Root> {
    let root = roots.get(path)
    if (!root) {
      const finished = await orca.storage.get(`finished:${hashOf(path)}`)
      root = { old: new Set(), finished: (finished ?? {}) as Root['finished'], round: 0 }
      roots.set(path, root)
    }
    return root
  }

  /** All of it done and answered, going by what the files say and never by their age. */
  function isFinished(path: string, { name, files, problems }: Folder, root: Root, columns: Columns, closed: string): boolean {
    if (problems.length || !files.some(({ id }) => id === name)) {
      return false
    }
    // The built-in "done" keeps the signature it always had, so kept verdicts stay good.
    const sign = hashOf(JSON.stringify(files) + (closed === '["done"]' ? '' : closed))
    if (root.finished[name] !== sign) {
      const done = files.every(({ id, version }) => {
        const { error, open, fields } = summarize(path, id, version, columns)
        return !error && open === 0 && (id.startsWith('U') || (JSON.parse(closed) as string[]).includes(sameText(fields.status ?? '')))
      })
      if (!done) {
        return false
      }
      root.finished[name] = sign
    }
    return true
  }

  /** The listing without old tasks. `exact` looks at every folder, a poll only at some old ones. */
  async function listLive(path: string, all: boolean, exact: boolean, pending: Set<string>, columns: Columns) {
    const root = await rootOf(path)
    // With a columns file that cannot be read, nothing is known to be closed, so nothing is left out.
    const closed = JSON.stringify(columns.error ? [] : columns.columns.filter((column) => column.closed).map(({ status }) => status))
    exact ||= root.closed !== undefined && root.closed !== closed
    root.closed = closed
    const round = root.round++ % OLD_ROUNDS
    const listing = listTasks(
      path,
      (name) =>
        !all &&
        !exact &&
        root.old.has(name) &&
        !pending.has(name) &&
        Number(name.slice(1)) % OLD_ROUNDS !== round
    )
    const before = JSON.stringify(root.finished)
    const old = new Set(listing.skipped)
    const live = listing.folders.filter((folder) => {
      const quiet = folder.newest < Date.now() - OLD_AFTER && !pending.has(folder.name)
      if (all || !quiet || !isFinished(path, folder, root, columns, closed)) {
        return true
      }
      old.add(folder.name)
      return false
    })
    if (!all) {
      root.old = old
      root.finished = Object.fromEntries(
        Object.entries(root.finished).filter(([name]) => old.has(name))
      )
      if (JSON.stringify(root.finished) !== before) {
        await orca.storage.set(`finished:${hashOf(path)}`, root.finished)
      }
    }
    return {
      exists: listing.exists,
      files: live.flatMap(({ files }) => files),
      problems: [
        ...(columns.error ? [{ path: `tasks/${COLUMNS_FILE}`, reason: columns.error }] : []),
        ...listing.problems,
        ...live.flatMap(({ problems }) => problems)
      ],
      old: [...old].sort()
    }
  }

  function page(tasks: Summary[], from: number): Summary[] {
    let bytes = 0
    let to = from
    while (to < tasks.length && to - from < PAGE.tasks && bytes < PAGE.bytes) {
      bytes += Buffer.byteLength(JSON.stringify(tasks[to++]))
    }
    return tasks.slice(from, to)
  }

  /** Runs after `begin` and with the answer on disk. Nothing here can undo or lose it. */
  function send(workspace: Workspace, id: string, entries: Entry[]): void {
    const keys = entries.map((entry) => keyOf(workspace.path, id, entry.id))
    queue = queue.then(async () => {
      let outcome: Omit<Delivery, 'at'>
      try {
        const run = loadTask(workspace.path, id).fields.run ?? ''
        outcome = !RUN.test(run)
          ? { state: 'failed', error: t('The document has no run, or it is malformed.', '문서에 run이 없거나 형식이 틀립니다.') }
          : await deliver(orca, {
              workspaceId: workspace.id,
              run,
              id,
              body: messageBody(workspace.path, id, entries)
            })
      } catch (error) {
        outcome = { state: 'failed', error: (error as Error).message }
      }
      await setDelivery(keys, { ...outcome, at: Date.now() })
    })
    queue = queue.catch((error) => orca.log(`delivery state not saved: ${String(error)}`))
  }

  const handle = (name: string, run: (input: any) => Promise<unknown>) =>
    orca.panels.handle(name, async (input: any) => {
      if (input?.lang) {
        setLang(String(input.lang))
      }
      try {
        return await run(input ?? {})
      } catch (error) {
        if (!(error instanceof StoreError)) {
          orca.log(`${name}: ${String((error as Error).stack ?? error)}`)
        }
        throw error
      }
    })

  handle('board.load', async ({ workspaceId, rev, all = false }): Promise<Board> => {
    const where = await locate(workspaceId)
    const root = where.workspace.path
    const waiting = undelivered(root)
    const pending = new Set([...waiting.keys()].map((id) => parentOf(id)!))
    const columns = readColumns(root)
    const { files, ...listing } = await listLive(root, all === true, !rev, pending, columns)
    const next = hashOf(JSON.stringify([where, files, listing, [...waiting], columns.version]))
    if (rev === next) {
      return { rev: next, unchanged: true }
    }
    const tasks = files.map(({ id, version }) => ({
      ...summarize(root, id, version, columns),
      undelivered: waiting.get(id) ?? null
    }))
    latest = { rev: next, tasks }
    return {
      ...listing,
      rev: next,
      unchanged: false,
      place: where.places.find(({ id }) => id === where.workspace.id)!,
      places: where.places,
      project: where.project,
      columns: columns.columns,
      columnsVersion: columns.version,
      dir: join(root, 'tasks'),
      tasks: page(tasks, 0),
      total: tasks.length
    }
  })

  handle('board.more', async ({ rev, from }) => {
    if (rev !== latest.rev) {
      throw new StoreError('conflict', t('The board changed while it was being read.', '읽는 사이 보드가 바뀌었습니다.'))
    }
    return { tasks: page(latest.tasks, Number(from)) }
  })

  handle('place.set', async ({ workspaceId }) => {
    const { workspaces } = await orca.host.call('workspace.list')
    const row = workspaces.find(({ id }) => id === workspaceId)
    if (row?.projectId) {
      await orca.storage.set(`place:${row.projectId}`, row.id)
    }
    return { ok: true }
  })

  handle('columns.set', async ({ workspaceId, from, columns }) => {
    const root = (await locate(String(workspaceId))).workspace.path
    const saved = writeColumns(root, String(from), columns)
    return { columns: saved.columns, version: saved.version }
  })

  handle('doc.get', async ({ workspaceId, id }) => {
    const root = (await locate(String(workspaceId))).workspace.path
    const { text, entries, ...task } = loadTask(root, id)
    return {
      ...task,
      raw: task.errors.length ? text : '',
      entries: entries.map((entry) => withDelivery(root, id, entry))
    }
  })

  handle('asset.get', async ({ workspaceId, id, path, offset }) =>
    readAsset((await locate(String(workspaceId))).workspace.path, id, String(path), offset)
  )

  handle('field.set', async ({ workspaceId, id, key, from, to }) => {
    if (!['title', 'status', 'agent', 'tags'].includes(key)) {
      throw new StoreError('invalid_params', t('This property cannot be changed.', '바꿀 수 없는 속성입니다.'))
    }
    const root = (await locate(String(workspaceId))).workspace.path
    changeField(root, id, key, String(from), String(to))
    // A record for the case where an agent later overwrites the file from an older copy.
    try {
      const meta = { property: key, from: String(from), to: String(to) }
      addEntry(root, id, { kind: 'change', meta, text: '' })
    } catch (error) {
      orca.log(`change to ${id} saved but not recorded: ${(error as Error).message}`)
    }
    return { ok: true }
  })

  /** Saves the answers of one press together, or none of them, and sends them as one message. */
  async function answer(workspaceId: unknown, id: string, kind: 'decision' | 'comment', answers: any[]): Promise<string[]> {
    for (const { text, choices } of answers) {
      if (typeof text !== 'string' || text.length > MAX_ANSWER) {
        throw new StoreError('invalid_params', t(`An answer can have up to ${MAX_ANSWER} characters.`, `답은 ${MAX_ANSWER}자까지 쓸 수 있습니다.`))
      }
      if (!Array.isArray(choices) || (choices.length === 0 && !text.trim())) {
        throw new StoreError('invalid_params', t('Please write something.', '내용을 적어 주세요.'))
      }
    }
    const { workspace } = await locate(String(workspaceId))
    const describe = () => {
      const task = loadTask(workspace.path, id)
      return answers.map((given) => ({
        ...(kind === 'decision' ? decision(task, given) : {}),
        document: task.hash
      }))
    }
    describe()
    const ids = answers.map(newEntryId)
    const keys = ids.map((entryId) => keyOf(workspace.path, id, entryId))
    await begin(keys)
    try {
      // Described again: a question may have changed while the record was being written.
      const entries = describe().map((meta, index) => ({ id: ids[index]!, kind, meta, text: answers[index].text }))
      send(workspace, id, addEntries(workspace.path, id, entries))
    } catch (error) {
      keys.forEach((key) => cutOff(key, (error as Error).message))
      throw error
    }
    return ids
  }

  handle('answer.add', async ({ workspaceId, id, kind, choices = [], text, hash, question }) => {
    if (kind !== 'comment' && kind !== 'decision') {
      throw new StoreError('invalid_params', t('Unknown kind of entry.', '알 수 없는 종류입니다.'))
    }
    if (kind === 'comment' && (choices.length || question !== undefined)) {
      throw new StoreError('invalid_params', t('A comment cannot have choices.', '의견에는 선택지를 붙일 수 없습니다.'))
    }
    const [entryId] = await answer(workspaceId, id, kind, [{ choices, text, hash, question }])
    return { entryId }
  })

  handle('answer.all', async ({ workspaceId, id, answers }) => {
    const names = Array.isArray(answers) ? answers.map((given) => given?.question) : []
    if (!names.length || new Set(names).size < names.length || names.some((name) => typeof name !== 'string')) {
      throw new StoreError('invalid_params', t('Give one answer to each question.', '질문마다 답을 하나씩 보내 주세요.'))
    }
    return { entryIds: await answer(workspaceId, id, 'decision', answers) }
  })

  handle('answer.retry', async ({ workspaceId, id, entryId }) => {
    const { workspace } = await locate(String(workspaceId))
    const entry = loadTask(workspace.path, id).entries.find((candidate) => candidate.id === entryId)
    if (!entry || entry.kind === 'change') {
      throw new StoreError('invalid_params', t('The saved answer was not found.', '저장된 답을 찾지 못했습니다.'))
    }
    if (deliveries[keyOf(workspace.path, id, entryId)]?.state !== 'sending') {
      await begin([keyOf(workspace.path, id, entryId)])
      send(workspace, id, [entry])
    }
    return { ok: true }
  })
}

/** Checks an answer against the question as it reads now, and describes both. */
function decision(
  { id, body, blocks, entries, hash: whole }: Loaded,
  answer: { choices: unknown[]; hash: string; question?: string }
): Record<string, string> {
  const asked = blocks
    .flatMap((block) => ('question' in block ? [block.question] : []))
    .find(({ name, hash }) => name === answer.question && hash === answer.hash)
  if (answer.question === undefined ? whole !== answer.hash : !asked) {
    throw new StoreError('conflict', t('The question changed while you were reading it. Please look again.', '읽는 사이 질문이 바뀌었습니다. 다시 확인해 주세요.'))
  }
  if (!asked && (!id.startsWith('U') || blocks.length)) {
    throw new StoreError('invalid_params', t('It is not clear which question this answers.', '어느 질문에 대한 답인지 알 수 없습니다.'))
  }
  const options = asked?.options ?? parseOptions(body)
  const keys = answer.choices.map(String)
  if (keys.some((key) => !options.some((option) => option.key === key))) {
    throw new StoreError('invalid_params', t('There is no such option.', '없는 선택지입니다.'))
  }
  if (keys.length > 1 && asked?.form !== 'many') {
    throw new StoreError('invalid_params', t('Only one option can be chosen here.', '하나만 고를 수 있는 질문입니다.'))
  }
  const earlier = entries.findLast(
    ({ kind, meta }) => kind === 'decision' && meta.question === answer.question
  )
  return {
    ...(asked ? { question: asked.name, form: formLabel(asked.form) } : {}),
    ...choiceMeta(keys, options),
    ...(earlier ? { 'earlier answer': earlier.id } : {}),
    ...(asked ? { 'question hash': asked.hash } : {})
  }
}

function messageBody(root: string, id: string, entries: Entry[]): string {
  if (!ID.test(id)) {
    throw new StoreError('invalid_params', t('The task ID is malformed.', '작업 ID 형식이 틀립니다.'))
  }
  const [first] = entries
  const several = entries.length > 1
  const did = several
    ? t(`answered ${count(entries.length, 'question')} in ${id}`, `${id}의 질문 ${entries.length}개에 답했습니다`)
    : first!.meta.question
      ? t(`answered a question in ${id}`, `${id}의 질문에 답했습니다`)
      : first!.kind === 'decision'
        ? t(`left a decision on ${id}`, `${id}에 결정을 남겼습니다`)
        : t(`left a comment on ${id}`, `${id}에 의견을 남겼습니다`)
  const left = loadTask(root, id).blocks.flatMap((block) =>
    'question' in block && !block.question.answer ? [block.question.name] : []
  )
  const file = `${t('File', '파일')}: ${join(root, 'tasks', parentOf(id)!, `${id}.user.md`)}`
  const rest = !first!.meta.question
    ? []
    : left.length
      ? [t('Questions still waiting for an answer: ', '아직 답하지 않은 질문: ') + left.join(', ')]
      : [t('Every question in this document is answered.', '이 문서의 질문에 모두 답했습니다.')]
  return [
    t(`The user ${did} in Task Docs.`, `사용자가 Task Docs에서 ${did}.`),
    ...(several ? [file, ...rest] : []),
    ...entries.flatMap(({ id: entryId, at, meta, text }) => [
      ...(several ? [''] : []),
      t(`Entry: ${entryId} (${at}). Ignore it if you already handled this entry.`, `항목: ${entryId} (${at}). 이미 처리한 항목이면 무시하세요.`),
      ...(meta['earlier answer'] ? [t(`It replaces the earlier answer to the same question (entry ${meta['earlier answer']}).`, `같은 질문의 이전 답(항목 ${meta['earlier answer']})을 대신합니다.`)] : []),
      ...(several ? [] : [file]),
      ...Object.entries(meta)
        .filter(([key]) => /^(?:question|form|choice.*)$/.test(key))
        .map(([key, value]) => `${metaLabel(key)}: ${value}`),
      ...(several ? [] : rest),
      ...(text ? ['', text] : [])
    ])
  ].join('\n')
}
