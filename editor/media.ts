// Images and HTML pages in a document.
import { t } from '../src/lang'
import { SANDBOX, frameDocument, heightFrom, themeMessage, themeOf } from '../src/visual'

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '') =>
  Object.assign(document.createElement(tag), { className, textContent: text })

const message = (error: unknown) => (error as Error).message || t('Unknown error.', '알 수 없는 오류입니다.')

/** Escape closes the enlarged view first, before the document. */
function onEscape(close: () => void): () => void {
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopImmediatePropagation()
      close()
    }
  }
  window.addEventListener('keydown', key, true)
  return () => window.removeEventListener('keydown', key, true)
}

const pictures = new Set<HTMLImageElement>()

export function drawImage(alt: string, file: string | undefined, load: (path: string) => Promise<Blob>): HTMLElement {
  const note = (text: string) => element('span', 'media-note', text)
  const label = alt || t('no description', '설명 없음')
  if (file === undefined) {
    return note(t(`Image (${label}): this kind of address is not shown.`, `이미지(${label}): 이 주소 형식은 보여 주지 않습니다.`))
  }
  const waiting = note(t(`Loading image: ${file}`, `이미지 불러오는 중: ${file}`))
  const failed = (reason: string) => note(t(`Cannot show the image (${label}). ${file}: ${reason}`, `이미지를 보여 줄 수 없습니다(${label}). ${file}: ${reason}`))
  void load(file).then(
    async (blob) => {
      if (!blob.type.startsWith('image/')) {
        throw new Error(t('This is not an image file.', '이미지 파일이 아닙니다.'))
      }
      // Only ever an <img>: scripts and links in an SVG stay dead there.
      const image = Object.assign(new Image(), { alt, src: URL.createObjectURL(blob) })
      try {
        await image.decode()
      } catch {
        URL.revokeObjectURL(image.src)
        throw new Error(t('The file is damaged or not an image.', '파일이 손상됐거나 이미지가 아닙니다.'))
      }
      const button = element('button', 'picture')
      button.type = 'button'
      button.title = t('Enlarge', '크게 보기')
      button.append(image)
      button.onclick = () => {
        const zoom = element('button', 'zoom')
        zoom.setAttribute('aria-label', t(`Close ${label}`, `${label} 닫기`))
        zoom.append(image.cloneNode())
        const close = () => {
          stop()
          zoom.remove()
          button.focus()
        }
        const stop = onEscape(close)
        zoom.onclick = close
        document.body.append(zoom)
        zoom.focus()
      }
      waiting.replaceWith(button)
      // Give back the images of documents that are no longer shown.
      for (const old of pictures) {
        if (!old.isConnected) {
          URL.revokeObjectURL(old.src)
          pictures.delete(old)
        }
      }
      pictures.add(image)
    }
  ).catch((error) => waiting.replaceWith(failed(message(error))))
  return waiting
}

const theme = () => {
  const style = getComputedStyle(document.documentElement)
  return themeOf((name) => style.getPropertyValue(name), document.documentElement.classList.contains('dark'))
}

const frames = new Set<HTMLIFrameElement>()
const live = () => [...frames].filter((frame) => frame.isConnected || !frames.delete(frame))

window.addEventListener('message', (event) => {
  for (const frame of live()) {
    const height = heightFrom(event, frame.contentWindow)
    if (height !== null) {
      frame.style.height = `${height}px`
    }
  }
})
orca.on('theme', () => {
  // "*": the page's origin is opaque and has no name. Colours are all this carries.
  for (const frame of live()) {
    frame.contentWindow?.postMessage(themeMessage(theme()), '*')
  }
})

export function drawVisual(title: string, source: string | Promise<string>, file: string): HTMLElement {
  const box = element('div', 'visual')
  const caption = element('div', 'cap')
  const larger = element('button', '', t('Enlarge', '크게 보기'))
  larger.type = 'button'
  caption.append(element('span', '', title), larger)
  box.append(caption)
  let stop: (() => void) | null = null
  // The same frame is stretched, not remade, so the page keeps its state.
  larger.onclick = () => {
    const large = box.classList.toggle('large')
    larger.textContent = large ? t('Close', '닫기') : t('Enlarge', '크게 보기')
    stop?.()
    stop = large ? onEscape(() => larger.click()) : null
  }
  const run = (html: string) => {
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', SANDBOX)
    frame.setAttribute('referrerpolicy', 'no-referrer')
    frame.title = title
    frame.srcdoc = frameDocument(html, theme())
    frames.add(frame)
    box.append(frame)
  }
  if (typeof source === 'string') {
    run(source)
  } else {
    source.then(run, (error) => {
      larger.remove()
      box.append(element('span', 'media-note', t('Cannot show the HTML. ', 'HTML을 보여 줄 수 없습니다. ') + `${file}: ${message(error)}`))
    })
  }
  return box
}
