import '../src/protocol'
import { parseMarkdown, type Node as Md } from '../src/markdown'
import type { Asked, Board, Doc, SavedEntry, Summary } from '../src/protocol'
import { STATUSES, parentOf, parseOptions, parseTags, type EditableKey, type Option } from '../src/tasks'
import { css } from './style'
import { drawImage, drawVisual } from './media'
import { STATUS_LABEL, byId, columns, statusOf, type Column, type Filters } from './view'

type Loaded = Extract<Board, { unchanged: false }>
type Child = globalThis.Node | string | null | false | undefined

const POLL_MS = 1500

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { data?: Record<string, string>; aria?: Record<string, string>; css?: Record<string, string> } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const { data, aria, css: vars, ...rest } = props as any
  const node = Object.assign(document.createElement(tag), rest)
  for (const [key, value] of Object.entries(data ?? {})) node.dataset[key] = value as string
  for (const [key, value] of Object.entries(aria ?? {})) node.setAttribute(`aria-${key}`, value as string)
  for (const [key, value] of Object.entries(vars ?? {})) node.style.setProperty(key, value as string)
  node.append(...children.filter((child): child is globalThis.Node | string => !!child))
  return node
}

const saved = <T>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '') as T
  } catch {
    return fallback
  }
}
const save = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value))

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
document.documentElement.lang = 'ko'
document.head.append(h('style', { textContent: css }))
document.body.append(h('div', { id: 'app' }, bar, view), live)

let toastTimer = 0
function toast(message: string): void {
  live.textContent = message
  live.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (live.hidden = true), 7000) as unknown as number
}
const reason = (error: unknown) => (error as Error).message || '알 수 없는 오류입니다.'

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
    const next = await orca.plugin.request('board.load', {
      ...(board ? { workspaceId: board.place.id, rev: board.rev } : {}),
      all
    })
    while (!next.unchanged && next.tasks.length < next.total) {
      const { tasks } = await orca.plugin.request('board.more', { rev: next.rev, from: next.tasks.length })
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
      view.replaceChildren(center('보드를 불러오지 못했습니다', h('p', { className: 'muted' }, loadError), h('p', { className: 'muted' }, '자동으로 다시 시도합니다.')))
    } else if (first) {
      toast(`새로고침 실패: ${loadError}`)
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
  const next = await orca.plugin.request('doc.get', { workspaceId: board.place.id, id })
  if (docId === id) {
    doc = next
  }
}

setInterval(() => {
  if (!document.hidden && !dragging) {
    void refresh()
  }
}, POLL_MS)

async function open(id: string | null): Promise<void> {
  const from = docId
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
    await orca.plugin.request('field.set', { workspaceId: board.place.id, id, key, from, to })
  } catch (error) {
    toast(`${id} ${key}을(를) "${to}"(으)로 바꾸지 못했습니다. ${reason(error)}`)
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
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko', { numeric: true }))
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
  const any = (values: string[]) => [['', '전체'], ...values.map((value) => [value, value])] as [string, string][]
  const pick = (name: keyof Filters) => (value: string) => {
    filters[name] = value
    render()
  }
  bar.replaceChildren(
    h('h1', {}, `${project} 작업 보드`),
    picker('묶기', group, [['status', '상태별'], ['parent', '큰 작업별']], (value) => {
      group = value as typeof group
      save('group', group)
      render()
    }),
    picker('태그', filters.tag, any(tags), pick('tag')),
    picker('담당', filters.agent, any(agents), pick('agent')),
    picker('큰 작업', filters.parent, any(parents), pick('parent')),
    h('span', { className: 'grow' }),
    picker('보드 위치', place.id, places.map(({ id, label }) => [id, label]), async (workspaceId) => {
      board = { ...board!, place: { id: workspaceId, label: '' }, rev: '' }
      await orca.plugin.request('place.set', { workspaceId }).catch((error) => toast(reason(error)))
      void refresh()
    })
  )
}

const hue = (tag: string) => [...tag].reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) % 360, 7)
const tagList = (tags: string[]) =>
  h('span', { className: 'tags' }, ...tags.map((tag) => h('span', { className: 'tag', css: { '--h': String(hue(tag)) } }, tag)))

