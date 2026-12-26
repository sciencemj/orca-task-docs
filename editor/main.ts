import '../src/protocol'
import { count, setLang, t } from '../src/lang'
import { parseMarkdown, type Node as Md } from '../src/markdown'
import type { Asked, Board, Doc, SavedEntry, Summary } from '../src/protocol'
import { columnName, sameText, type ColumnDef } from '../src/columns'
import { parentOf, parseOptions, parseTags, type EditableKey, type Option } from '../src/tasks'
import { addColumnMenu, closeColumnMenu, columnMenu, moved, type Board as ColumnBoard } from './column-menu'
import { h, type Child } from './dom'
import { css } from './style'
import { drawImage, drawVisual } from './media'
import { WAITING, byId, columns, statusLabel, statusOf, type Column, type Filters } from './view'

type Loaded = Extract<Board, { unchanged: false }>

const POLL_MS = 1500

const saved = <T>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '') as T
  } catch {
    return fallback
  }
}
const save = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value))

/** The worker's messages come back in the language of the board. */
const request = ((name: string, input: object) =>
  orca.plugin.request(name as any, { ...input, lang: orca.locale } as any)) as typeof orca.plugin.request

let board: Loaded | null = null
let doc: Doc | null = null
let docId: string | null = null
let dragging = false
/** Whether finished tasks that have been quiet for a month are loaded too. */
let all = false
let group = saved<'status' | 'parent'>('group', 'status')
let filters: Filters = { tag: '', agent: '', parent: '' }

const bar = h('header', { className: 'bar' })
const view = h('main', { className: 'view' })
const live = h('div', { className: 'toast', hidden: true, role: 'alert' })
document.head.append(h('style', { textContent: css }))
document.body.append(h('div', { id: 'app' }, bar, view), live)

let toastTimer = 0
function toast(message: string): void {
  live.textContent = message
  live.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (live.hidden = true), 7000) as unknown as number
}
const reason = (error: unknown) => (error as Error).message || t('Unknown error.', '알 수 없는 오류입니다.')

const center = (title: string, ...rest: Child[]) => h('div', { className: 'center' }, h('h2', {}, title), ...rest)

// Loading. One request at a time; the worker answers "unchanged" from file stamps alone.
let inFlight: Promise<void> | null = null
let again = false
function refresh(): Promise<void> {
  if (inFlight) {
    again = true
    return inFlight
  }
  inFlight = load().finally(() => {
    inFlight = null
    if (again) {
      again = false
      void refresh()
    }
  })
  return inFlight
}

let loadError = ''
async function load(): Promise<void> {
  try {
    const next = await request('board.load', {
      ...(board ? { workspaceId: board.place.id, rev: board.rev } : {}),
      all
    })
    while (!next.unchanged && next.tasks.length < next.total) {
      const { tasks } = await request('board.more', { rev: next.rev, from: next.tasks.length })
      next.tasks.push(...tasks)
    }
    const recovered = loadError !== ''
    loadError = ''
    if (!next.unchanged) {
      board = next
    }
    if (!next.unchanged || recovered) {
      await loadDoc()
      render()
    }
  } catch (error) {
    const first = loadError === ''
    loadError = reason(error)
    if (!board) {
      view.replaceChildren(center(t('Could not load the board', '보드를 불러오지 못했습니다'), h('p', { className: 'muted' }, loadError), h('p', { className: 'muted' }, t('Trying again automatically.', '자동으로 다시 시도합니다.'))))
    } else if (first) {
      toast(t(`Refresh failed: ${loadError}`, `새로고침 실패: ${loadError}`))
    }
  }
}

/** An old task's documents are not listed, so opening one is how to find out. */
const exists = (id: string) =>
  board!.tasks.some((task) => task.id === id) || board!.old.includes(parentOf(id) ?? '')

async function loadDoc(): Promise<void> {
  const id = docId
  if (!id || !board) {
    return
  }
  if (!exists(id)) {
    doc = null
    return
  }
  const next = await request('doc.get', { workspaceId: board.place.id, id })
  if (docId === id) {
    doc = next
  }
}

/** What was opened, in order, as a browser keeps it; null is the board. */
let trail: (string | null)[] = [null]
let step = 0

function open(id: string | null): Promise<void> {
  if (id !== trail[step]) {
    trail = [...trail.slice(0, step + 1), id]
    step = trail.length - 1
  }
  return show(id)
}

function go(by: -1 | 1): void {
  if (board && !dragging && step + by in trail) {
    step += by
    void show(trail[step]!)
  }
}

// The side buttons of a mouse: 3 goes back, 4 goes forward.
for (const type of ['mousedown', 'mouseup'] as const) {
  window.addEventListener(type, (event) => {
    if (event.button !== 3 && event.button !== 4) {
      return
    }
    event.preventDefault() // Or the page itself may go back.
    if (type === 'mouseup') {
      go(event.button === 3 ? -1 : 1)
    }
  }, true)
}

// The keys of Orca's own browser. Mouse software on a Mac may turn the side buttons into a swipe,
// which never reaches this frame, but it can send these keys instead.
window.addEventListener('keydown', (event) => {
  const mac = navigator.platform.startsWith('Mac')
  const { altKey, ctrlKey, metaKey, shiftKey } = event
  const by = ({ [mac ? 'BracketLeft' : 'ArrowLeft']: -1, [mac ? 'BracketRight' : 'ArrowRight']: 1 } as const)[event.code]
  if (by && !ctrlKey && !shiftKey && metaKey === mac && altKey === !mac) {
    event.preventDefault()
    go(by)
  }
}, true)

async function show(id: string | null): Promise<void> {
  const from = docId
  closeColumnMenu()
  docId = id
  doc = null
  shown = null
  try {
    await loadDoc()
  } catch (error) {
    toast(reason(error))
  }
  if (docId === id) {
    render()
    view.scrollTop = 0
    if (!id && from) {
      view.querySelector<HTMLElement>(`[data-id="${from}"]`)?.focus()
    }
  }
}

async function setField(id: string, key: EditableKey, from: string, to: string): Promise<void> {
  if (from === to || !board) {
    return
  }
  try {
    await request('field.set', { workspaceId: board.place.id, id, key, from, to })
  } catch (error) {
    toast(t(`Could not change ${key} of ${id} to "${to}". ${reason(error)}`, `${id} ${key}을(를) "${to}"(으)로 바꾸지 못했습니다. ${reason(error)}`))
    board.rev = ''
  }
  await refresh()
}

