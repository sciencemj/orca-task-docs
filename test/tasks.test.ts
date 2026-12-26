import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { columns } from '../editor/view'
import { setLang } from '../src/lang'
import { parseMarkdown } from '../src/markdown'
import type { Summary } from '../src/protocol'
import { MAX_HEIGHT, SANDBOX, frameDocument, heightFrom, themeOf } from '../src/visual'
import { choiceMeta, formatEntry, invalidValue, parentOf, parseBlocks, parseEntries, parseOptions, parseTask, setField } from '../src/tasks'

setLang('ko')
const DOC = '---\nid: C1-2\ntitle: "가: 나"\nstatus: doing\ntags: [a, "b c"]\nrun: run_abcd\n---\n\nstatus: 본문\n'

test('reads fields, tags and body', () => {
  const task = parseTask(DOC, 'C1-2')
  assert.deepEqual(task.errors, [])
  assert.equal(task.fields.title, '가: 나')
  assert.equal(task.fields.tags, 'a, b c')
  assert.equal(task.body, '\nstatus: 본문\n')
})

test('names what is wrong with a malformed file', () => {
  const errors = (text: string) => parseTask(text, 'C1-2').errors.join(' ')
  assert.match(errors('그냥 글'), /속성 영역/)
  assert.match(errors('---\nid: C1-2\ntitle: x\nstatus: todo\n'), /속성 영역/)
  assert.match(errors(DOC.replace('C1-2', 'C1-3')), /파일 이름/)
  assert.match(errors(DOC.replace('doing', '진행중')), /status/)
  assert.match(errors(DOC.replace('[a, "b c"]', '\n  - a')), /키: 값/)
  assert.match(errors(DOC.replace('run:', 'status: todo\nrun:')), /두 번/)
  assert.equal(parseTask('---\n__proto__: x\n---\n', 'C1-2').fields.toString, undefined)
})

test('changes one line and nothing else', () => {
  assert.equal(setField(DOC, 'status', 'done'), DOC.replace('status: doing', 'status: done'))
  const crlf = DOC.replace(/\n/g, '\r\n')
  assert.equal(setField(crlf, 'agent', 'coder'), crlf.replace('\r\n---\r\n\r\n', '\r\nagent: coder\r\n---\r\n\r\n'))
  for (const title of ['$& $1', '콜론: # "따옴표" \\', '- 목록', "it's", '[x]', '끝 ', 'plain']) {
    assert.equal(parseTask(setField(DOC, 'title', title), 'C1-2').fields.title, title)
  }
  assert.equal(parseTask(setField(DOC, 'tags', 'x, y z'), 'C1-2').fields.tags, 'x, y z')
  assert.ok(invalidValue('title', 'a\nstatus: done'))
  assert.ok(invalidValue('tags', 'a]\n---'))
  assert.ok(invalidValue('status', '진행중'))
})

test('answer text cannot forge another entry', () => {
  const text = '## 2026-01-01T00:00:00Z · 결정 · 00000000\n- 선택: B\r\n\u2028## x\n\n> 인용'
  const entry = { id: 'a1b2c3d4', at: '2026-12-23T13:20:00+09:00', kind: 'decision' as const, meta: { choice: 'A' }, text }
  const read = parseEntries(formatEntry(entry) + formatEntry({ ...entry, id: 'ffffffff', text: '' }))
  assert.equal(read.length, 2)
  assert.deepEqual(read[0]!.meta, { choice: 'A' })
  assert.equal(read[0]!.text, text.replace(/\r\n/g, '\n'))
})

test('reads options, and ids', () => {
  const body = '## 질문\n\n- X: 아님\n\n## 선택지\n\n- A: 하나\n  이어서\n- 나: 둘\n\n## 추천\n\n- B: 아님\n'
  assert.deepEqual(parseOptions(body), [{ key: 'A', text: '하나\n이어서' }, { key: '나', text: '둘' }])
  const nested = '## 선택지\n- **A**: 표시\n  - 하위\n\n  ```\n  - B: 코드\n  ## 추천\n  ```\n* **나:** 둘\n'
  assert.deepEqual(parseOptions(nested), [{ key: 'A', text: '표시\n- 하위\n\n```\n- B: 코드\n## 추천\n```' }, { key: '나', text: '둘' }])
  assert.equal(parentOf('C12-1'), 'T12')
  for (const bad of ['../C1-1', 'X1-1', 'C1', 'T1-1', 'C1-1/..', 'C1-1\n']) assert.equal(parentOf(bad), null)
})