function warning(task: Summary): string {
  if (task.error) return `형식 오류: ${task.error}`
  if (task.undelivered === 'sending') return ''
  if (task.undelivered === 'unknown') return '저장된 답이 전달됐는지 확인하지 못했습니다'
  return task.undelivered ? '저장된 답이 전달되지 않았습니다' : ''
}

function card(task: Summary): HTMLElement {
  const tags = parseTags(task.fields.tags ?? '')
  const warn = warning(task)
  const node = h(
    'button',
    { className: 'card', type: 'button', data: { id: task.id } },
    h('span', { className: 'top' }, h('span', {}, task.id), h('span', {}, task.fields.agent ?? '')),
    h('div', { className: 'title' }, task.fields.title || '(제목 없음)'),
    group === 'parent' && h('div', { className: 'muted' }, STATUS_LABEL[statusOf(task)]!),
    tags.length > 0 && tagList(tags),
    task.open > 0 && !task.id.startsWith('U') && h('div', { className: 'asks' }, `답할 질문 ${task.open}개`),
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
      h('summary', {}, `읽지 못한 파일 ${problems.length}개`),
      h('ul', {}, ...problems.map(({ path, reason: why }) => h('li', {}, `${path}: ${why}`))))
  )
}

/** Cards drawn per column at first; a column of thousands takes seconds to lay out. */
const CARDS = 50
const wanted: Record<string, number> = {}

function lane(column: Column): HTMLElement {
  const { key, label, color, drop, tasks } = column
  const limit = wanted[key] ?? CARDS
  const rest = tasks.length - limit
  return h('section', { className: 'column', data: { drop: drop && group === 'status' ? key : '' }, aria: { label } },
    h('h2', {}, h('span', { className: 'dot', css: { '--c': color } }), label, h('span', { className: 'muted' }, String(tasks.length))),
    ...tasks.slice(0, limit).map(card),
    rest > 0 && h('button', { type: 'button', className: 'more', onclick: () => { wanted[key] = limit + CARDS * 4; render() } }, `${rest}개 더 보기`))
}

function oldBox(): Child {
  const { old } = board!
  const toggle = (on: boolean) => () => {
    all = on
    board!.rev = ''
    void refresh()
  }
  if (all) {
    return h('div', { className: 'old' }, '오래된 작업까지 모두 불러왔습니다.', h('button', { type: 'button', onclick: toggle(false) }, '다시 빼기'))
  }
  return (
    old.length > 0 &&
    h('div', { className: 'old' }, `끝난 뒤 30일 넘게 바뀌지 않은 작업 ${old.length}개는 불러오지 않았습니다.`, h('button', { type: 'button', onclick: toggle(true) }, '불러오기'))
  )
}