function render(): void {
  if (!board || dragging) {
    return
  }
  if (docId) {
    renderDoc(docId)
  } else {
    renderBar()
    renderBoard()
  }
}

// Board

function picker(label: string, value: string, options: [string, string][], change: (value: string) => void) {
  const select = h('select', {}, ...options.map(([key, text]) => h('option', { value: key }, text)))
  select.value = value
  select.onchange = () => change(select.value)
  return h('label', {}, label, select)
}

let barKey = ''
function renderBar(): void {
  const { tasks, places, place, project } = board!
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, t('en', 'ko'), { numeric: true }))
  const tags = unique(tasks.flatMap((task) => parseTags(task.fields.tags ?? '')))
  const agents = unique(tasks.map((task) => task.fields.agent ?? ''))
  const parents = unique(tasks.map((task) => parentOf(task.id) ?? ''))
  // A filter whose last task went away would hide everything with no way to see why.
  if (!tags.includes(filters.tag)) filters.tag = ''
  if (!agents.includes(filters.agent)) filters.agent = ''
  if (!parents.includes(filters.parent)) filters.parent = ''
  const key = JSON.stringify([project, place, places, tags, agents, parents, group, filters])
  if (key === barKey && bar.childElementCount > 0) {
    return
  }
  barKey = key
  const any = (values: string[]) => [['', t('All', '전체')], ...values.map((value) => [value, value])] as [string, string][]
  const pick = (name: keyof Filters) => (value: string) => {
    filters[name] = value
    render()
  }
  bar.replaceChildren(
    h('h1', {}, t(`${project} task board`, `${project} 작업 보드`)),
    picker(t('Group', '묶기'), group, [['status', t('By status', '상태별')], ['parent', t('By main task', '큰 작업별')]], (value) => {
      group = value as typeof group
      save('group', group)
      render()
    }),
    picker(t('Tag', '태그'), filters.tag, any(tags), pick('tag')),
    picker(t('Agent', '담당'), filters.agent, any(agents), pick('agent')),
    picker(t('Main task', '큰 작업'), filters.parent, any(parents), pick('parent')),
    h('span', { className: 'grow' }),
    picker(t('Board from', '보드 위치'), place.id, places.map(({ id, label }) => [id, label]), async (workspaceId) => {
      board = { ...board!, place: { id: workspaceId, label: '' }, rev: '' }
      trail = [null] // Those documents are of the other place.
      step = 0
      await request('place.set', { workspaceId }).catch((error) => toast(reason(error)))
      void refresh()
    })
  )
}

const hue = (tag: string) => [...tag].reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) % 360, 7)
const tagList = (tags: string[]) =>
  h('span', { className: 'tags' }, ...tags.map((tag) => h('span', { className: 'tag', css: { '--h': String(hue(tag)) } }, tag)))

function warning(task: Summary): string {
  if (task.error) return t(`Format error: ${task.error}`, `형식 오류: ${task.error}`)
  if (task.undelivered === 'sending') return ''
  if (task.undelivered === 'unknown') return t('A saved answer may not have been delivered', '저장된 답이 전달됐는지 확인하지 못했습니다')
  return task.undelivered ? t('A saved answer was not delivered', '저장된 답이 전달되지 않았습니다') : ''
}

function card(task: Summary): HTMLElement {
  const tags = parseTags(task.fields.tags ?? '')
  const warn = warning(task)
  const node = h(
    'button',
    { className: 'card', type: 'button', data: { id: task.id } },
    h('span', { className: 'top' }, h('span', {}, task.id), h('span', {}, task.fields.agent ?? '')),
    h('div', { className: 'title' }, task.fields.title || t('(no title)', '(제목 없음)')),
    group === 'parent' && h('div', { className: 'muted' }, statusLabel(statusOf(task, board!.columns), board!.columns)),
    tags.length > 0 && tagList(tags),
    task.open > 0 && !task.id.startsWith('U') && h('div', { className: 'asks' }, t(`${count(task.open, 'question')} for you`, `답할 질문 ${task.open}개`)),
    warn !== '' && h('div', { className: 'warn' }, `⚠ ${warn}`)
  )
  node.onclick = () => void open(task.id)
  if (group === 'status' && !task.id.startsWith('U')) {
    node.onpointerdown = (event) => startDrag(event, node, task)
  }
  return node
}

function problemBox(): Child {
  const { problems } = board!
  return (
    problems.length > 0 &&
    h('details', { className: 'problems', open: true },
      h('summary', {}, t(`${count(problems.length, 'file')} could not be read`, `읽지 못한 파일 ${problems.length}개`)),
      h('ul', {}, ...problems.map(({ path, reason: why }) => h('li', {}, `${path}: ${why}`))))
  )
}

/** Cards drawn per column at first; a column of thousands takes seconds to lay out. */
const CARDS = 50
const wanted: Record<string, number> = {}

// Columns. One change at a time, each made from the list the last one left.
/** tasks/columns.json is there but cannot be used; the board does not write over it. */
const brokenColumns = () => board!.columnsVersion === 'broken'
let saving: Promise<unknown> = Promise.resolve()

function saveColumns(edit: (columns: ColumnDef[]) => ColumnDef[]): Promise<boolean> {
  const next = saving.then(async () => {
    await inFlight // A load that started earlier would put the old list back.
    const list = edit(board!.columns)
    if (JSON.stringify(list) === JSON.stringify(board!.columns)) {
      return true
    }
    let done = false
    try {
      const saved = await request('columns.set', { workspaceId: board!.place.id, from: board!.columnsVersion, columns: list })
      board = { ...board!, columns: saved.columns, columnsVersion: saved.version }
      done = true
    } catch (error) {
      toast(t(`The columns were not changed. ${reason(error)}`, `열을 바꾸지 못했습니다. ${reason(error)}`))
    }
    board!.rev = ''
    render()
    await refresh()
    return done
  })
  saving = next.catch(() => {})
  return next
}

const inColumn = (status: string) =>
  board!.tasks.filter((task) => !task.id.startsWith('U') && sameText(task.fields.status ?? '') === status)

