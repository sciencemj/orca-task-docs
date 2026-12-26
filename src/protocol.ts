// What the board and its worker say to each other.
import type { Asset } from './assets'
import type { ColumnDef } from './columns'
import type { Delivery } from './delivery'
import type { EditableKey, Entry, EntryKind, Question } from './tasks'

export type Place = { id: string; label: string }
type Lang = { lang?: string }
export type Where = Lang & { workspaceId: string }

export type Summary = {
  id: string
  /** Only what a card shows: title, status, agent, tags. */
  fields: Record<string, string>
  /** What is wrong with the file, or ''. */
  error: string
  /** Questions still waiting for the owner. */
  open: number
  /** The newest answer that is saved but not delivered. */
  undelivered: Delivery['state'] | null
}
export type Problem = { path: string; reason: string }
export type Board =
  | { rev: string; unchanged: true }
  | {
      rev: string
      unchanged: false
      place: Place
      places: Place[]
      project: string
      dir: string
      exists: boolean
      /** The first ones; `board.more` gives the rest, up to `total`. */
      tasks: Summary[]
      total: number
      problems: Problem[]
      /** The built-in ones unless tasks/columns.json says otherwise. */
      columns: ColumnDef[]
      /** Names the file the columns came from; give it back to `columns.set`. */
      columnsVersion: string
      /** T ids of finished tasks that have been quiet for a month and were not loaded. */
      old: string[]
    }
export type SavedEntry = Entry & { delivery: Delivery | null }
/** `hash` names this exact text of the question; `answer` is the last one given to it. */
export type Asked = Question & { hash: string; answer: string | null }
export type Doc = {
  id: string
  hash: string
  body: string
  /** The body again when it has questions, cut at each of them. */
  blocks: ({ text: string } | { question: Asked })[]
  open: number
  /** The whole file, for one that does not parse. */
  raw: string
  fields: Record<string, string>
  errors: string[]
  entries: SavedEntry[]
}

declare module 'orca' {
  interface PluginRequests {
    'board.load': { input: Lang & { workspaceId?: string; rev?: string; all?: boolean }; output: Board }
    'board.more': { input: Lang & { rev: string; from: number }; output: { tasks: Summary[] } }
    'place.set': { input: Where; output: { ok: true } }
    /** Writes tasks/columns.json as a whole. Task documents are not touched. */
    'columns.set': {
      input: Where & { from: string; columns: ColumnDef[] }
      output: { columns: ColumnDef[]; version: string }
    }
    'doc.get': { input: Where & { id: string }; output: Doc }
    /** A piece of a file named in document `id`; ask again from `offset` until `size` is read. */
    'asset.get': { input: Where & { id: string; path: string; offset: number }; output: Asset }
    'field.set': {
      input: Where & { id: string; key: EditableKey; from: string; to: string }
      output: { ok: true }
    }
    'answer.add': {
      input: Where & {
        id: string
        kind: Exclude<EntryKind, 'change'>
        choices?: string[]
        text: string
        /** Of the question being answered, or of the document. */
        hash: string
        question?: string
      }
      output: { entryId: string }
    }
    /** Answers to several questions of one document: saved together and sent as one message. */
    'answer.all': {
      input: Where & {
        id: string
        answers: { question: string; hash: string; choices: string[]; text: string }[]
      }
      output: { entryIds: string[] }
    }
    'answer.retry': { input: Where & { id: string; entryId: string }; output: { ok: true } }
  }
}
