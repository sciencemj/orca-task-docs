// The small menu that creates and changes columns, on the board itself.
import { COLORS, MAX_NAME, columnColor, columnName, sameText, type ColumnDef } from '../src/columns'
import { count, t } from '../src/lang'
import { h, type Child } from './dom'

export type Board = {
  /** The columns as they are now. */
  columns: () => ColumnDef[]
  /** Saves a new list made from the latest one; false when it was refused. */
  save: (edit: (columns: ColumnDef[]) => ColumnDef[]) => Promise<boolean>
  /** Cards whose file has this status. */
  cards: (status: string) => number
  /** Removes a column and, when `to` is given, writes `to` into the cards it had. */
  remove: (status: string, to: string) => Promise<void>
}

/** Puts `status` where `target` is. */
export function moved(columns: ColumnDef[], status: string, target: number): ColumnDef[] {
  const from = columns.findIndex((column) => column.status === status)
  if (from < 0 || target < 0 || target >= columns.length) {
    return columns
  }
  const next = [...columns]
  next.splice(target, 0, ...next.splice(from, 1))
  return next
}

/** The first colour no column has yet. */
const freeColor = (columns: ColumnDef[]) => {
  const used = new Set(columns.map((column) => columnColor(column).toLowerCase()))
  return COLORS.find((color) => !used.has(color)) ?? COLORS[columns.length % COLORS.length]!
}

let close: ((keep: boolean) => void) | null = null
/** `keep` saves a name that was typed but not entered; Escape does not. */
export const closeColumnMenu = (keep = true) => close?.(keep)