const columnBoard: ColumnBoard = {
  columns: () => board!.columns,
  save: saveColumns,
  cards: (status) => inColumn(status).length,
  async remove(status, to) {
    if (!(await saveColumns((list) => list.filter((column) => column.status !== status))) || !to) {
      return
    }
    // Looked up after the removal: old tasks that only this column closed are loaded again by now.
    const failed: string[] = []
    for (const task of inColumn(status)) {
      try {
        await request('field.set', { workspaceId: board!.place.id, id: task.id, key: 'status', from: task.fields.status!, to })
      } catch {
        failed.push(task.id)
      }
    }
    if (failed.length) {
      toast(t(`Not moved, still under "Needs a look": ${failed.join(', ')}`, `옮기지 못해 "확인 필요"에 남았습니다: ${failed.join(', ')}`))
    }
    board!.rev = ''
    await refresh()
  }
}

/** Dragging a column by its title puts it where it is dropped. */
function startColumnDrag(down: PointerEvent, node: HTMLElement, status: string): void {
  if (down.button !== 0 || (down.target as Element).closest('button')) {
    return
  }
  down.preventDefault()
  let lifted: HTMLElement | null = null
  let target: HTMLElement | null = null
  const box = node.getBoundingClientRect()
  const stop = new AbortController()
  const options = { signal: stop.signal }
  const over = (next: HTMLElement | null) => {
    target?.classList.remove('over')
    target = next
    target?.classList.add('over')
  }
  const end = (drop: boolean) => {
    stop.abort()
    lifted?.remove()
    node.classList.remove('ghost')
    const to = drop ? target?.dataset.drop : ''
    over(null)
    if (!lifted) {
      return
    }
    dragging = false
    if (to && to !== status) {
      void saveColumns((list) => moved(list, status, list.findIndex((column) => column.status === to)))
    } else {
      render()
    }
  }
  window.addEventListener('pointermove', (event) => {
    if (!lifted && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 6) {
      return
    }
    if (!lifted) {
      dragging = true
      closeColumnMenu()
      lifted = node.cloneNode(true) as HTMLElement
      lifted.classList.add('lifted')
      Object.assign(lifted.style, { width: `${box.width}px`, height: `${Math.min(box.height, 260)}px` })
      document.body.append(lifted)
      node.classList.add('ghost')
    }
    lifted.style.left = `${box.left + event.clientX - down.clientX}px`
    lifted.style.top = `${box.top + event.clientY - down.clientY}px`
    const column = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('.board > .column')
    over(column?.dataset.drop ? column : null)
    const edge = view.getBoundingClientRect()
    view.scrollLeft += event.clientX > edge.right - 40 ? 14 : event.clientX < edge.left + 40 ? -14 : 0
  }, options)
  window.addEventListener('pointerup', () => end(true), options)
  window.addEventListener('pointercancel', () => end(false), options)
  window.addEventListener('blur', () => end(false), options)
  window.addEventListener('keydown', (event) => event.key === 'Escape' && end(false), options)
}

const addColumnButton = (className: string) => {
  const button = h('button', { type: 'button', className, onclick: () => addColumnMenu(button, columnBoard) }, t('+ Add column', '+ 열 추가'))
  return button
}

function lane(column: Column): HTMLElement {
  const { key, label, color, drop, tasks } = column
  const limit = wanted[key] ?? CARDS
  const rest = tasks.length - limit
  // Only saved columns can be changed, and only while the board is grouped by them.
  const saved = drop && group === 'status'
  // Said only once there is a columns file: the built-in board looks as it always did.
  const closed = saved && board!.columnsVersion !== '' && !brokenColumns() && board!.columns.some((def) => def.status === key && def.closed)
  const settings = saved && !brokenColumns() && h('button', { type: 'button', className: 'settings', title: t('Column settings', '열 설정'), aria: { label: t(`Settings of ${label}`, `${label} 열 설정`) } }, '⋯')
  if (settings) {
    settings.onclick = () => columnMenu(settings, key, columnBoard)
  }
  const title = h('h2', {}, h('span', { className: 'dot', css: { '--c': color } }), h('span', { className: 'name' }, label), h('span', { className: 'muted' }, String(tasks.length)),
    closed && h('span', { className: 'closed', title: t('Cards here are finished', '여기 있는 카드는 끝난 작업') }, t('closed', '종료')),
    settings)
  const node = h('section', { className: 'column', data: { drop: saved ? key : '' }, aria: { label } },
    title,
    ...tasks.slice(0, limit).map(card),
    rest > 0 && h('button', { type: 'button', className: 'more', onclick: () => { wanted[key] = limit + CARDS * 4; render() } }, t(`Show more (${rest})`, `${rest}개 더 보기`)))
  if (settings) {
    title.classList.add('grab')
    title.onpointerdown = (event) => startColumnDrag(event, node, key)
  }
  return node
}

function oldBox(): Child {
  const { old } = board!
  const toggle = (on: boolean) => () => {
    all = on
    board!.rev = ''
    void refresh()
  }
  if (all) {
    return h('div', { className: 'old' }, t('Old tasks are loaded too.', '오래된 작업까지 모두 불러왔습니다.'), h('button', { type: 'button', onclick: toggle(false) }, t('Leave them out', '다시 빼기')))
  }
  return (
    old.length > 0 &&
    h('div', { className: 'old' }, t(`${count(old.length, 'finished task')} with no change in 30 days not loaded.`, `끝난 뒤 30일 넘게 바뀌지 않은 작업 ${old.length}개는 불러오지 않았습니다.`), h('button', { type: 'button', onclick: toggle(true) }, t('Load', '불러오기')))
  )
}

function renderBoard(): void {
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.id
  const [x, y] = [view.scrollLeft, view.scrollTop]
  const { tasks, dir, exists: found } = board!
  // A board with its own columns shows them even before the first task.
  if (tasks.length === 0 && board!.columnsVersion === '') {
    view.replaceChildren(
      ...[
        problemBox(),
        oldBox(),
        center(
          found ? (board!.old.length ? t('No tasks in progress', '진행 중인 작업이 없습니다') : t('No task documents yet', '아직 작업 문서가 없습니다')) : t('There is no tasks folder', 'tasks 폴더가 없습니다'),
          h('p', { className: 'muted' }, t('When an agent creates a file like ', '에이전트가 '), h('code', {}, `${dir}/T1/T1.md`), t(', it shows up here right away.', ' 같은 파일을 만들면 여기에 바로 나타납니다.')),
          !brokenColumns() && addColumnButton('')
        )
      ].filter((node): node is HTMLElement => !!node)
    )
    return
  }
  const lanes = columns(tasks, group, filters, board!.columns)
  const empty = tasks.length > 0 && lanes.every(({ tasks: inside }) => inside.length === 0)
  view.replaceChildren(
    ...[
      problemBox(),
      oldBox(),
      empty
        ? center(t('No tasks match the filters', '조건에 맞는 작업이 없습니다'), h('button', { onclick: () => { filters = { tag: '', agent: '', parent: '' }; render() } }, t('Clear filters', '필터 지우기')))
        : h('div', { className: 'board' }, ...lanes.map(lane), group === 'status' && !brokenColumns() && addColumnButton('add'))
    ].filter((node): node is HTMLElement => !!node)
  )
  view.scrollTo(x, y)
  if (focused) {
    view.querySelector<HTMLElement>(`[data-id="${focused}"]`)?.focus({ preventScroll: true })
  }
}

