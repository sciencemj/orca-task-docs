// Markdown to a plain tree. Documents are untrusted: only marked's lexer is used, never its HTML
// output. A few harmless HTML tags work without their attributes, all other HTML stays text, and
// the only tags that can come out are the ones named here. The board turns the tree into elements, never into innerHTML.
import { Marked, type Token, type Tokens } from '../vendor/marked.esm.js'
import { ID } from './tasks'

const INLINE = [
  'kbd', 'sub', 'sup', 'mark', 'small', 'u', 's', 'b', 'i', 'ins', 'q', 'samp', 'var', 'cite', 'dfn',
  'abbr', 'strong', 'em', 'del', 'code', 'details', 'summary'
] as const
type Inline = (typeof INLINE)[number]
export type Tag =
  | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'p' | 'ul' | 'ol' | 'li' | 'pre' | 'blockquote'
  | 'hr' | 'table' | 'thead' | 'tbody' | 'tr' | 'th' | 'td' | 'code' | 'strong' | 'em' | 'del' | 'br'
  | Inline
export type Node =
  | string
  | { tag: Tag; children: Node[]; align?: 'left' | 'center' | 'right'; start?: number; open?: boolean }
  | { task: string; children: Node[] }
  | { url: string; children: Node[] }
  /** A link the board cannot follow, such as a source file. */
  | { dead: string; children: Node[] }
  /** `url` for a web image, `file` for one in the project, neither for an address we refuse. */
  | { image: string; url?: string; file?: string }
  /** An HTML page to run in a sandbox: its source, or a file. */
  | { visual: { html: string } | { file: string }; title: string }
  | { check: boolean }

/** Deeper nesting is drawn as text. */
const MAX_DEPTH = 60

// CommonMark leaves **코드(code)**를 as it is: a mark between punctuation and a letter closes only
// before a space, and Korean puts particles there. Applies when such a run touches Hangul.
const HUGGED = /^(\*\*|~~|\*)(?=[^\s*~])((?:\\.|`[^`]{0,500}`|(?!\1)[^\\`]){1,1000}?)(?<!\s)\1(?!\*)/su
const EDGE = /^[\p{P}\p{S}]|[\p{P}\p{S}]$/u
const HANGUL = /\p{Script=Hangul}/u

// Written as in Orca chat: ::orca-visual{file="chart.html" title="…"} on a line of its own.
const DIRECTIVE = /^ {0,3}::orca-visual\{([^}\n]*)\}[ \t]*(?:\n+|$)/
const DIRECTIVE_START = /(?:^|\n) {0,3}::orca-visual\{(?:[^}\n]*\s)?file="[^"}\n]+"[^}\n]*\}[ \t]*(?=\n|$)/
const attribute = (text: string, name: string) =>
  new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(text)?.[1] ?? ''

const marked = new Marked({
  gfm: true,
  extensions: [
    {
      name: 'visual',
      level: 'block',
      // Asked once per paragraph with all the text that is left; past a blank line it is wasted.
      start: (src) => DIRECTIVE_START.exec(src.slice(0, src.search(/\n[ \t]*\n/) >>> 0))?.index,
      tokenizer(src) {
        const match = DIRECTIVE.exec(src)
        const file = match && attribute(match[1]!, 'file')
        return file
          ? { type: 'visual', raw: match[0], file, title: attribute(match[1]!, 'title') }
          : undefined
      }
    },
    {
      name: 'hugged',
      level: 'inline',
      tokenizer(src) {
        const match = HUGGED.exec(src)
        if (!match || !EDGE.test(match[2]!)) {
          return undefined
        }
        const [raw, mark, text] = match as unknown as [string, string, string]
        if (!HANGUL.test(src.charAt(raw.length)) && !HANGUL.test(text)) {
          return undefined
        }
        const type = mark === '**' ? 'strong' : mark === '*' ? 'em' : 'del'
        return { type, raw, text, tokens: this.lexer.inlineTokens(text) }
      }
    }
  ]
})