/** A box under `anchor` that goes away on Escape or a press outside it. */
function popover(anchor: HTMLElement, label: string): HTMLElement {
  closeColumnMenu()
  const box = h('div', { className: 'menu', role: 'dialog', aria: { label } })
  const stop = new AbortController()
  const options = { signal: stop.signal, capture: true }
  close = (keep) => {
    close = null
    stop.abort()
    // Left by hand, while it is still on the page: not every browser blurs a field that is removed.
    const field = document.activeElement
    if (!keep) {
      box.dataset.discard = 'yes'
    } else if (field instanceof HTMLInputElement && box.contains(field)) {
      field.blur()
    }
    box.dataset.discard = 'yes'
    box.remove()
  }
  window.addEventListener('pointerdown', (event) => !box.contains(event.target as Node) && closeColumnMenu(), options)
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.stopImmediatePropagation()
      closeColumnMenu(false)
    }
  }, options)
  window.addEventListener('resize', () => closeColumnMenu(), { signal: stop.signal })
  document.body.append(box)
  const at = anchor.getBoundingClientRect()
  box.style.top = `${at.bottom + 6}px`
  box.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - box.offsetWidth - 288))}px`
  return box
}

function nameField(value: string, submit: (name: string) => void): HTMLInputElement {
  const input = h('input', { value, maxLength: MAX_NAME, placeholder: t('Column name', '열 이름'), aria: { label: t('Column name', '열 이름') } })
  input.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.isComposing) submit(sameText(input.value.trim()))
  }
  return input
}

export function addColumnMenu(anchor: HTMLElement, board: Board): void {
  const box = popover(anchor, t('New column', '새 열'))
  const add = async (name: string) => {
    if (!name) {
      input.focus()
      return
    }
    button.disabled = true
    if (await board.save((columns) => [...columns, { status: name, color: freeColor(columns) }])) {
      closeColumnMenu()
    }
    button.disabled = false
  }
  const input = nameField('', add)
  const button = h('button', { className: 'primary', type: 'button', onclick: () => void add(sameText(input.value.trim())) }, t('Add', '추가'))
  box.append(h('b', {}, t('New column', '새 열')), h('div', { className: 'row' }, input, button))
  input.focus()
}

export function columnMenu(anchor: HTMLElement, status: string, board: Board): void {
  const box = popover(anchor, t('Column settings', '열 설정'))
  let removing = false
  const show = (...nodes: HTMLElement[]) => {
    box.dataset.discard = 'yes' // A redraw is not the person leaving the field.
    box.replaceChildren(...nodes)
    delete box.dataset.discard
  }

  const change = async (edit: (column: ColumnDef) => ColumnDef) => {
    await board.save((columns) => columns.map((column) => (column.status === status ? edit(column) : column)))
    draw()
  }
  const move = async (by: -1 | 1) => {
    await board.save((columns) => moved(columns, status, columns.findIndex((column) => column.status === status) + by))
    draw()
  }

  function draw(): void {
    if (!box.isConnected) {
      return
    }
    const columns = board.columns()
    const index = columns.findIndex((column) => column.status === status)
    const column = columns[index]
    if (!column) {
      closeColumnMenu()
      return
    }
    if (removing) {
      confirm(column, columns)
      return
    }
    const shown = columnName(column)
    const rename = (name: string) => {
      if (name && name !== shown) {
        // The name a column has without one is not written down, so it keeps following the language.
        void change(({ name: _, ...rest }) => (name === columnName(rest) ? rest : { ...rest, name }))
      } else {
        input.value = shown
      }
    }
    const input = nameField(shown, rename)
    input.onblur = () => box.dataset.discard || rename(sameText(input.value.trim()))
    const color = columnColor(column).toLowerCase()
    const swatch = (value: string) =>
      h('button', { type: 'button', className: 'swatch', css: { '--c': value }, aria: { label: t(`Color ${value}`, `색 ${value}`), pressed: String(value === color) }, onclick: () => void change((one) => ({ ...one, color: value })) })
    const own = h('input', { type: 'color', value: color, title: t('Another color', '다른 색'), aria: { label: t('Another color', '다른 색') } })
    own.onchange = () => void change((one) => ({ ...one, color: own.value }))
    const closed = h('input', { type: 'checkbox', checked: column.closed === true })
    closed.onchange = () => void change(({ closed: _, ...rest }) => (closed.checked ? { ...rest, closed: true } : rest))
    show(
      input,
      h('div', { className: 'muted small' }, t('In task files: ', '작업 파일에는: '), h('code', {}, `status: ${status}`)),
      h('div', { className: 'swatches', role: 'group', aria: { label: t('Color', '색') } }, ...COLORS.map(swatch), own),
      h('label', { className: 'check' }, closed, t('Cards here are finished', '여기 있는 카드는 끝난 작업')),
      h('div', { className: 'muted small' }, t('A main task that is all finished and unchanged for 30 days is not loaded.', '모두 끝나고 30일 동안 바뀌지 않은 큰 작업은 불러오지 않습니다.')),
      h('div', { className: 'row' },
        h('button', { type: 'button', disabled: index === 0, onclick: () => void move(-1) }, t('← Move', '← 이동')),
        h('button', { type: 'button', disabled: index === columns.length - 1, onclick: () => void move(1) }, t('Move →', '이동 →'))),
      h('button', { type: 'button', className: 'danger', disabled: columns.length === 1, onclick: () => { removing = true; draw() } }, t('Remove column…', '열 지우기…'))
    )
  }

  function confirm(column: ColumnDef, columns: ColumnDef[]): void {
    const cards = board.cards(status)
    const to = h('select', { aria: { label: t('What happens to its cards', '카드 처리') } },
      h('option', { value: '' }, t('Leave their files as they are', '파일을 그대로 두기')),
      ...columns.filter((other) => other !== column).map((other) => h('option', { value: other.status }, t(`Move to ${columnName(other)}`, `${columnName(other)}(으)로 옮기기`))))
    const note = h('div', { className: 'muted small' })
    const explain = () => {
      note.textContent = to.value
        ? t(`Writes status: ${to.value} in each card's file.`, `각 카드 파일에 status: ${to.value}를 씁니다.`)
        : t(`They keep status: ${status} and show under "Needs a look", where you can drag them out.`, `status: ${status}를 그대로 두고 "확인 필요" 열에 보입니다. 거기서 끌어 옮길 수 있습니다.`)
    }
    to.onchange = explain
    explain()
    const yes = h('button', { type: 'button', className: 'danger', onclick: () => {
      yes.disabled = true
      void board.remove(status, to.value).then(() => closeColumnMenu())
    } }, t('Remove', '지우기'))
    const rows: Child[] = [
      h('b', {}, t(`Remove "${columnName(column)}"?`, `"${columnName(column)}" 열을 지울까요?`)),
      cards > 0 && h('div', {}, t(`It has ${count(cards, 'card')}. No card is deleted.`, `카드가 ${cards}개 있습니다. 카드는 지우지 않습니다.`)),
      cards > 0 && to,
      cards > 0 && note,
      h('div', { className: 'row' }, yes, h('button', { type: 'button', onclick: () => { removing = false; draw() } }, t('Cancel', '취소')))
    ]
    show(...rows.filter((row): row is HTMLElement => !!row))
  }

  draw()
  box.querySelector('input')?.focus()
}