function startDrag(down: PointerEvent, node: HTMLElement, task: Summary): void {
  if (down.button !== 0) {
    return
  }
  let lifted: HTMLElement | null = null
  let target: HTMLElement | null = null
  const box = node.getBoundingClientRect()
  const stop = new AbortController()
  const over = (next: HTMLElement | null) => {
    target?.classList.remove('over')
    target = next
    target?.classList.add('over')
  }
  const end = (drop: boolean) => {
    stop.abort()
    lifted?.remove()
    node.classList.remove('ghost')
    const to = drop ? target?.dataset.drop : ''
    over(null)
    if (!lifted) {
      return
    }
    // The click that follows a drag must not open the card.
    node.onclick = null
    setTimeout(() => (node.onclick = () => void open(task.id)))
    dragging = false
    const from = task.fields.status ?? ''
    if (to && to !== from) {
      task.fields = { ...task.fields, status: to }
      render()
      void setField(task.id, 'status', from, to)
    } else {
      render()
    }
  }
  const options = { signal: stop.signal }
  window.addEventListener('pointermove', (event) => {
    if (!lifted && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 6) {
      return
    }
    if (!lifted) {
      dragging = true
      lifted = node.cloneNode(true) as HTMLElement
      lifted.classList.add('lifted')
      lifted.style.width = `${box.width}px`
      document.body.append(lifted)
      node.classList.add('ghost')
    }
    lifted.style.left = `${box.left + event.clientX - down.clientX}px`
    lifted.style.top = `${box.top + event.clientY - down.clientY}px`
    const column = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('.column')
    over(column?.dataset.drop ? column : null)
    const edge = view.getBoundingClientRect()
    view.scrollLeft += event.clientX > edge.right - 40 ? 14 : event.clientX < edge.left + 40 ? -14 : 0
  }, options)
  window.addEventListener('pointerup', () => end(true), options)
  window.addEventListener('pointercancel', () => end(false), options)
  window.addEventListener('blur', () => end(false), options)
  window.addEventListener('keydown', (event) => event.key === 'Escape' && end(false), options)
}

// Document. Its parts redraw separately, so a live refresh never touches a field being typed in.

type Parts = { id: string; props: HTMLElement; body: HTMLElement; all: HTMLElement; form: HTMLElement; history: HTMLElement; keys: Map<HTMLElement, string> }
let shown: Parts | null = null
/** Answered questions the owner is answering again. */
const reopened = new Set<string>()

function renderDoc(id: string): void {
  if (!doc) {
    shown = null
    barKey = ''
    bar.replaceChildren(back())
    view.replaceChildren(center(t(`There is no document ${id}`, `${id} 문서가 없습니다`), h('p', { className: 'muted' }, t('It was deleted or has not been created yet.', '지워졌거나 아직 만들어지지 않았습니다.'))))
    return
  }
  if (shown?.id !== id) {
    const part = () => h('div')
    shown = { id, props: part(), body: part(), all: h('div', { className: 'dock' }), form: part(), history: part(), keys: new Map() }
    reopened.clear()
    barKey = ''
    bar.replaceChildren(back())
    view.replaceChildren(h('article', { className: 'doc' }, shown.props, shown.body, shown.all, shown.form, shown.history))
  }
  const current = doc
  part(shown.props, [current.fields, current.errors, current.open, board!.columnsVersion, board!.tasks.filter((task) => parentOf(task.id) === parentOf(id)).map((task) => [task.id, task.fields.title])], () => properties(current))
  part(shown.form, [current.hash, current.errors.length > 0, current.blocks.length], () => answerForm(current))
  part(shown.history, [current.entries, current.fields, current.blocks], () => history(current))
  renderAll(current)
  if (current.blocks.length === 0) {
    part(shown.body, [current.body, current.raw], () => content(current))
    return
  }
  // Each stretch of text and each question is its own part: answering one leaves the rest alone.
  part(shown.body, current.blocks.map((block) => 'text' in block), () => [...current.blocks.map(() => h('div')), h('div')])
  const spot = { id, pages: 0 }
  const refs = (current.body.match(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S.*$/gm) ?? []).join('\n')
  const text = (source: string) => markdown(spot, `${source}\n\n${refs}`, { visuals: true })
  current.blocks.forEach((block, index) => {
    const place = shown!.body.children[index] as HTMLElement
    if ('text' in block) {
      part(place, [block.text, refs], () => [text(block.text)])
      return
    }
    const { question } = block
    const answer = current.entries.find((entry) => entry.id === question.answer)
    const editing = !answer || reopened.has(question.name)
    part(place, [question, refs, editing || answer.delivery], () => [questionBox(current, question, editing ? null : answer!, text)])
  })
  part(shown.body.lastElementChild as HTMLElement, current.raw, () => [rawFile(current.raw)])
}

function part(node: HTMLElement, key: unknown, draw: () => Child[]): void {
  const next = JSON.stringify(key)
  if (shown!.keys.get(node) === next) {
    return
  }
  const active = document.activeElement
  if (node === shown!.props && node.contains(active) && active instanceof HTMLInputElement) {
    return // Redrawn once the field is left.
  }
  // What is being typed is in the draft; the new box takes over at the same place.
  const typing = active instanceof HTMLTextAreaElement && node.contains(active) ? [active.selectionStart, active.selectionEnd] : null
  shown!.keys.set(node, next)
  node.replaceChildren(...draw().filter((child): child is globalThis.Node | string => !!child))
  const text = typing && node.querySelector('textarea')
  if (text) {
    text.focus({ preventScroll: true })
    text.setSelectionRange(typing[0]!, typing[1]!)
  }
}

