// Pure board logic: what goes in which column.
import { DEFAULT_COLUMNS, columnColor, columnName, sameText, type ColumnDef } from '../src/columns'
import { parentOf, parseTags } from '../src/tasks'
import { t } from '../src/lang'
import type { Summary } from '../src/protocol'

export type Filters = { tag: string; agent: string; parent: string }
export type Column = { key: string; label: string; color: string; drop: boolean; tasks: Summary[] }

/** Columns that are worked out, not saved. No status starts with ":". */
export const WAITING = ':waiting'
export const OTHER = ':other'

export function statusLabel(key: string, defs: ColumnDef[] = DEFAULT_COLUMNS): string {
  if (key === WAITING) return t('Waiting for you', '내 결정 대기')
  if (key === OTHER) return t('Needs a look', '확인 필요')
  return columnName(defs.find(({ status }) => status === key) ?? { status: key })
}

/** Where an answered decision goes: "done", else the first closed column, else a "done" of its own. */
const answered = (defs: ColumnDef[]) =>
  (defs.find(({ status }) => status === 'done') ?? defs.find(({ closed }) => closed))?.status ?? 'done'

/** U tasks have no status of their own: an answer decides it. */
export function statusOf(task: Summary, defs: ColumnDef[] = DEFAULT_COLUMNS): string {
  if (task.id.startsWith('U')) {
    return task.open > 0 ? WAITING : answered(defs)
  }
  const status = sameText(task.fields.status ?? '')
  return defs.some((column) => column.status === status) ? status : OTHER
}

const number = new Intl.Collator('en', { numeric: true }).compare
export const byId = (a: { id: string }, b: { id: string }) => {
  const parents = number(parentOf(a.id) ?? '', parentOf(b.id) ?? '')
  return parents || Number(b.id.startsWith('T')) - Number(a.id.startsWith('T')) || number(a.id, b.id)
}

export function columns(tasks: Summary[], group: 'status' | 'parent', filters: Filters, defs: ColumnDef[] = DEFAULT_COLUMNS): Column[] {
  const shown = tasks
    .filter(
      (task) =>
        (!filters.tag || parseTags(task.fields.tags ?? '').includes(filters.tag)) &&
        (!filters.agent || task.fields.agent === filters.agent) &&
        (!filters.parent || parentOf(task.id) === filters.parent)
    )
    .sort(byId)
  if (group === 'parent') {
    const lanes = new Map<string, Summary[]>()
    for (const task of shown) {
      const parent = parentOf(task.id)!
      lanes.set(parent, [...(lanes.get(parent) ?? []), task])
    }
    const titles = new Map(tasks.map(({ id, fields }) => [id, fields.title]))
    return [...lanes].map(([parent, inside]) => {
      const title = titles.get(parent)
      return {
        key: parent,
        label: title ? `${parent} ${title}` : parent,
        color: '#8a8f98',
        drop: false,
        tasks: inside
      }
    })
  }
  const column = (key: string, color: string, drop: boolean): Column => ({
    key,
    label: statusLabel(key, defs),
    color,
    drop,
    tasks: shown.filter((task) => statusOf(task, defs) === key)
  })
  const saved = defs.map((def) => column(def.status, columnColor(def), true))
  // A decision answered on a board that has nowhere for it still shows.
  const homeless = answered(defs)
  const extra = defs.some(({ status }) => status === homeless) ? [] : [column(homeless, '#1f9d55', false)]
  return [column(WAITING, '#e0a100', false), ...saved, ...extra, column(OTHER, '#e5484d', false)].filter(
    ({ drop, tasks: inside }) => drop || inside.length > 0
  )
}