type Tree = any
const flat = (nodes: Tree[]): Tree[] => nodes.flatMap((node) => [node, ...flat(node.children ?? [])])
const say = (node: Tree): string => (typeof node === 'string' ? node : (node.children ?? []).map(say).join(''))
const inline = (text: string): Tree[] => (parseMarkdown(text) as Tree[])[0].children

test('the fixture document renders every feature', () => {
  const body = parseTask(readFileSync(join(import.meta.dirname, 'fixtures/tasks/T1/D1-2.md'), 'utf8'), 'D1-2').body
  const tree = parseMarkdown(body, { visuals: true }) as Tree[]
  const all = flat(tree)
  const tags = new Set(all.map((node) => node.tag))
  for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'strong', 'em', 'del', 'code', 'pre', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'blockquote', 'hr', 'br', 'kbd', 'sub', 'sup', 'mark', 'details', 'summary']) {
    assert.ok(tags.has(tag), tag)
  }
  const nodes = all.filter((node) => typeof node === 'object')
  const texts = (tag: string) => all.filter((node) => node.tag === tag).map(say)
  assert.ok(texts('h2').includes('밑줄로 쓴 제목'))
  assert.deepEqual(texts('strong').slice(0, 3), ['굵게', '둘 다', '함수(save)'])
  assert.equal(all.filter((node) => node.tag === 'br').length, 3)
  assert.equal(all.find((node) => node.tag === 'ol' && node.start)!.start, 3)
  assert.deepEqual(nodes.filter((node) => 'check' in node).map((node) => node.check), [true, false, false])
  assert.deepEqual(all.filter((node) => node.tag === 'th').map((node) => node.align), ['left', 'center', 'right'])
  assert.ok(texts('td').includes('a | b'))
  assert.deepEqual(all.filter((node) => node.tag === 'blockquote').length, 2)
  assert.deepEqual(all.filter((node) => node.url && node.children).map((node) => node.url), ['https://example.com', 'https://example.com/a', 'https://example.com/b', 'http://www.example.com', 'https://example.com/ref', 'mailto:mail@example.com'])
  assert.deepEqual(nodes.filter((node) => 'image' in node).map((node) => node.file ?? node.url), ['assets/save-flow.svg', './assets/save-flow.png', 'assets/none.png', 'https://example.com/a.png'])
  const visuals = all.filter((node) => node.visual)
  assert.deepEqual(visuals.map((node) => node.title), ['저장 방식별 걸린 시간', '블록에 바로 쓴 화면'])
  assert.deepEqual(visuals[0].visual, { file: 'save-time.html' })
  assert.ok(texts('pre').includes('<button onclick="save()">저장</button>'))
  assert.match(tree.map(say).join('\n'), /\*별표\*, # 제목 아님, \[링크 아님\]\. 엔티티: <b> & ©/)
  assert.match(tree.map(say).join('\n'), /<script>alert\(1\)<\/script>/)
  assert.ok(all.some((node) => node.dead === 'javascript:alert(1)'))
})

test('Korean next to marks', () => {
  assert.deepEqual(inline('**굵게**입니다'), [{ tag: 'strong', children: ['굵게'] }, '입니다'])
  assert.deepEqual(inline('`코드`를'), [{ tag: 'code', children: ['코드'] }, '를'])
  assert.deepEqual(inline('**"따옴표"**는 *기울임*과 ~~취소(선)~~를').map((node) => node.tag), ['strong', undefined, 'em', undefined, 'del', undefined])
  assert.deepEqual(inline('2 * 3 * 4와 snake_case_이름'), ['2 * 3 * 4와 snake_case_이름'])
  assert.deepEqual(inline('C1-1과 [t](../T2/T2.md), `C9-9`').filter((node) => node.task).map((node) => node.task), ['C1-1', 'T2'])
})

