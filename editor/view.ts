// Pure board logic: what goes in which column.
import { STATUSES, parentOf, parseTags } from '../src/tasks'
import { t } from '../src/lang'
import type { Summary } from '../src/protocol'

export type Filters = { tag: string; agent: string; parent: string }
export type Column = { key: string; label: string; color: string; drop: boolean; tasks: Summary[] }

const LABEL: Record<string, [english: string, korean: string]> = {
  waiting: ['Waiting for you', '내 결정 대기'],
  todo: ['To do', '할 일'],
  doing: ['In progress', '진행 중'],
  review: ['Review', '검토'],
  blocked: ['Blocked', '막힘'],
  done: ['Done', '완료'],
  other: ['Needs a look', '확인 필요']
}
export const statusLabel = (key: string) => t(...LABEL[key]!)
const COLOR: Record<string, string> = {
  waiting: '#e0a100',
  todo: '#8a8f98',
  doing: '#3b82f6',
  review: '#a855f7',
  blocked: '#e5484d',
  done: '#1f9d55',
  other: '#e5484d'
}

/** U tasks have no status of their own: an answer decides it. */
export function statusOf(task: Summary): string {
  if (task.id.startsWith('U')) {
    return task.open > 0 ? 'waiting' : 'done'
  }
  const status = task.fields.status ?? ''
  return (STATUSES as readonly string[]).includes(status) ? status : 'other'
}

const number = new Intl.Collator('en', { numeric: true }).compare
export const byId = (a: { id: string }, b: { id: string }) => {
  const parents = number(parentOf(a.id) ?? '', parentOf(b.id) ?? '')
  return parents || Number(b.id.startsWith('T')) - Number(a.id.startsWith('T')) || number(a.id, b.id)
}

export function columns(tasks: Summary[], group: 'status' | 'parent', filters: Filters): Column[] {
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
  return ['waiting', ...STATUSES, 'other']
    .map((key) => ({
      key,
      label: statusLabel(key),
      color: COLOR[key]!,
      drop: (STATUSES as readonly string[]).includes(key),
      tasks: shown.filter((task) => statusOf(task) === key)
    }))
    .filter(({ drop, tasks: inside }) => drop || inside.length > 0)
}