const back = () => h('button', { onclick: () => void open(null) }, t('← Board', '← 보드'))
window.addEventListener('keydown', (event) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')
  if (event.key === 'Escape' && docId && !typing && !event.isComposing) {
    void open(null)
  }
})

function taskLink(id: string, ...children: Child[]): HTMLElement {
  return exists(id)
    ? h('button', { className: 'link', type: 'button', onclick: () => void open(id) }, ...children)
    : h('span', { title: t(`There is no document ${id}`, `${id} 문서가 없습니다`) }, ...children)
}

function properties({ id, fields, errors }: Doc): Child[] {
  const field = (key: EditableKey, placeholder: string, className = '') => {
    const from = fields[key] ?? ''
    const input = h('input', { value: from, placeholder, className, aria: { label: placeholder } })
    input.onkeydown = (event) => {
      if (event.key === 'Enter' && !event.isComposing) input.blur()
      if (event.key === 'Escape') {
        input.value = from
        input.blur()
      }
    }
    input.onblur = () => {
      const to = key === 'tags' ? parseTags(input.value).join(', ') : input.value.trim()
      shown?.keys.delete(shown.props)
      if (to === from) {
        render()
      } else {
        void setField(id, key, from, to).then(render)
      }
    }
    return input
  }
  const parent = parentOf(id)!
  const siblings = board!.tasks.filter((task) => parentOf(task.id) === parent && task.id !== id).sort(byId)
  const status = fields.status ?? ''
  let state: Child
  if (id.startsWith('U')) {
    state = statusLabel(doc!.open > 0 ? WAITING : 'done', board!.columns)
  } else {
    const current = board!.columns.find((column) => column.status === sameText(status))
    const known = current !== undefined
    const select = h('select', { aria: { label: t('Status', '상태') } },
      !known && h('option', { value: status }, status ? t(`${status} (no such status)`, `${status} (없는 상태)`) : t('(empty)', '(비어 있음)')),
      // The file's own spelling stays the value, so choosing it again changes nothing.
      ...board!.columns.map((column) => h('option', { value: column === current ? status : column.status }, columnName(column))))
    select.value = status
    select.onchange = () => void setField(id, 'status', status, select.value)
    state = select
  }
  return [
    field('title', t('Title', '제목'), 'title'),
    errors.length > 0 && h('div', { className: 'problems' }, t('Format errors', '형식 오류'), h('ul', {}, ...errors.map((error) => h('li', {}, error)))),
    h('div', { className: 'props' },
      h('span', {}, 'ID'), h('span', {}, id),
      h('span', {}, t('Status', '상태')), h('span', {}, state),
      h('span', {}, t('Agent', '담당')), field('agent', t('Assigned agent', '담당 에이전트')),
      h('span', {}, t('Tags', '태그')), h('span', {}, field('tags', t('Tags, separated by commas', '태그, 쉼표로 구분')), tagList(parseTags(fields.tags ?? ''))),
      h('span', {}, t('Main task', '큰 작업')), h('span', {}, id === parent ? t('This document', '이 문서') : taskLink(parent, parent)),
      ...(siblings.length
        ? [h('span', {}, id === parent ? t('Subtasks', '하위 작업') : t('Same group', '같은 묶음')), h('span', { className: 'states' }, ...siblings.map((task) => taskLink(task.id, `${task.id} ${task.fields.title ?? ''}`)))]
        : []))
  ]
}

type Spot = { id: string; pages: number }

function draw(node: Md, at: Spot): globalThis.Node {
  if (typeof node === 'string') return document.createTextNode(node)
  if ('check' in node) return h('input', { type: 'checkbox', checked: node.check, disabled: true, aria: { label: node.check ? t('Done', '끝남') : t('Not done', '안 끝남') } })
  if ('image' in node) {
    return 'url' in node
      ? h('span', { className: 'media-note' }, t(`Web image: ${node.image || 'no description'} `, `웹 이미지: ${node.image || '설명 없음'} `), webLink(node.url!, node.url!))
      : drawImage(node.image, node.file, (path) => asset(at.id, path))
  }
  if ('visual' in node) {
    if (++at.pages > MAX_PAGES) {
      return h('div', { className: 'media-note' }, t(`One document shows at most ${MAX_PAGES} HTML pages.`, `HTML 화면은 한 문서에 ${MAX_PAGES}개까지 보여 줍니다.`))
    }
    const { visual, title } = node
    return drawVisual(title || ('file' in visual ? visual.file : 'HTML'), 'html' in visual ? visual.html : asset(at.id, visual.file).then((blob) => {
      if (blob.type !== 'text/html') throw new Error(t('This is not an .html file.', '.html 파일이 아닙니다.'))
      return blob.text()
    }), 'file' in visual ? visual.file : '')
  }
  const children = node.children.map((child) => draw(child, at))
  if ('task' in node) return taskLink(node.task, ...children)
  if ('url' in node) return webLink(node.url, ...children)
  if ('dead' in node) return h('span', { className: 'dead', title: t(`This link cannot be opened here: ${node.dead}`, `여기서는 열 수 없는 링크: ${node.dead}`) }, ...children)
  const element = h(node.tag, {}, ...children)
  if (node.align) element.style.textAlign = node.align
  if (node.open) (element as HTMLDetailsElement).open = true
  if (node.start !== undefined) (element as HTMLOListElement).start = node.start
  // Its own box, so a wide table scrolls without the page.
  return node.tag === 'table' ? h('div', { className: 'table' }, element) : element
}

function webLink(url: string, ...children: Child[]): HTMLElement {
  return h('button', { className: 'link', type: 'button', title: url, onclick: () => void orca.shell?.openExternal(url).catch((error) => toast(reason(error))) }, ...children)
}

/** Reads a file through the worker, which decides whether the document may show it. */
async function asset(id: string, path: string): Promise<Blob> {
  const workspaceId = board!.place.id
  const parts: Uint8Array<ArrayBuffer>[] = []
  let [offset, stamp] = [0, '']
  for (;;) {
    const piece = await request('asset.get', { workspaceId, id, path, offset })
    if (stamp && piece.stamp !== stamp) throw new Error(t('The file changed while it was being read.', '읽는 사이 파일이 바뀌었습니다.'))
    stamp = piece.stamp
    const bytes = Uint8Array.from(atob(piece.data), (char) => char.charCodeAt(0))
    parts.push(bytes)
    offset += bytes.length
    if (offset >= piece.size || bytes.length === 0) return new Blob(parts, { type: piece.mime })
  }
}