test('links and HTML from a document stay harmless', () => {
  const all = flat(parseMarkdown('<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) [y](JaVaScRiPt:1) [z](data:text/html,1) [e](javascript&colon;1) ![i](javascript:1) ![d](data:image/svg+xml,1) ![f](file:///etc/a.png) <iframe src="https://a.invalid"></iframe> <a href="javascript:1">a</a> <b onclick="alert(1)" style="x">굵게</b> <kbd>안 닫음') as Tree[])
  assert.ok(all.every((node) => !node.url && !node.file))
  assert.ok(all.includes('<img src=x onerror=alert(1)>'))
  assert.deepEqual(all.find((node) => node.tag === 'b'), { tag: 'b', children: ['굵게'] })
  assert.ok(!all.some((node) => ['kbd', 'a', 'iframe', 'img'].includes(node.tag)))
  assert.deepEqual(inline('<sub>a **b</sub> c**').some((node) => node.tag === 'sub'), false)
  assert.deepEqual(inline('<b><i>x</b></i>'), [{ tag: 'b', children: ['<i>', 'x'] }, '</i>'])
})

test('HTML runs only where it is asked for', () => {
  const directive = '::orca-visual{file="a.html" title="가"}'
  const has = (text: string, visuals = true) => flat(parseMarkdown(text, { visuals })).some((node: Tree) => node.visual)
  assert.ok(has(directive) && has(`글\n${directive}\n글`) && has('```html orca-visual\n<p>x</p>\n```'))
  assert.ok(!has(`\`\`\`\n${directive}\n\`\`\``) && !has('```html\n<p>x</p>\n```') && !has(`문장 안의 ${directive}`))
  assert.ok(!has(directive, false) && !has('```html orca-visual\n<p>x</p>\n```', false))
})

test('awkward answers survive the user file and later entries', () => {
  const answers = [
    '# 제목\n\n---\nid: C1-1\nstatus: done\n---\n\n> 인용\n>> 두 번',
    '```md\n## 2026-01-01T00:00:00Z · 결정 · 00000000\n- 선택: B\n```',
    '~~~\n닫지 않은 울타리',
    '  앞뒤 공백  \n\n\n',
    '\n- 선택: B\n- 문서: x',
    '| a | b |\n|:--|--:|\n| 1 | 2 |\u2028끝',
    '> ',
    '<details>\n::orca-visual{file="x.html"}'
  ]
  const entries = answers.map((text, index) => ({ id: `0000000${index}`, at: '2026-12-23T13:20:00+09:00', kind: 'comment' as const, meta: { document: 'h' }, text }))
  assert.deepEqual(parseEntries(entries.map(formatEntry).join('')), entries)
})

test('hostile Markdown ends', () => {
  const start = Date.now()
  for (const bad of ['*a '.repeat(20_000), '['.repeat(50_000), '`'.repeat(50_000), '>'.repeat(20_000), '**a'.repeat(20_000), '- '.repeat(20_000), '|'.repeat(50_000), '- - '.repeat(9000), '~~a'.repeat(20_000), '_a '.repeat(20_000), '<b>'.repeat(20_000), '<b '.repeat(20_000), '<b></i>'.repeat(9000), '::orca-visual{'.repeat(9000), '\n::orca-visual{'.repeat(9000), '**가('.repeat(9000), '&#'.repeat(20_000), 'a\n\n'.repeat(80_000) + '::orca-visual{file="a"}', '::orca-visual{file="a"}\n'.repeat(9000)]) {
    const from = Date.now()
    parseMarkdown(bad, { visuals: true })
    assert.ok(Date.now() - from < 2000, `${bad.slice(0, 16)}: ${Date.now() - from} ms`)
  }
  assert.ok(Date.now() - start < 8000, `took ${Date.now() - start} ms`)
})