function renderBoard(): void {
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.id
  const [x, y] = [view.scrollLeft, view.scrollTop]
  const { tasks, dir, exists: found } = board!
  if (tasks.length === 0) {
    view.replaceChildren(
      ...[
        problemBox(),
        oldBox(),
        center(
          found ? (board!.old.length ? '진행 중인 작업이 없습니다' : '아직 작업 문서가 없습니다') : 'tasks 폴더가 없습니다',
          h('p', { className: 'muted' }, '에이전트가 ', h('code', {}, `${dir}/T1/T1.md`), ' 같은 파일을 만들면 여기에 바로 나타납니다.')
        )
      ].filter((node): node is HTMLElement => !!node)
    )
    return
  }
  const lanes = columns(tasks, group, filters)
  const empty = lanes.every(({ tasks: inside }) => inside.length === 0)
  view.replaceChildren(
    ...[
      problemBox(),
      oldBox(),
      empty
        ? center('조건에 맞는 작업이 없습니다', h('button', { onclick: () => { filters = { tag: '', agent: '', parent: '' }; render() } }, '필터 지우기'))
        : h('div', { className: 'board' }, ...lanes.map(lane))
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

type Parts = { id: string; props: HTMLElement; body: HTMLElement; form: HTMLElement; history: HTMLElement; keys: Map<HTMLElement, string> }
let shown: Parts | null = null
/** Answered questions the owner is answering again. */
const reopened = new Set<string>()

function renderDoc(id: string): void {
  if (!doc) {
    shown = null
    barKey = ''
    bar.replaceChildren(back())
    view.replaceChildren(center(`${id} 문서가 없습니다`, h('p', { className: 'muted' }, '지워졌거나 아직 만들어지지 않았습니다.')))
    return
  }
  if (shown?.id !== id) {
    const part = () => h('div')
    shown = { id, props: part(), body: part(), form: part(), history: part(), keys: new Map() }
    reopened.clear()
    barKey = ''
    bar.replaceChildren(back())
    view.replaceChildren(h('article', { className: 'doc' }, shown.props, shown.body, shown.form, shown.history))
  }
  const current = doc
  part(shown.props, [current.fields, current.errors, current.open, board!.tasks.filter((task) => parentOf(task.id) === parentOf(id)).map((task) => [task.id, task.fields.title])], () => properties(current))
  part(shown.form, [current.hash, current.errors.length > 0, current.blocks.length], () => answerForm(current))
  part(shown.history, [current.entries, current.fields, current.blocks], () => history(current))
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

const back = () => h('button', { onclick: () => void open(null) }, '← 보드')
window.addEventListener('keydown', (event) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')
  if (event.key === 'Escape' && docId && !typing && !event.isComposing) {
    void open(null)
  }
})

function taskLink(id: string, ...children: Child[]): HTMLElement {
  return exists(id)
    ? h('button', { className: 'link', type: 'button', onclick: () => void open(id) }, ...children)
    : h('span', { title: `${id} 문서가 없습니다` }, ...children)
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
    state = STATUS_LABEL[doc!.open > 0 ? 'waiting' : 'done']
  } else {
    const known = (STATUSES as readonly string[]).includes(status)
    const select = h('select', { aria: { label: '상태' } },
      !known && h('option', { value: status }, status ? `${status} (없는 상태)` : '(비어 있음)'),
      ...STATUSES.map((key) => h('option', { value: key }, STATUS_LABEL[key]!)))
    select.value = status
    select.onchange = () => void setField(id, 'status', status, select.value)
    state = select
  }
  return [
    field('title', '제목', 'title'),
    errors.length > 0 && h('div', { className: 'problems' }, '형식 오류', h('ul', {}, ...errors.map((error) => h('li', {}, error)))),
    h('div', { className: 'props' },
      h('span', {}, 'ID'), h('span', {}, id),
      h('span', {}, '상태'), h('span', {}, state),
      h('span', {}, '담당'), field('agent', '담당 에이전트'),
      h('span', {}, '태그'), h('span', {}, field('tags', '태그, 쉼표로 구분'), tagList(parseTags(fields.tags ?? ''))),
      h('span', {}, '큰 작업'), h('span', {}, id === parent ? '이 문서' : taskLink(parent, parent)),
      ...(siblings.length
        ? [h('span', {}, id === parent ? '하위 작업' : '같은 묶음'), h('span', { className: 'states' }, ...siblings.map((task) => taskLink(task.id, `${task.id} ${task.fields.title ?? ''}`)))]
        : []))
  ]
}

type Spot = { id: string; pages: number }

function draw(node: Md, at: Spot): globalThis.Node {
  if (typeof node === 'string') return document.createTextNode(node)
  if ('check' in node) return h('input', { type: 'checkbox', checked: node.check, disabled: true, aria: { label: node.check ? '끝남' : '안 끝남' } })
  if ('image' in node) {
    return 'url' in node
      ? h('span', { className: 'media-note' }, `웹 이미지: ${node.image || '설명 없음'} `, webLink(node.url!, node.url!))
      : drawImage(node.image, node.file, (path) => asset(at.id, path))
  }
  if ('visual' in node) {
    if (++at.pages > MAX_PAGES) {
      return h('div', { className: 'media-note' }, `HTML 화면은 한 문서에 ${MAX_PAGES}개까지 보여 줍니다.`)
    }
    const { visual, title } = node
    return drawVisual(title || ('file' in visual ? visual.file : 'HTML'), 'html' in visual ? visual.html : asset(at.id, visual.file).then((blob) => {
      if (blob.type !== 'text/html') throw new Error('.html 파일이 아닙니다.')
      return blob.text()
    }), 'file' in visual ? visual.file : '')
  }
  const children = node.children.map((child) => draw(child, at))
  if ('task' in node) return taskLink(node.task, ...children)
  if ('url' in node) return webLink(node.url, ...children)
  if ('dead' in node) return h('span', { className: 'dead', title: `여기서는 열 수 없는 링크: ${node.dead}` }, ...children)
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
    const piece = await orca.plugin.request('asset.get', { workspaceId, id, path, offset })
    if (stamp && piece.stamp !== stamp) throw new Error('읽는 사이 파일이 바뀌었습니다.')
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
  raw !== '' && h('details', {}, h('summary', {}, '파일 원문'), h('div', { className: 'md' }, h('pre', {}, raw)))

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
  const buttons = options.map(({ key }) => h('button', { type: 'button', aria: { label: `선택지 ${key}` } }, key))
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
    return h('div', { className: 'option' }, button, words, recommended && h('span', { className: 'tag', css: { '--h': '150' } }, '추천'))
  })
  return { node: h('div', { className: 'options', role: 'group', aria: { label: several ? '선택지, 여러 개 선택' : '선택지, 하나 선택' } }, ...rows), sync }
}

