// Making elements.
type Child = globalThis.Node | string | null | false | undefined

export function h<K extends keyof HTMLElementTagNameMap>(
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

export type { Child }
