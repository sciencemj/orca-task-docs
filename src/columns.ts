// The board's columns, shared by the worker and the board. No Node and no DOM in here.
// Without tasks/columns.json there are the five built-in ones, and nothing is written.
import { t } from './lang'
import { STATUSES } from './tasks'

/** As saved. `status` is what task files say and never changes; renaming only sets `name`. */
export type ColumnDef = { status: string; name?: string; color?: string; closed?: boolean }

export const COLORS = ['#8a8f98', '#3b82f6', '#06b6d4', '#1f9d55', '#e0a100', '#f97316', '#e5484d', '#ec4899', '#a855f7']

const BUILT_IN: Record<string, { name: () => string; color: string; closed?: true }> = {
  todo: { name: () => t('To do', '할 일'), color: '#8a8f98' },
  doing: { name: () => t('In progress', '진행 중'), color: '#3b82f6' },
  review: { name: () => t('Review', '검토'), color: '#a855f7' },
  blocked: { name: () => t('Blocked', '막힘'), color: '#e5484d' },
  done: { name: () => t('Done', '완료'), color: '#1f9d55', closed: true }
}
const builtIn = (status: string) => (Object.hasOwn(BUILT_IN, status) ? BUILT_IN[status] : undefined)

export const DEFAULT_COLUMNS: ColumnDef[] = STATUSES.map((status) =>
  builtIn(status)!.closed ? { status, closed: true } : { status }
)

export const columnName = ({ status, name }: ColumnDef) => name ?? builtIn(status)?.name() ?? status
export const columnColor = ({ status, color }: ColumnDef) => color ?? builtIn(status)?.color ?? COLORS[0]!
/** Accents can be typed as one character or two; both are the same status. */
export const sameText = (value: string) => value.normalize('NFC')
const fold = (value: string) => sameText(value).toLowerCase()

export const MAX_COLUMNS = 30
export const MAX_NAME = 40

/** Why a name cannot be used, or null. A status must also survive the trip through a property line. */
function badName(name: unknown): string | null {
  if (typeof name !== 'string' || !name || name !== name.trim()) {
    return t('A column needs a name.', '열 이름을 적어 주세요.')
  }
  if (name.length > MAX_NAME) {
    return t(`A column name has at most ${MAX_NAME} characters.`, `열 이름은 ${MAX_NAME}자까지입니다.`)
  }
  if (/[\u0000-\u001f\u007f\u2028\u2029":]/.test(name) || /^'.*'$/.test(name)) {
    return t('A column name cannot have line breaks, ":" or double quotes.', '열 이름에는 줄바꿈, ":", 큰따옴표를 쓸 수 없습니다.')
  }
  return null
}

/** The list as it may be saved, or the reason it may not. Unknown keys are dropped. */
export function checkColumns(value: unknown): { columns: ColumnDef[] } | { error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: t('Keep at least one column.', '열은 하나 이상 있어야 합니다.') }
  }
  if (value.length > MAX_COLUMNS) {
    return { error: t(`A board has at most ${MAX_COLUMNS} columns.`, `열은 ${MAX_COLUMNS}개까지입니다.`) }
  }
  const columns: ColumnDef[] = []
  const statuses = new Set<string>()
  const names = new Set<string>()
  for (const item of value as Record<string, unknown>[]) {
    const { status, name, color, closed } = item ?? {}
    const reason = badName(status) ?? (name === undefined ? null : badName(name))
    if (reason) {
      return { error: reason }
    }
    if (color !== undefined && !(typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color))) {
      return { error: t('A color is written like #3b82f6.', '색은 #3b82f6처럼 씁니다.') }
    }
    if (closed !== undefined && typeof closed !== 'boolean') {
      return { error: t('"closed" is true or false.', '"closed"는 true 또는 false입니다.') }
    }
    const column: ColumnDef = {
      status: sameText(status as string),
      ...(name === undefined ? {} : { name: name as string }),
      ...(color === undefined ? {} : { color: color as string }),
      ...(closed ? { closed: true } : {})
    }
    if (statuses.has(fold(column.status))) {
      return { error: t(`Two columns use the status "${column.status}".`, `"${column.status}" status를 쓰는 열이 두 개입니다.`) }
    }
    if (names.has(fold(columnName(column)))) {
      return { error: t(`Two columns are called "${columnName(column)}".`, `"${columnName(column)}" 열이 두 개입니다.`) }
    }
    statuses.add(fold(column.status))
    names.add(fold(columnName(column)))
    columns.push(column)
  }
  return { columns }
}

const ABOUT =
  'Columns of the Task Docs board, in order. In a task document, write "status:" with one of the "status" values below, exactly. "name" is only the label on the board. A "closed" column holds finished tasks.'

export const formatColumns = (columns: ColumnDef[]) => `${JSON.stringify({ about: ABOUT, columns }, null, 2)}\n`

export function parseColumns(text: string): { columns: ColumnDef[] } | { error: string } {
  let value: unknown
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return { error: t('It is not valid JSON.', 'JSON 형식이 아닙니다.') }
  }
  return checkColumns((value as { columns?: unknown } | null)?.columns)
}
