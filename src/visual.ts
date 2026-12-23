// An HTML page inside a document, as Orca chat shows one. The page is untrusted code: it runs in
// an iframe with an opaque origin and no network, and can tell the board only how tall it is.

/** Never add allow-same-origin: it would hand the page the plugin's origin and its bridge. */
export const SANDBOX = 'allow-scripts'

const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "form-action 'none'",
  "base-uri 'none'"
].join('; ')

/** Orca chat's token names, from the variables Orca gives plugin frames. */
const TOKENS = [
  'background', 'foreground', 'card', 'card-foreground', 'popover', 'popover-foreground', 'primary',
  'primary-foreground', 'secondary', 'secondary-foreground', 'muted', 'muted-foreground', 'accent',
  'accent-foreground', 'destructive', 'destructive-foreground', 'border', 'input', 'ring', 'radius',
  'font-sans', 'font-mono'
]
// Plugin frames get no chart colours; these read on light and dark.
const CHART = ['#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#ef4444']

export type Theme = { dark: boolean; css: string }

export function themeOf(read: (name: string) => string, dark: boolean): Theme {
  const lines = TOKENS.map((name) => [name, read(`--orca-${name}`).trim()] as const)
    // A value goes into a <style>; one that could end it is dropped.
    .filter(([, value]) => value && !/[<>{};]/.test(value))
    .map(([name, value]) => `--${name}:${value};`)
  const chart = CHART.map((color, index) => `--chart-${index + 1}:${color};`)
  return { dark, css: `:root{color-scheme:${dark ? 'dark' : 'light'};${lines.join('')}${chart.join('')}}` }
}

const MIN = 24
export const MAX_HEIGHT = 4000
const MARK = 'task-docs-visual'

// Runs before the page's own scripts. It is only a convenience: the page may rewrite all of it.
const BOOT = `(()=>{const up=parent,style=document.getElementById('${MARK}');let last=0;
const tell=()=>{const b=document.body;if(!b)return;const h=Math.ceil(b.getBoundingClientRect().height);if(h!==last){last=h;up.postMessage({type:'${MARK}',height:h},'*')}};
addEventListener('message',(e)=>{if(e.source===up&&e.data&&e.data.type==='${MARK}-theme'){style.textContent=e.data.css;document.documentElement.className=e.data.dark?'dark':'light'}});
addEventListener('DOMContentLoaded',()=>{new ResizeObserver(tell).observe(document.body);tell()});addEventListener('load',tell)})()`

const BASE =
  'html{background:transparent;overflow-x:auto}body{display:flow-root;margin:0;color:var(--foreground);font:14px/1.55 var(--font-sans,system-ui)}'

/** The policy comes first, so nothing in the page can run or load ahead of it. */
export function frameDocument(html: string, theme: Theme): string {
  return (
    `<!doctype html><html class="${theme.dark ? 'dark' : 'light'}"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<style id="${MARK}">${theme.css}</style><style>${BASE}</style><script>${BOOT}</script>${html}`
  )
}

export const themeMessage = (theme: Theme) => ({ type: `${MARK}-theme`, ...theme })

/** The height a frame asks for, or null for any message that is not exactly that. */
export function heightFrom(
  event: { source: unknown; origin: string; data: unknown },
  frame: unknown
): number | null {
  if (!frame || event.source !== frame || event.origin !== 'null') {
    return null
  }
  const data = event.data as { type?: unknown; height?: unknown } | null
  if (typeof data !== 'object' || data === null || data.type !== MARK) {
    return null
  }
  const { height } = data
  return typeof height === 'number' && Number.isFinite(height)
    ? Math.min(MAX_HEIGHT, Math.max(MIN, Math.ceil(height)))
    : null
}