/** As many as Orca chat runs in one reply. */
const MAX_PAGES = 8

function markdown(at: Spot | string, text: string, options: Parameters<typeof parseMarkdown>[1] = {}, className = 'md'): HTMLElement {
  const spot = typeof at === 'string' ? { id: at, pages: 0 } : at
  return h('div', { className }, ...parseMarkdown(text, options).map((node) => draw(node, spot)))
}

const rawFile = (raw: string): Child =>
  raw !== '' && h('details', {}, h('summary', {}, t('File source', '파일 원문')), h('div', { className: 'md' }, h('pre', {}, raw)))

const content = ({ id, body, raw }: Doc): Child[] => [markdown(id, body, { visuals: true }), rawFile(raw)]

// Answers

type Draft = { text: string; choices: string[]; hash: string }

/** What is being answered, kept across tabs and restarts. Choices belong to one wording of it. */
function draftOf(id: string, name: string, hash: string, start: Partial<Draft> = {}) {
  const key = `draft:${board!.dir}:${id}${name && `:${name}`}`
  const draft: Draft = { text: '', choices: [], hash, ...start, ...saved<Partial<Draft>>(key, {}) }
  const changed = draft.hash !== hash && draft.choices.length > 0
  if (draft.hash !== hash) {
    draft.choices = []
    draft.hash = hash
  }
  return { draft, changed, keep: () => save(key, draft), drop: () => localStorage.removeItem(key) }
}

function choiceList(id: string, options: Option[], several: boolean, draft: Draft, change: () => void) {
  const buttons = options.map(({ key }) => h('button', { type: 'button', aria: { label: t(`Option ${key}`, `선택지 ${key}`) } }, key))
  const sync = () => buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(draft.choices.includes(options[index]!.key))))
  sync()
  // The description may hold links, so it sits beside the button, not in it; pressing it picks too.
  const rows = options.map(({ key, text, recommended }, index) => {
    const button = buttons[index]!
    button.onclick = () => {
      const on = draft.choices.includes(key)
      const others = several ? draft.choices.filter((other) => other !== key) : []
      draft.choices = on ? others : [...others, key]
      sync()
      change()
    }
    const words = markdown(id, text, {}, 'md small')
    words.onclick = (event) => {
      if (!(event.target as Element).closest('button') && !getSelection()?.toString()) button.click()
    }
    return h('div', { className: 'option' }, button, words, recommended && h('span', { className: 'tag', css: { '--h': '150' } }, t('Recommended', '추천')))
  })
  return { node: h('div', { className: 'options', role: 'group', aria: { label: several ? t('Options, choose any number', '선택지, 여러 개 선택') : t('Options, choose one', '선택지, 하나 선택') } }, ...rows), sync }
}

function writer(id: string, draft: Draft, label: string, change: () => void) {
  const text = h('textarea', { value: draft.text, aria: { label }, placeholder: t(label, `${label}을 쓰세요`) })
  const preview = h('div', { className: 'preview', hidden: true })
  const show = (on: boolean) => {
    if (on) preview.replaceChildren(text.value.trim() ? markdown(id, text.value, { breaks: true }) : h('span', { className: 'muted' }, t('Nothing written yet.', '아직 쓴 내용이 없습니다.')))
    preview.hidden = !on
    text.hidden = on
    write.setAttribute('aria-pressed', String(!on))
    look.setAttribute('aria-pressed', String(on))
    if (!on) text.focus()
  }
  const write = h('button', { type: 'button', aria: { pressed: 'true' }, onclick: () => show(false) }, t('Write', '쓰기'))
  const look = h('button', { type: 'button', aria: { pressed: 'false' }, onclick: () => show(true) }, t('Preview', '미리보기'))
  text.oninput = () => {
    draft.text = text.value
    change()
  }
  const clear = () => {
    draft.text = text.value = ''
    if (!preview.hidden) show(false)
  }
  return { nodes: [h('div', { className: 'modes', role: 'group', aria: { label: t('Input mode', '입력 방식') } }, write, look, h('span', { className: 'muted' }, t('Markdown works here', 'Markdown을 쓸 수 있습니다'))), text, preview], clear }
}

/** Saves an answer; what it was made from is cleared only once it is on disk. */
async function submit(saving: Promise<unknown>, done: () => void): Promise<void> {
  try {
    await saving
    done()
  } catch (error) {
    toast(t(`Not saved. What you wrote is still here. ${reason(error)}`, `저장하지 못했습니다. 쓴 내용은 그대로 있습니다. ${reason(error)}`))
    board!.rev = ''
  }
  await refresh()
}

const hint = (form: Asked['form']) =>
  ({ one: t('Choose one', '하나만 고르세요'), many: t('Choose any number', '여러 개 고를 수 있습니다'), text: t('Write your answer', '직접 써 주세요') })[form]

const picked = (entry: SavedEntry, options: Option[]) =>
  options.filter(({ key }) => (entry.meta.choice ?? '').split(', ').includes(key)).map(({ key }) => key)

/** A question's draft, which starts from the answer being changed, if any. */
function questionDraft({ id, entries }: Doc, { name, hash, answer, options }: Asked) {
  const current = entries.find((entry) => entry.id === answer)
  return { current, ...draftOf(id, name, hash, current ? { choices: picked(current, options), text: current.text } : {}) }
}

/** The questions still to be sent: the ones decided, and how many are not. */
function decided(current: Doc) {
  const waiting = current.blocks
    .flatMap((block) => ('question' in block && (!block.question.answer || reopened.has(block.question.name)) ? [block.question] : []))
    .map((question) => ({ question, ...questionDraft(current, question) }))
  const ready = waiting.filter(({ question, current: saved, draft, changed }) =>
    !changed && (draft.choices.length > 0 || draft.text.trim() !== '') &&
    // Opened again but left as it was: nothing to send.
    (!saved || draft.text !== saved.text || [...draft.choices].sort().join() !== picked(saved, question.options).sort().join()))
  return { waiting, ready, undecided: waiting.filter((one) => !one.current && !ready.includes(one)).length }
}

