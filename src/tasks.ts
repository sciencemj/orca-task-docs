// The file format, shared by the worker and the board. No Node and no DOM in here.

export const STATUSES = ['todo', 'doing', 'review', 'blocked', 'done'] as const
export const EDITABLE = ['title', 'status', 'agent', 'tags'] as const
export type EditableKey = (typeof EDITABLE)[number]

export const ID = /^(?:T(\d{1,6})|[CDSPBROU](\d{1,6})-\d{1,6})$/
export const RUN = /^run_[A-Za-z0-9]{4,64}$/

export function parentOf(id: string): string | null {
  const match = ID.exec(id)
  return match ? `T${match[1] ?? match[2]}` : null
}

export type Task = {
  fields: Record<string, string>
  body: string
  errors: string[]
}

const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n|$)/
const FIELD = /^([A-Za-z][\w-]*):[ \t]*(.*?)[ \t]*$/

export function parseTags(value: string): string[] {
  const inner = value.replace(/^\[(.*)\]$/, '$1')
  return [...new Set(inner.split(',').map((tag) => unquote(tag.trim())).filter(Boolean))]
}

function unquote(value: string): string {
  if (/^".*"$/.test(value)) {
    try {
      return String(JSON.parse(value))
    } catch {
      return value.slice(1, -1)
    }
  }
  return /^'.*'$/.test(value) ? value.slice(1, -1).replace(/''/g, "'") : value
}

/** A field as people compare it: unquoted, and tags as "a, b". */
export function normalize(key: string, raw: string): string {
  return key === 'tags' ? parseTags(raw).join(', ') : unquote(raw)
}

export function parseTask(text: string, id: string): Task {
  const match = FRONTMATTER.exec(text)
  if (!match) {
    return { fields: {}, body: text, errors: ['맨 위에 --- 로 감싼 속성 영역이 없습니다.'] }
  }
  const fields: Record<string, string> = Object.create(null)
  const errors: string[] = []
  for (const line of match[1]!.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) {
      continue
    }
    const field = FIELD.exec(line)
    if (!field) {
      errors.push(`한 줄짜리 "키: 값"이 아닙니다: ${line.slice(0, 80)}`)
    } else if (field[1]! in fields) {
      errors.push(`${field[1]} 속성이 두 번 나옵니다.`)
    } else {
      fields[field[1]!] = normalize(field[1]!, field[2]!)
    }
  }
  if (fields.id !== id) {
    errors.push(`id가 파일 이름(${id})과 다릅니다.`)
  }
  if (!fields.title) {
    errors.push('title이 없습니다.')
  }
  if (!id.startsWith('U') && !(STATUSES as readonly string[]).includes(fields.status ?? '')) {
    errors.push(`status는 ${STATUSES.join(', ')} 중 하나여야 합니다.`)
  }
  return { fields, body: text.slice(match[0].length), errors }
}

/** Rewrites one frontmatter line and keeps every other byte. */
export function setField(text: string, key: EditableKey, value: string): string {
  const match = FRONTMATTER.exec(text)
  if (!match) {
    throw new Error('속성 영역이 없습니다.')
  }
  const line = `${key}: ${formatValue(key, value)}`
  const head = match[0]
  const existing = new RegExp(`^${key}:[^\\r\\n]*`, 'm')
  const newline = head.includes('\r\n') ? '\r\n' : '\n'
  // Replacer functions: a "$&" in a title must stay text.
  const next = existing.test(head)
    ? head.replace(existing, () => line)
    : head.replace(/---[ \t]*(\r?\n)?$/, (end) => `${line}${newline}${end}`)
  return next + text.slice(head.length)
}