function writer(id: string, draft: Draft, label: string, change: () => void) {
  const text = h('textarea', { value: draft.text, aria: { label }, placeholder: `${label}을 쓰세요` })
  const preview = h('div', { className: 'preview', hidden: true })
  const show = (on: boolean) => {
    if (on) preview.replaceChildren(text.value.trim() ? markdown(id, text.value, { breaks: true }) : h('span', { className: 'muted' }, '아직 쓴 내용이 없습니다.'))
    preview.hidden = !on
    text.hidden = on
    write.setAttribute('aria-pressed', String(!on))
    look.setAttribute('aria-pressed', String(on))
    if (!on) text.focus()
  }
  const write = h('button', { type: 'button', aria: { pressed: 'true' }, onclick: () => show(false) }, '쓰기')
  const look = h('button', { type: 'button', aria: { pressed: 'false' }, onclick: () => show(true) }, '미리보기')
  text.oninput = () => {
    draft.text = text.value
    change()
  }
  const clear = () => {
    draft.text = text.value = ''
    if (!preview.hidden) show(false)
  }
  return { nodes: [h('div', { className: 'modes', role: 'group', aria: { label: '입력 방식' } }, write, look, h('span', { className: 'muted' }, 'Markdown을 쓸 수 있습니다')), text, preview], clear }
}

/** Saves an answer; what it was made from is cleared only once it is on disk. */
async function submit(input: { id: string; kind: '결정' | '의견'; choices: string[]; text: string; hash: string; question?: string }, done: () => void): Promise<void> {
  try {
    await orca.plugin.request('answer.add', { workspaceId: board!.place.id, ...input })
    done()
  } catch (error) {
    toast(`저장하지 못했습니다. 쓴 내용은 그대로 있습니다. ${reason(error)}`)
    board!.rev = ''
  }
  await refresh()
}

const HINT = { '하나 선택': '하나만 고르세요', '여러 개 선택': '여러 개 고를 수 있습니다', '직접 답': '직접 써 주세요' }