/** With several questions open, one button that sends every answer made so far together. */
function renderAll(current: Doc): void {
  const { waiting, ready, undecided } = decided(current)
  part(shown!.all, [waiting.length > 1, ready.length, undecided], () => {
    if (waiting.length < 2) {
      return []
    }
    const send = h('button', { className: 'primary', type: 'button', disabled: ready.length === 0, onclick: () => {
      send.disabled = true
      const now = decided(doc!).ready // The document may have changed since this was drawn.
      const answers = now.map(({ question: { name, hash }, draft: { choices, text } }) => ({ question: name, hash, choices, text }))
      void submit(request('answer.all', { workspaceId: board!.place.id, id: current.id, answers }), () => {
        for (const { question, drop } of now) {
          drop()
          reopened.delete(question.name)
        }
      }).then(() => (send.disabled = false))
    } }, ready.length ? t(`Send ${count(ready.length, 'answer')}`, `답 ${ready.length}개 보내기`) : t('Send answers together', '한번에 보내기'))
    return [h('div', { className: 'all', role: 'group', aria: { label: t('Send answers together', '한번에 보내기') } },
      h('span', { className: 'muted' }, undecided ? t(`${count(undecided, 'question')} not decided yet`, `아직 정하지 않은 질문 ${undecided}개`) : t('Every question is decided', '모든 질문을 정했습니다')),
      send)]
  })
}

function questionBox(asking: Doc, question: Asked, answer: SavedEntry | null, text: (source: string) => HTMLElement): HTMLElement {
  const { id, entries } = asking
  const { name, form, hash, options, errors, before, after } = question
  const box = (...children: Child[]) =>
    h('section', { className: answer ? 'question answered' : 'question', aria: { label: t(`Question: ${name}`, `질문: ${name}`) } },
      h('div', { className: 'ask' }, h('h2', {}, markdown(id, name, {}, 'inline')), h('span', { className: answer ? 'ok' : 'muted' }, answer ? t('✓ Answered', '✓ 답함') : hint(form))),
      errors.length > 0 && h('div', { className: 'problems' }, t('The question has format errors. You can still write your own answer.', '질문 형식 오류. 고르기 대신 직접 답할 수 있습니다.'), h('ul', {}, ...errors.map((error) => h('li', {}, error)))),
      before.trim() !== '' && text(before),
      ...children)
  const rest = after.trim() !== '' && text(after)

  if (answer) {
    const keys = picked(answer, options)
    return box(
      options.length > 0 && h('div', { className: 'options' }, ...options.map(({ key, text: words, recommended }) =>
        h('div', { className: keys.includes(key) ? 'option picked' : 'option passed' },
          h('span', { className: 'key' }, keys.includes(key) ? `✓ ${key}` : key), markdown(id, words, {}, 'md small'),
          recommended && h('span', { className: 'tag', css: { '--h': '150' } }, t('Recommended', '추천'))))),
      rest,
      answer.text !== '' && h('div', { className: 'said' }, h('div', { className: 'muted' }, keys.length ? t('Your note', '덧붙인 말') : t('Your answer', '직접 쓴 답')), markdown(id, answer.text, { breaks: true })),
      h('div', { className: 'states' }, h('span', { className: 'ok' }, t('✓ Saved', '✓ 저장됨')), ...deliveryState(answer, id),
        h('button', { type: 'button', onclick: () => { reopened.add(name); render() } }, t('Change answer', '답 바꾸기'))))
  }

  const { current, draft, changed, keep, drop } = questionDraft(asking, question)
  const outdated = current ? undefined : entries.findLast(({ meta }) => meta.question === name)
  const update = () => {
    send.disabled = draft.choices.length === 0 && !draft.text.trim()
  }
  const change = () => {
    keep()
    update()
    if (doc?.id === id) renderAll(doc)
  }
  const send = h('button', { className: 'primary', type: 'button', onclick: () => {
    send.disabled = true
    void submit(request('answer.add', { workspaceId: board!.place.id, id, kind: 'decision', choices: draft.choices, text: draft.text, hash, question: name }), () => {
      drop()
      reopened.delete(name)
    }).then(update)
  } }, current ? t('Send new answer', '바꾼 답 보내기') : t('Send answer', '답 보내기'))
  const list = options.length > 0 && choiceList(id, options, form === 'many', draft, change)
  const { nodes } = writer(id, draft, list ? t('A note, or your own answer', '덧붙일 말이나 직접 쓴 답') : t('Your answer', '답'), change)
  update()
  return box(
    outdated && h('div', { className: 'states' }, h('span', { className: 'bad' }, t('The question changed after you answered. Please answer again.', '답한 뒤에 질문이 바뀌었습니다. 다시 답해 주세요.')), h('span', { className: 'muted' }, t('Earlier answer:', '이전 답:')), markdown(id, chosen(outdated.meta), {}, 'inline')),
    !outdated && changed && h('p', { className: 'bad' }, t('The question changed, so your choice was cleared. Please look again.', '질문이 바뀌어 고른 선택지를 풀었습니다. 다시 확인해 주세요.')),
    list && list.node,
    rest,
    ...(list ? [h('details', { open: draft.text !== '' }, h('summary', {}, t('Add a note or write your own answer', '덧붙이거나 직접 답하기')), ...nodes)] : nodes),
    h('div', { className: 'actions' }, send,
      current && h('button', { type: 'button', onclick: () => { drop(); reopened.delete(name); render() } }, t('Cancel', '취소'))))
}

