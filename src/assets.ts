// Files a task document shows: images and HTML pages. The path comes from the document, so it is
// untrusted: it must end, after every symlink, at a regular file inside the checkout.
import * as fs from 'node:fs'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { StoreError, folderOf } from './store'

const IMAGES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml'
}
export const MAX_IMAGE = 8 * 1024 * 1024
export const MAX_HTML = 512 * 1024
/** Orca caps an answer at 1 MiB; this is 800 KB once in base64. */
const CHUNK = 600 * 1024

export type Asset = { mime: string; size: number; stamp: string; data: string }

export function readAsset(root: string, id: string, path: string, offset = 0): Asset {
  const refuse = (message: string) => new StoreError('not_permitted', message)
  let local: string
  try {
    local = decodeURIComponent(path)
  } catch {
    local = path
  }
  if (!local || isAbsolute(local) || /[\0\\]|^[a-z][a-z\d+.-]*:/i.test(local)) {
    throw refuse('문서에서 시작하는 상대 경로만 쓸 수 있습니다.')
  }
  const mime = extname(local).toLowerCase() === '.html' ? 'text/html' : IMAGES[extname(local).toLowerCase()]
  if (!mime) {
    throw refuse('png, jpg, gif, webp, svg, html 파일만 보여 줍니다.')
  }
  const top = fs.realpathSync(root)
  const inside = (target: string) => {
    const way = relative(top, target)
    return way !== '' && way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way)
  }
  const asked = resolve(fs.realpathSync(folderOf(root, id)), local)
  // Before touching the disk, so a document cannot learn which files exist elsewhere.
  if (!inside(asked)) {
    throw refuse('프로젝트 폴더 밖의 파일은 열지 않습니다.')
  }
  let real: string
  try {
    real = fs.realpathSync(asked)
  } catch {
    throw new StoreError('invalid_params', '파일이 없습니다.')
  }
  if (!inside(real)) {
    throw refuse('프로젝트 폴더 밖의 파일은 열지 않습니다.')
  }
  // A link may not turn some other file into an "image".
  if (extname(real).toLowerCase() !== extname(local).toLowerCase()) {
    throw refuse('다른 종류의 파일을 가리키는 링크입니다.')
  }
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  const fd = fs.openSync(real, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd)
    const limit = mime === 'text/html' ? MAX_HTML : MAX_IMAGE
    if (!stat.isFile()) {
      throw refuse('일반 파일이 아닙니다.')
    }
    if (stat.size > limit) {
      const [size, most] = [stat.size, limit].map((bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`)
      throw new StoreError('too_large', `파일이 너무 큽니다(${size}, 최대 ${most}).`)
    }
    if (!Number.isInteger(offset) || offset < 0) {
      throw new StoreError('invalid_params', '읽을 위치가 틀립니다.')
    }
    const buffer = Buffer.alloc(Math.max(0, Math.min(CHUNK, stat.size - offset)))
    const read = fs.readSync(fd, buffer, 0, buffer.length, offset)
    return {
      mime,
      size: stat.size,
      stamp: `${stat.ino}.${stat.size}.${stat.mtimeMs}`,
      data: buffer.subarray(0, read).toString('base64')
    }
  } finally {
    fs.closeSync(fd)
  }
}