function questionBox({ id, entries }: Doc, question: Asked, answer: SavedEntry | null, text: (source: string) => HTMLElement): HTMLElement {
  const { name, form, hash, options, errors, before, after } = question
  const box = (...children: Child[]) =>
    h('section', { className: answer ? 'question answered' : 'question', aria: { label: `질문: ${name}` } },
      h('div', { className: 'ask' }, h('h2', {}, markdown(id, name, {}, 'inline')), h('span', { className: answer ? 'ok' : 'muted' }, answer ? '✓ 답함' : HINT[form])),
      errors.length > 0 && h('div', { className: 'problems' }, '질문 형식 오류. 고르기 대신 직접 답할 수 있습니다.', h('ul', {}, ...errors.map((error) => h('li', {}, error)))),
      before.trim() !== '' && text(before),
      ...children)
  const rest = after.trim() !== '' && text(after)
  const picked = (entry: SavedEntry) => options.filter(({ key }) => (entry.meta['선택'] ?? '').split(', ').includes(key)).map(({ key }) => key)

  if (answer) {
    const keys = picked(answer)
    return box(
      options.length > 0 && h('div', { className: 'options' }, ...options.map(({ key, text: words, recommended }) =>
        h('div', { className: keys.includes(key) ? 'option picked' : 'option passed' },
          h('span', { className: 'key' }, keys.includes(key) ? `✓ ${key}` : key), markdown(id, words, {}, 'md small'),
          recommended && h('span', { className: 'tag', css: { '--h': '150' } }, '추천')))),
      rest,
      answer.text !== '' && h('div', { className: 'said' }, h('div', { className: 'muted' }, keys.length ? '덧붙인 말' : '직접 쓴 답'), markdown(id, answer.text, { breaks: true })),
      h('div', { className: 'states' }, h('span', { className: 'ok' }, '✓ 저장됨'), ...deliveryState(answer, id),
        h('button', { type: 'button', onclick: () => { reopened.add(name); render() } }, '답 바꾸기')))
  }

  const current = entries.find((entry) => entry.id === question.answer)
  const outdated = current ? undefined : entries.findLast(({ meta }) => meta['질문'] === name)
  const { draft, changed, keep, drop } = draftOf(id, name, hash, current ? { choices: picked(current), text: current.text } : {})
  const update = () => {
    send.disabled = draft.choices.length === 0 && !draft.text.trim()
  }
  const change = () => {
    keep()
    update()
  }
  const send = h('button', { className: 'primary', type: 'button', onclick: () => {
    send.disabled = true
    void submit({ id, kind: '결정', choices: draft.choices, text: draft.text, hash, question: name }, () => {
      drop()
      reopened.delete(name)
    }).then(update)
  } }, current ? '바꾼 답 보내기' : '답 보내기')
  const list = options.length > 0 && choiceList(id, options, form === '여러 개 선택', draft, change)
  const { nodes } = writer(id, draft, list ? '덧붙일 말이나 직접 쓴 답' : '답', change)
  update()
  return box(
    outdated && h('div', { className: 'states' }, h('span', { className: 'bad' }, '답한 뒤에 질문이 바뀌었습니다. 다시 답해 주세요.'), h('span', { className: 'muted' }, '이전 답:'), markdown(id, chosen(outdated.meta), {}, 'inline')),
    !outdated && changed && h('p', { className: 'bad' }, '질문이 바뀌어 고른 선택지를 풀었습니다. 다시 확인해 주세요.'),
    list && list.node,
    rest,
    ...(list ? [h('details', { open: draft.text !== '' }, h('summary', {}, '덧붙이거나 직접 답하기'), ...nodes)] : nodes),
    h('div', { className: 'actions' }, send,
      current && h('button', { type: 'button', onclick: () => { drop(); reopened.delete(name); render() } }, '취소')))
}

/** Comments on any document, and the one question of a U document written as "## 선택지". */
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
  const send = (kind: '결정' | '의견') => {
    const sent = draft.text
    decide.disabled = comment.disabled = true
    void submit({ id, kind, choices: kind === '결정' ? draft.choices : [], text: sent, hash }, () => {
      // What was typed meanwhile stays.
      if (draft.text === sent) clear()
      if (kind === '결정') draft.choices = []
      list.sync()
      keep()
    }).then(update)
  }
  const decide = h('button', { className: 'primary', type: 'button', onclick: () => send('결정') }, '결정 보내기')
  const comment = h('button', { className: asks ? '' : 'primary', type: 'button', onclick: () => send('의견') }, '의견 보내기')
  const list = choiceList(id, options, false, draft, change)
  const { nodes, clear } = writer(id, draft, asks ? '직접 답하거나 덧붙일 말' : '의견', change)
  update()
  return [
    h('section', { className: 'panel' },
      h('h2', {}, asks ? '내 결정' : '의견 남기기'),
      changed && h('p', { className: 'bad' }, '질문이 바뀌어 고른 선택지를 풀었습니다. 다시 확인해 주세요.'),
      !asks && listed.length > 0 && h('p', { className: 'muted' }, '이 문서의 "## 선택지"는 누를 수 없습니다. 에이전트가 질문 제목 끝에 [하나 선택]처럼 답 형식을 적어야 합니다.'),
      asks && options.length === 0 && h('p', { className: 'muted' }, errors.length ? '문서 형식 오류로 선택지를 읽지 못했을 수 있습니다.' : '선택지가 없는 질문입니다. 직접 답해 주세요.'),
      options.length > 0 && list.node,
      ...nodes,
      h('div', { className: 'actions' }, ...(asks ? [decide, comment] : [comment])))
  ]
}