function formatValue(key: EditableKey, value: string): string {
  if (key === 'tags') {
    return `[${parseTags(value).join(', ')}]`
  }
  return value === '' || /^[\p{L}\p{N}](?:[^:#"'\\]*[^:#"'\\\s])?$/u.test(value)
    ? value
    : JSON.stringify(value)
}

/** The reason a value cannot be written, or null. */
export function invalidValue(key: EditableKey, value: string): string | null {
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(value) || value.length > 300) {
    return '한 줄, 300자 이하로 적어 주세요.'
  }
  if (key === 'status' && !(STATUSES as readonly string[]).includes(value)) {
    return '없는 상태입니다.'
  }
  if (key === 'title' && !value.trim()) {
    return '제목을 비울 수 없습니다.'
  }
  if (key === 'tags' && /[[\]{}"'#:&*!|>%@`\\]/.test(value)) {
    return '태그에는 글자, 숫자, 빈칸, -, _, /, . 만 쓸 수 있습니다.'
  }
  return null
}

type Line = { text: string; code: boolean; level: number; heading: string }

/** Lines with what decides a form's shape: code blocks are skipped, and `#` headings are found. */
function scan(body: string): Line[] {
  let fence = ''
  return body.split(/\r?\n/).map((text) => {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(text)
    const code = fence !== '' || mark !== null
    if (mark && fence === '') {
      fence = mark[1]!
    } else if (mark && mark[1]!.startsWith(fence) && !mark[2]!.trim()) {
      fence = ''
    }
    const heading = code ? null : /^ {0,3}(#{1,6})[ \t]+(.*)$/.exec(text)
    return { text, code, level: heading?.[1]!.length ?? 0, heading: closed(heading?.[2] ?? '') }
  })
}

/** Without the closing #s. A loop: "\s*$" in a regex is slow on a long run of spaces. */
function closed(heading: string): string {
  let end = heading.length
  while (end > 0 && ' \t#'.includes(heading[end - 1]!)) {
    end--
  }
  return heading.slice(0, end)
}

/** `text` is Markdown: the rest of the item, continuation lines and nested blocks included. */
export type Option = { key: string; text: string; recommended?: true }
/** One list of options, on lines `from` to `to`; `stray` are its items without a key. */
type OptionList = { options: Option[]; from: number; to: number; stray: string[]; twice: string[] }

// "- A: …", "- A (추천): …", and the ways people embolden it: "- **A**: …", "- **A:** …", "- **A: …**".
const ITEM =
  /^([-*+][ \t]+)(\*\*)?([\p{L}\p{N}]{1,12})(\*\*)?[ \t]{0,3}(\(추천\))?(\*\*)?[ \t]{0,3}[:：](\*\*)?[ \t]*(.*)$/u

function optionLists(lines: Line[]): OptionList[] {
  const lists: OptionList[] = []
  let list: OptionList | null = null
  let last: Option | null = null
  let indent = 0
  let blank = false
  lines.forEach(({ text: line, code, level }, index) => {
    const empty = !line.trim()
    const item = code ? null : ITEM.exec(line)
    if (item) {
      const [, bullet, open, key, close, recommended, closeMark, closeAfter, rest] = item
      if (!list) {
        list = { options: [], from: index, to: index, stray: [], twice: [] }
        lists.push(list)
      }
      indent = bullet!.length
      const bold = open && !close && !closeMark && !closeAfter ? '**' : ''
      last = { key: key!, text: `${bold}${rest}`, ...(recommended ? { recommended: true } : {}) }
      if (list.options.some((option) => option.key === key)) {
        list.twice.push(key!)
      } else {
        list.options.push(last)
      }
    } else if (list && !code && /^[-*+][ \t]/.test(line)) {
      list.stray.push(line)
      last = null
    } else if (list && (empty || /^[ \t]/.test(line) || (!blank && !level && !code))) {
      if (last) {
        const lead = line.length - line.trimStart().length
        last.text += `\n${line.slice(Math.min(lead, indent))}`
      }
    } else {
      list = null
    }
    if (list && !empty) {
      list.to = index
    }
    blank = empty
  })
  for (const { options } of lists) {
    for (const option of options) {
      option.text = option.text.trim()
    }
  }
  return lists
}

/** The one list of a U document written as "## 선택지". */
export function parseOptions(body: string): Option[] {
  let inside = false
  const lines = scan(body).filter(({ level, heading }) => {
    if (level === 1 || level === 2) {
      inside = level === 2 && heading === '선택지'
      return false
    }
    return inside
  })
  const options = optionLists(lines).flatMap((list) => list.options)
  return options.filter(
    ({ key, text }, index) => text && options.findIndex((other) => other.key === key) === index
  )
}

export const FORMS = ['하나 선택', '여러 개 선택', '직접 답'] as const
export type Form = (typeof FORMS)[number]
export type Question = {
  name: string
  form: Form
  /** Everything the owner answers to; an answer belongs to exactly this text. */
  source: string
  heading: string
  /** The Markdown around the options. All of it when the form is malformed. */
  before: string
  after: string
  options: Option[]
  errors: string[]
}
/** A document is Markdown with questions in it, in order. */
export type Block = { text: string } | { question: Question }

const squeeze = (text: string) => text.replace(/\s+/g, '')

/** "저장 방식 [하나 선택]" in two parts; no label when it does not end that way. */
function splitForm(heading: string): [title: string, label: string] {
  const open = heading.lastIndexOf('[')
  return heading.endsWith(']') && open >= 0
    ? [heading.slice(0, open).trim(), heading.slice(open + 1, -1)]
    : [heading, '']
}

/**
 * A question is a heading that ends with its form, "## 질문: 저장 방식 [하나 선택]", and runs to the
 * next heading of its level or above. Its options are the last list of "- A: …" items in it.
 */
export function parseBlocks(body: string): Block[] {
  const lines = scan(body)
  const blocks: Block[] = []
  const names = new Set<string>()
  const join = (part: Line[]) => part.map(({ text }) => text).join('\n')
  let start = 0
  for (let index = 0; index < lines.length; index++) {
    const { level, heading } = lines[index]!
    const [title, label] = level ? splitForm(heading) : ['', '']
    const form = FORMS.find((known) => squeeze(known) === squeeze(label))
    const asks = /^질문(?![\p{L}])/u.test(title)
    if (!label || (!form && !asks)) {
      continue
    }
    let end = index + 1
    while (end < lines.length && !(lines[end]!.level && lines[end]!.level <= level)) {
      end++
    }
    const inside = lines.slice(index + 1, end)
    const name = title.replace(/^질문[ \t]{0,3}\d*[ \t]{0,3}[:：.]/, '').trim() || '질문'
    const errors: string[] = []
    if (!form) {
      errors.push(`"${label}"은(는) 없는 답 형식입니다. ${FORMS.join(', ')} 중 하나를 쓰세요.`)
    }
    if (names.has(name)) {
      errors.push(`"${name}" 질문이 두 번 나옵니다. 제목을 서로 다르게 쓰세요.`)
    }
    if (inside.some((line) => FORMS.some((known) => line.heading.endsWith(`[${known}]`)))) {
      errors.push('질문 안에 다른 질문이 있습니다. 두 제목의 # 개수를 같게 쓰세요.')
    }
    names.add(name)
    const list = form && form !== '직접 답' ? optionLists(inside).at(-1) : undefined
    if (form && form !== '직접 답') {
      if (!list) {
        errors.push('선택지가 없습니다. 이 제목 아래에 "- A: 설명"처럼 적으세요.')
      } else {
        if (list.options.length < 2) errors.push('선택지는 두 개 이상 적으세요.')
        if (list.stray.length) errors.push(`기호가 없는 선택지가 있습니다: ${list.stray[0]!.slice(0, 60)}`)
        if (list.twice.length) errors.push(`${list.twice[0]} 선택지가 두 번 나옵니다.`)
        const bare = list.options.find(({ text }) => !text)
        if (bare) errors.push(`${bare.key} 선택지에 설명이 없습니다.`)
      }
    }
    if (index > start) {
      blocks.push({ text: join(lines.slice(start, index)) })
    }
    const split = errors.length ? undefined : list
    blocks.push({
      question: {
        name,
        form: form ?? '직접 답',
        source: lines.slice(index, end).map((line) => line.text.trimEnd()).join('\n').trim(),
        heading: title,
        before: join(split ? inside.slice(0, split.from) : inside),
        after: split ? join(inside.slice(split.to + 1)) : '',
        options: split?.options ?? [],
        errors
      }
    })
    start = end
    index = end - 1
  }
  if (start < lines.length) {
    blocks.push({ text: join(lines.slice(start)) })
  }
  return blocks
}

export type EntryKind = '결정' | '의견' | '변경'
export type Entry = {
  id: string
  at: string
  kind: EntryKind
  /** 질문, 형식, 선택, 선택 A, 이전 답, 문서 and 질문 해시 (hashes), 속성, 이전, 이후 */
  meta: Record<string, string>
  text: string
}

const ENTRY = /^## (\S+) · (결정|의견|변경) · ([0-9a-f]{8})$/

/** What an entry says about its choices, one line per option so the file reads on its own. */
export function choiceMeta(keys: string[], options: Option[]): Record<string, string> {
  const chosen = options.filter(({ key }) => keys.includes(key))
  const brief = (text: string) => {
    const line = text.replace(/\s+/g, ' ').trim()
    return line.length > 500 ? `${line.slice(0, 499)}…` : line
  }
  return {
    선택: chosen.map(({ key }) => key).join(', ') || '직접 답',
    ...Object.fromEntries(chosen.map(({ key, text }) => [`선택 ${key}`, brief(text)]))
  }
}

/** User text is quoted line by line, so nothing in it can look like another entry. */
export function formatEntry(entry: Entry): string {
  const meta = Object.entries(entry.meta).map(([key, value]) => `- ${key}: ${value}`)
  const text = entry.text
    ? ['', ...entry.text.split(/\r\n|\n|\r/).map((line) => `> ${line}`)]
    : []
  return [`## ${entry.at} · ${entry.kind} · ${entry.id}`, '', ...meta, ...text, '', ''].join('\n')
}

export function parseEntries(text: string): Entry[] {
  const entries: Entry[] = []
  const quoted = new Map<Entry, string[]>()
  for (const line of text.split(/\r?\n/)) {
    const head = ENTRY.exec(line)
    const entry = entries.at(-1)
    if (head) {
      const next = { at: head[1]!, kind: head[2] as EntryKind, id: head[3]!, meta: {}, text: '' }
      entries.push(next)
      quoted.set(next, [])
    } else if (entry && line.startsWith('>')) {
      quoted.get(entry)!.push(line.replace(/^> ?/, ''))
    } else if (entry) {
      const meta = /^- ([^:]+): (.*)$/.exec(line)
      if (meta) {
        entry.meta[meta[1]!] = meta[2]!
      }
    }
  }
  for (const [entry, lines] of quoted) {
    entry.text = lines.join('\n')
  }
  return entries
}

/** ISO time with the machine's own offset, such as 2026-12-23T13:20:00+09:00. */
export function localTime(date: Date): string {
  const offset = -date.getTimezoneOffset()
  const pad = (value: number) => String(Math.floor(Math.abs(value))).padStart(2, '0')
  const local = new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 19)
  return `${local}${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`
}