/** Comments on any document, and the one question of a U document written as "## Options". */
function answerForm({ id, body, hash, errors, blocks }: Doc): Child[] {
  const asks = id.startsWith('U') && blocks.length === 0
  const listed = parseOptions(body)
  const options = asks ? listed : []
  const { draft, changed, keep } = draftOf(id, '', hash)
  const update = () => {
    decide.disabled = draft.choices.length === 0 && !draft.text.trim()
    comment.disabled = !draft.text.trim()
  }
  const change = () => {
    keep()
    update()
  }
  const send = (kind: 'decision' | 'comment') => {
    const sent = draft.text
    decide.disabled = comment.disabled = true
    void submit(request('answer.add', { workspaceId: board!.place.id, id, kind, choices: kind === 'decision' ? draft.choices : [], text: sent, hash }), () => {
      // What was typed meanwhile stays.
      if (draft.text === sent) clear()
      if (kind === 'decision') draft.choices = []
      list.sync()
      keep()
    }).then(update)
  }
  const decide = h('button', { className: 'primary', type: 'button', onclick: () => send('decision') }, t('Send decision', '결정 보내기'))
  const comment = h('button', { className: asks ? '' : 'primary', type: 'button', onclick: () => send('comment') }, t('Send comment', '의견 보내기'))
  const list = choiceList(id, options, false, draft, change)
  const { nodes, clear } = writer(id, draft, asks ? t('Your own answer, or a note', '직접 답하거나 덧붙일 말') : t('Your comment', '의견'), change)
  update()
  return [
    h('section', { className: 'panel' },
      h('h2', {}, asks ? t('Your decision', '내 결정') : t('Leave a comment', '의견 남기기')),
      changed && h('p', { className: 'bad' }, t('The question changed, so your choice was cleared. Please look again.', '질문이 바뀌어 고른 선택지를 풀었습니다. 다시 확인해 주세요.')),
      !asks && listed.length > 0 && h('p', { className: 'muted' }, t('The "## Options" in this document cannot be pressed. The agent has to end the question heading with an answer form such as [choose one].', '이 문서의 "## 선택지"는 누를 수 없습니다. 에이전트가 질문 제목 끝에 [하나 선택]처럼 답 형식을 적어야 합니다.')),
      asks && options.length === 0 && h('p', { className: 'muted' }, errors.length ? t('The options may be missing because of format errors in the document.', '문서 형식 오류로 선택지를 읽지 못했을 수 있습니다.') : t('This question has no options. Please write your answer.', '선택지가 없는 질문입니다. 직접 답해 주세요.')),
      options.length > 0 && list.node,
      ...nodes,
      h('div', { className: 'actions' }, ...(asks ? [decide, comment] : [comment])))
  ]
}

function deliveryState(entry: SavedEntry, id: string): Child[] {
  const { delivery } = entry
  const retry = h('button', { type: 'button', onclick: async () => {
    retry.disabled = true
    await request('answer.retry', { workspaceId: board!.place.id, id, entryId: entry.id }).catch((error) => toast(reason(error)))
    await refresh()
  } }, t('Send again', '다시 보내기'))
  switch (delivery?.state) {
    case 'sent':
      return [h('span', { className: 'ok', title: t('Orca accepted the message for the orchestrator', 'Orca가 오케스트레이터에게 갈 메시지를 접수했습니다') }, t('✓ Delivered', '✓ 전달됨'))]
    case 'sending':
      return [h('span', { className: 'muted' }, t('Delivering…', '전달 중…'))]
    case 'failed':
      return [h('span', { className: 'bad' }, t(`✗ Not delivered: ${delivery.error}`, `✗ 전달 실패: ${delivery.error}`)), retry]
    case 'unknown': {
      const why = delivery.error ?? t('the plugin restarted while sending.', '보내는 중에 플러그인이 다시 시작됐습니다.')
      return [h('span', { className: 'bad' }, t(`Delivery not confirmed: ${why}`, `전달됐는지 확인하지 못했습니다: ${why}`)), retry]
    }
    default:
      return [h('span', { className: 'muted' }, t('No delivery record, so it is unknown whether this was delivered', '전달 기록이 없어 전달됐는지 알 수 없습니다')), retry]
  }
}

/** The choices as they read when they were made. */
const chosen = (meta: SavedEntry['meta']) =>
  (meta.choice ?? '').split(', ').map((key) => (meta[`choice ${key}`] ? `${key}. ${meta[`choice ${key}`]}` : key)).join(' / ')

function history({ id, entries, fields, hash, blocks }: Doc): Child[] {
  if (entries.length === 0) {
    return []
  }
  const decision = blocks.length ? undefined : entries.findLast((entry) => entry.kind === 'decision' && !entry.meta.question)
  const valid = new Set(blocks.flatMap((block) => ('question' in block ? [block.question.answer] : [])))
  const label = ({ kind, meta }: SavedEntry) => (kind === 'decision' ? `${meta.question ?? t('Decision', '결정')}: ${chosen(meta)}` : t('Comment', '의견'))
  const time = (at: string) => new Date(at).toLocaleString(t('en-US', 'ko-KR'), { dateStyle: 'medium', timeStyle: 'short' })
  const rows = entries.toReversed().map((entry) => {
    if (entry.kind === 'change') {
      const { property: key = '', from = '', to = '' } = entry.meta
      const last = entries.findLast((other) => other.kind === 'change' && other.meta.property === key) === entry
      const now = fields[key] ?? ''
      return h('div', { className: 'entry states' },
        h('span', { className: 'muted' }, time(entry.at)), `${key}: ${from || t('(none)', '(없음)')} → ${to || t('(none)', '(없음)')}`,
        ...(last && now !== to
          ? [h('span', { className: 'muted' }, t(`Now ${now || '(none)'}`, `지금 값은 ${now || '(없음)'}`)), h('button', { type: 'button', onclick: () => void setField(id, key as EditableKey, now, to) }, t('Apply again', '다시 적용'))]
          : []))
    }
    return h('div', { className: 'entry' },
      h('div', { className: 'states' },
        h('b', {}, markdown(id, label(entry), {}, 'inline')),
        (entry === decision || valid.has(entry.id)) && h('span', { className: 'tag', css: { '--h': '150' } }, t('Current answer', '유효한 답')),
        entry.meta.question && !valid.has(entry.id) && h('span', { className: 'tag', css: { '--h': '0' } }, t('Earlier answer', '이전 답')),
        h('span', { className: 'muted' }, time(entry.at))),
      entry.text !== '' && markdown(id, entry.text, { breaks: true }),
      entry === decision && entry.meta.document !== hash && h('div', { className: 'bad' }, t('The question changed after this decision.', '이 결정 뒤에 질문이 바뀌었습니다.')),
      h('div', { className: 'states' }, h('span', { className: 'ok' }, t('✓ Saved', '✓ 저장됨')), ...deliveryState(entry, id)))
  })
  return [h('section', { className: 'panel' }, h('h2', {}, t('Your history', '내 기록')), ...rows)]
}

// The file only says "open the board here"; its content is never used or changed. Orca's language
// is known once the document has arrived.
void orca.document!.get().catch(() => {}).then(() => {
  setLang(orca.locale)
  document.documentElement.lang = t('en', 'ko')
  view.replaceChildren(center(t('Loading…', '불러오는 중…')))
  void refresh()
  setInterval(() => {
    if (!document.hidden && !dragging) {
      void refresh()
    }
  }, POLL_MS)
})