function deliveryState(entry: SavedEntry, id: string): Child[] {
  const { delivery } = entry
  const retry = h('button', { type: 'button', onclick: async () => {
    retry.disabled = true
    await orca.plugin.request('answer.retry', { workspaceId: board!.place.id, id, entryId: entry.id }).catch((error) => toast(reason(error)))
    await refresh()
  } }, '다시 보내기')
  switch (delivery?.state) {
    case 'sent':
      return [h('span', { className: 'ok', title: 'Orca가 오케스트레이터에게 갈 메시지를 접수했습니다' }, '✓ 전달됨')]
    case 'sending':
      return [h('span', { className: 'muted' }, '전달 중…')]
    case 'failed':
      return [h('span', { className: 'bad' }, `✗ 전달 실패: ${delivery.error}`), retry]
    case 'unknown':
      return [h('span', { className: 'bad' }, `전달됐는지 확인하지 못했습니다: ${delivery.error}`), retry]
    default:
      return [h('span', { className: 'muted' }, '전달 기록이 없어 전달됐는지 알 수 없습니다'), retry]
  }
}

/** The choices as they read when they were made. */
const chosen = (meta: SavedEntry['meta']) =>
  (meta['선택'] ?? '').split(', ').map((key) => (meta[`선택 ${key}`] ? `${key}. ${meta[`선택 ${key}`]}` : key)).join(' / ')

function history({ id, entries, fields, hash, blocks }: Doc): Child[] {
  if (entries.length === 0) {
    return []
  }
  const decision = blocks.length ? undefined : entries.findLast((entry) => entry.kind === '결정' && !entry.meta['질문'])
  const valid = new Set(blocks.flatMap((block) => ('question' in block ? [block.question.answer] : [])))
  const label = ({ kind, meta }: SavedEntry) => (kind === '결정' ? `${meta['질문'] ?? '결정'}: ${chosen(meta)}` : '의견')
  const time = (at: string) => new Date(at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
  const rows = entries.toReversed().map((entry) => {
    if (entry.kind === '변경') {
      const { 속성: key = '', 이전: from = '', 이후: to = '' } = entry.meta
      const last = entries.findLast((other) => other.kind === '변경' && other.meta['속성'] === key) === entry
      const now = fields[key] ?? ''
      return h('div', { className: 'entry states' },
        h('span', { className: 'muted' }, time(entry.at)), `${key}: ${from || '(없음)'} → ${to || '(없음)'}`,
        ...(last && now !== to
          ? [h('span', { className: 'muted' }, `지금 값은 ${now || '(없음)'}`), h('button', { type: 'button', onclick: () => void setField(id, key as EditableKey, now, to) }, '다시 적용')]
          : []))
    }
    return h('div', { className: 'entry' },
      h('div', { className: 'states' },
        h('b', {}, markdown(id, label(entry), {}, 'inline')),
        (entry === decision || valid.has(entry.id)) && h('span', { className: 'tag', css: { '--h': '150' } }, '유효한 답'),
        entry.meta['질문'] && !valid.has(entry.id) && h('span', { className: 'tag', css: { '--h': '0' } }, '이전 답'),
        h('span', { className: 'muted' }, time(entry.at))),
      entry.text !== '' && markdown(id, entry.text, { breaks: true }),
      entry === decision && entry.meta['문서'] !== hash && h('div', { className: 'bad' }, '이 결정 뒤에 질문이 바뀌었습니다.'),
      h('div', { className: 'states' }, h('span', { className: 'ok' }, '✓ 저장됨'), ...deliveryState(entry, id)))
  })
  return [h('section', { className: 'panel' }, h('h2', {}, '내 기록'), ...rows)]
}

view.replaceChildren(center('불러오는 중…'))
// The file only says "open the board here"; its content is never used or changed.
void orca.document?.get()
void refresh()