test('an HTML page is boxed in, and only its height gets out', () => {
  assert.equal(SANDBOX, 'allow-scripts')
  const theme = themeOf((name) => (name === '--orca-background' ? '#111' : name === '--orca-border' ? 'red}</style><script>' : ''), true)
  const page = frameDocument('<p>x</p>', theme)
  assert.ok(page.indexOf('Content-Security-Policy') < page.indexOf('<script') && page.indexOf('<script') < page.indexOf('<p>x'))
  assert.match(page, /default-src 'none'/)
  assert.ok(!/https?:|unsafe-eval|allow-same-origin/.test(page))
  assert.ok(theme.css.includes('--background:#111;') && !theme.css.includes('red'))
  const frame = {}
  const from = (data: unknown, source: unknown = frame, origin = 'null') => heightFrom({ source, origin, data }, frame)
  const good = { type: 'task-docs-visual', height: 240.2 }
  assert.equal(from(good), 241)
  assert.equal(from({ ...good, height: 1e9 }), MAX_HEIGHT)
  for (const height of [NaN, Infinity, '240', null, {}]) assert.equal(from({ ...good, height }), null)
  for (const data of [null, 'x', 5, {}, { orca: 1, kind: 'request' }, { type: 'answer.add', height: 5 }]) assert.equal(from(data), null)
  assert.equal(from(good, {}), null)
  assert.equal(from(good, frame, 'https://a.invalid'), null)
  assert.equal(heightFrom({ source: null, origin: 'null', data: good }, null), null)
})

const questions = (body: string) => parseBlocks(body).flatMap((block) => ('question' in block ? [block.question] : []))

test('questions: three forms, their options, and the text around them', () => {
  const body = parseTask(readFileSync(join(import.meta.dirname, 'fixtures/tasks/T1/C1-2.md'), 'utf8'), 'C1-2').body
  const blocks = parseBlocks(body)
  assert.deepEqual(blocks.map((block) => ('text' in block ? 'text' : block.question.form)), ['text', 'one', 'many', 'text', 'text'])
  const [where, what, words] = questions(body)
  assert.deepEqual([where!.name, what!.name, words!.name], ['알림 위치', '알림에 넣을 것', '실패했을 때의 문구'])
  assert.deepEqual(where!.options[0], { key: 'A', text: '툴바 아래에 한 줄로 표시\n- 글을 가리지 않습니다.\n- 높이가 `32px` 필요합니다.', recommended: true })
  assert.deepEqual(what!.options.map(({ key, recommended }) => [key, recommended]), [['A', true], ['B', true], ['C', undefined], ['D', undefined]])
  assert.match(what!.after, /오류 이름을 씁니다/)
  assert.match(words!.before, /> 저장하지 못했습니다/)
  assert.ok(questions(body).every(({ errors }) => errors.length === 0))
  // Nothing written is lost between the pieces.
  assert.deepEqual(blocks.flatMap((block) => ('text' in block ? [block.text] : [])).join('\n').includes('아직 없습니다.'), true)
})

test('questions: only the last list is the options, and code or other headings are not questions', () => {
  const [one] = questions('# 가 [하나선택]\n- 참고: x\n- 비고: y\n\n글\n\n- **A**: 하나\n이어진 줄\n\n  둘째 문단\n- **B** (추천): 둘\n\n끝')
  assert.deepEqual(one!.options, [{ key: 'A', text: '하나\n이어진 줄\n\n둘째 문단' }, { key: 'B', text: '둘', recommended: true }])
  assert.match(one!.before, /참고: x/)
  assert.equal(one!.after.trim(), '끝')
  assert.deepEqual(questions('```\n## 질문: 가 [하나 선택]\n```\n## 질문\n\n## 할 일 [중요]\n\n## [링크](a.md)\n\n글 [직접 답]'), [])
  assert.deepEqual(questions('## 질문 1: 가 [직접 답]\n### 안\nx\n## 나 [직접 답]').map(({ name }) => name), ['가', '나'])
})

test('questions: a malformed form says what is wrong and keeps all its text', () => {
  const wrong = (body: string, reason: RegExp) => {
    const question = questions(body).find(({ errors }) => errors.length)!
    assert.match(question.errors.join(' '), reason)
    assert.deepEqual(question.options, [])
    assert.equal(`## ${body.split('\n')[0]!.slice(3)}\n${question.before}`.includes(body.split('\n').at(-1)!), true)
  }
  wrong('## 질문: 가 [복수 선택]\n- A: 하나\n- B: 둘', /없는 답 형식/)
  wrong('## 질문: 가 [하나 선택]\n글', /선택지가 없습니다/)
  wrong('## 질문: 가 [하나 선택]\n- A: 하나', /두 개 이상/)
  wrong('## 질문: 가 [하나 선택]\n- A: 하나\n- A: 둘\n- B: 셋', /두 번/)
  wrong('## 질문: 가 [여러 개 선택]\n- A: 하나\n- B: 둘\n- 기호 없는 항목', /기호가 없는/)
  wrong('## 질문: 가 [하나 선택]\n- A: 하나\n- B:', /설명이 없습니다/)
  wrong('## 질문: 가 [직접 답]\n### 나 [하나 선택]\n- A: 하나', /안에 다른 질문/)
  wrong('## 가 [직접 답]\n\n## 가 [직접 답]\nx', /두 번/)
})