type Options = {
  /** A single line break stays one, as people expect of a comment box. */
  breaks?: boolean
  /** Whether HTML pages may run; otherwise their source is shown. */
  visuals?: boolean
}
type Context = { depth: number; linked: boolean; visuals: boolean }

export function parseMarkdown(text: string, { breaks = false, visuals = false }: Options = {}): Node[] {
  try {
    const tokens = marked.lexer(text, { ...marked.defaults, breaks })
    return convert(tokens, { depth: 0, linked: false, visuals })
  } catch {
    // Thousands of nested marks overflow the parser's stack.
    return [{ tag: 'pre', children: [text] }]
  }
}

// An attribute value holding ">" makes the whole tag text, which is the safe way to be wrong.
const HTML_TAG = new RegExp(`<(/?)(${['br', ...INLINE].join('|')})((?:\\s[^<>]*)?)/?>`, 'gi')

/** Pairs allowed tags across the tokens between them; a tag without its partner stays text. */
function convert(tokens: Token[], context: Context): Node[] {
  type Open = { tag: Inline; raw: string; open: boolean; children: Node[] }
  const root: Node[] = []
  const stack: Open[] = []
  const add = (...nodes: Node[]) => void (stack.at(-1)?.children ?? root).push(...nodes)
  const unwrap = () => {
    const { raw, children } = stack.pop()!
    add(raw, ...children)
  }
  for (const token of tokens as Tokens.Generic[]) {
    if (token.type !== 'html') {
      add(...one(token, context))
      continue
    }
    const text: string = token.raw
    const say = (part: string) => {
      if (part.trim() || (part && !token.block)) {
        add(...words(decode(part), context.linked))
      }
    }
    let last = 0
    for (const match of text.matchAll(HTML_TAG)) {
      say(text.slice(last, match.index))
      last = match.index + match[0].length
      const tag = match[2]!.toLowerCase() as Inline | 'br'
      if (tag === 'br') {
        add({ tag, children: [] })
      } else if (!match[1]) {
        if (stack.length >= MAX_DEPTH) {
          add(match[0])
        } else {
          stack.push({ tag, raw: match[0], open: /\sopen\b/i.test(match[3]!), children: [] })
        }
      } else if (stack.some((item) => item.tag === tag)) {
        while (stack.at(-1)!.tag !== tag) {
          unwrap()
        }
        const { children, open } = stack.pop()!
        add({ tag, children, ...(tag === 'details' && open ? { open } : {}) })
      } else {
        add(match[0])
      }
    }
    say(text.slice(last))
  }
  while (stack.length) {
    unwrap()
  }
  return root
}

function one(token: Tokens.Generic, context: Context): Node[] {
  const { depth, linked, visuals } = context
  const deeper = { ...context, depth: depth + 1 }
  if (depth > MAX_DEPTH) {
    return [token.raw]
  }
  const inside = () => convert(token.tokens ?? [], deeper)
  switch (token.type) {
    case 'space':
    case 'def':
      return []
    case 'heading':
      return [{ tag: `h${token.depth}` as Tag, children: inside() }]
    case 'paragraph':
      return [{ tag: 'p', children: inside() }]
    case 'blockquote':
    case 'strong':
    case 'em':
    case 'del':
      return [{ tag: token.type, children: inside() }]
    case 'hr':
    case 'br':
      return [{ tag: token.type, children: [] }]
    case 'visual':
      return visuals ? [{ visual: { file: token.file }, title: token.title }] : [token.raw.trim()]
    case 'code':
      // Marked for display; a plain ```html block is a code sample.
      if (visuals && /^html\s+orca-visual(?:\s|$)/i.test(token.lang ?? '')) {
        return [{ visual: { html: token.text }, title: decode(attribute(token.lang, 'title')) }]
      }
      return [{ tag: 'pre', children: [{ tag: 'code', children: [token.text] }] }]
    case 'codespan':
      return [{ tag: 'code', children: [token.text] }]
    case 'checkbox':
      return [{ check: token.checked === true }]
    case 'list': {
      const children = (token.items as Tokens.ListItem[]).map((item): Node => ({
        tag: 'li',
        children: convert(item.tokens, deeper)
      }))
      return token.ordered
        ? [{ tag: 'ol', children, ...(token.start === 1 ? {} : { start: Number(token.start) }) }]
        : [{ tag: 'ul', children }]
    }
    case 'table': {
      const row = (cells: Tokens.TableCell[], tag: 'th' | 'td'): Node => ({
        tag: 'tr',
        children: cells.map((cell) => ({
          tag,
          children: convert(cell.tokens, deeper),
          ...(cell.align ? { align: cell.align } : {})
        }))
      })
      return [{
        tag: 'table',
        children: [
          { tag: 'thead', children: [row(token.header, 'th')] },
          { tag: 'tbody', children: token.rows.map((cells: Tokens.TableCell[]) => row(cells, 'td')) }
        ]
      }]
    }
    case 'link':
      return link(token as Tokens.Link, deeper)
    case 'image':
      return [image(token as Tokens.Image)]
    case 'escape':
      return [token.text]
    case 'text':
      return token.tokens ? inside() : words(decode(token.text), linked)
    default:
      // Anything a later marked may add.
      return [token.raw]
  }
}

const web = (target: string) => (/^(?:https?:\/\/|mailto:)/i.test(target) ? target : null)

function image({ text, href }: Tokens.Image): Node {
  const label = decode(text)
  if (/^(?:https?:)?\/\//i.test(href)) {
    return { image: label, url: href.startsWith('//') ? `https:${href}` : href }
  }
  return /^[a-z][a-z\d+.-]*:/i.test(href) ? { image: label } : { image: label, file: href }
}

/** A task document, a web page, or just the words. */
function link(token: Tokens.Link, context: Context): Node[] {
  if (context.linked) {
    return convert(token.tokens, context)
  }
  if (token.raw === token.text) {
    // A bare address: "https://a.com/b를" ends before the particle, ".../wiki/한글" does not.
    const [, address, rest] = /^(.*?[A-Za-z0-9])(\p{Script=Hangul}.*)$/su.exec(token.text) ?? []
    if (address && rest) {
      const url = web(token.href.slice(0, token.href.length - rest.length))
      return [url ? { url, children: [address] } : address, ...words(rest, false)]
    }
  }
  const children = convert(token.tokens, { ...context, linked: true })
  const id = /^(?:\.{1,2}\/)*(?:tasks\/)?(?:T\d+\/)?([A-Z]\d+(?:-\d+)?)(?:\.md)?(?:#.*)?$/.exec(token.href)?.[1]
  if (id && ID.test(id)) {
    return [{ task: id, children }]
  }
  const url = web(token.href)
  return [url ? { url, children } : { dead: token.href, children }]
}

const TASK = /(?<![\p{L}\p{N}_/.-])(?:T\d{1,6}|[CDSPBROU]\d{1,6}-\d{1,6})(?![A-Za-z0-9_-])/gu

/** Plain text, with task ids turned into links. */
function words(text: string, linked: boolean): Node[] {
  const out: Node[] = []
  let last = 0
  for (const match of linked ? [] : text.matchAll(TASK)) {
    out.push(text.slice(last, match.index), { task: match[0], children: [match[0]] })
    last = match.index + match[0].length
  }
  out.push(text.slice(last))
  return out.filter((node) => node !== '')
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™',
  hellip: '…', middot: '·', bull: '•', ndash: '–', mdash: '—', larr: '←', rarr: '→', times: '×',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”'
}

/** The result is text again: a decoded "<" can never start a tag. */
function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g, (all, dec, hex, name) => {
    if (name) {
      return Object.hasOwn(ENTITIES, name) ? ENTITIES[name]! : all
    }
    const code = parseInt(dec ?? hex, dec ? 10 : 16)
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000)
      ? String.fromCodePoint(code)
      : '\ufffd'
  })
}