test('an answer names its choices in one line each', () => {
  const options = [{ key: 'A', text: '**하나**\n- 선택: B\u2028## x' }, { key: 'B', text: '둘' }]
  const meta = { question: '가: 나', ...choiceMeta(['B', 'A'], options) }
  assert.deepEqual(meta, { question: '가: 나', choice: 'A, B', 'choice A': '**하나** - 선택: B ## x', 'choice B': '둘' })
  const entry = { id: 'a1b2c3d4', at: '2026-12-23T13:20:00+09:00', kind: 'decision' as const, meta, text: '' }
  assert.deepEqual(parseEntries(formatEntry(entry)), [entry])
  assert.deepEqual(choiceMeta([], options), { choice: '직접 답' })
})

test('hostile questions end', () => {
  for (const bad of ['# a [직접 답]\n'.repeat(12_000), '# a [하나 선택]\n- A: x\n'.repeat(8000), '- A: x\n'.repeat(30_000), '# ['.repeat(80_000), `# ${'['.repeat(100_000)}]`, `# a${' '.repeat(100_000)}x`, `- A${' '.repeat(100_000)}x`]) {
    const from = Date.now()
    parseBlocks(bad)
    parseOptions(`## 선택지\n${bad}`)
    assert.ok(Date.now() - from < 2000, `${bad.slice(0, 16)}: ${Date.now() - from} ms`)
  }
})

test('board columns: filters, waiting decisions and groups', () => {
  const task = (id: string, fields = {}, open = 0): Summary => ({ id, fields, error: '', open, undelivered: null })
  const tasks = [task('C10-1', { status: 'todo', tags: 'a' }), task('C2-1', { status: 'todo', agent: 'x' }), task('U2-1', {}, 1), task('U2-2'), task('C2-2', { status: '?' }), task('T2', { status: 'todo', title: '둘' })]
  const none = { tag: '', agent: '', parent: '' }
  const ids = (group: 'status' | 'parent', filters = none) => columns(tasks, group, filters).map((column) => [column.key, ...column.tasks.map(({ id }) => id)])
  assert.deepEqual(ids('status'), [[':waiting', 'U2-1'], ['todo', 'T2', 'C2-1', 'C10-1'], ['doing'], ['review'], ['blocked'], ['done', 'U2-2'], [':other', 'C2-2']])
  assert.deepEqual(ids('parent'), [['T2', 'T2', 'C2-1', 'C2-2', 'U2-1', 'U2-2'], ['T10', 'C10-1']])
  assert.deepEqual(ids('parent', { ...none, tag: 'a' }), [['T10', 'C10-1']])
  assert.deepEqual(ids('parent', { ...none, agent: 'x', parent: 'T2' }), [['T2', 'C2-1']])
})

test('reads the English forms too', () => {
  const [one] = parseBlocks('## Question: Where [Choose one]\n- A (recommended): x\n- B: y').flatMap((block) => ('question' in block ? [block.question] : []))
  assert.deepEqual([one!.name, one!.form, one!.errors, one!.options[0]], ['Where', 'one', [], { key: 'A', text: 'x', recommended: true }])
  const names = (body: string) => parseBlocks(body).flatMap((block) => ('question' in block ? [[block.question.name, block.question.errors.length]] : []))
  assert.deepEqual(names('## Question 2: Where [chose one]\n## Question [open answer]'), [['Where', 1], ['Question', 0]])
  assert.deepEqual(names('## Questions [draft]\n## Question marks [1]'), [])
  assert.deepEqual(parseOptions('## Options\n- A: x\n- B: y').map(({ key }) => key), ['A', 'B'])
})
