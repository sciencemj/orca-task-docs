// Sends one message to an orchestration Run. The orca CLI only accepts mail from inside an Orca
// terminal, so a short background terminal runs the send and leaves its result in a file.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { t } from './lang'
import { ID, RUN } from './tasks'

export type Delivery = {
  state: 'sending' | 'sent' | 'failed' | 'unknown'
  at: number
  messageId?: string
  error?: string
}
export type Outcome = Omit<Delivery, 'at'>

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

/** Everything variable is an id with a fixed shape or a path we made; the text is in body.txt. */
export function sendScript(run: string, id: string, dir: string): string {
  if (!RUN.test(run) || !ID.test(id)) {
    throw new Error(t('The run or task ID is malformed.', 'run 또는 작업 ID 형식이 틀립니다.'))
  }
  const file = (name: string) => quote(join(dir, name))
  return [
    `orca orchestration send --to run:${run} --type handoff --subject 'Task Docs ${id}' \\`,
    `  --body-file ${file('body.txt')} --json > ${file('out.txt')} 2>&1`,
    `echo $? > ${file('code.tmp')} && mv ${file('code.tmp')} ${file('code.txt')}`,
    ''
  ].join('\n')
}

export function readOutcome(code: string, output: string): Outcome {
  const line = output.split('\n').find((candidate) => candidate.startsWith('{'))
  let answer: any
  try {
    answer = JSON.parse(line ?? output)
  } catch {
    answer = undefined
  }
  if (code.trim() === '0' && answer?.ok) {
    const id = answer.result?.message?.id ?? answer.result?.messageId ?? answer.result?.id
    return { state: 'sent', ...(typeof id === 'string' ? { messageId: id } : {}) }
  }
  const reason = answer?.error?.message ?? output.trim() ?? ''
  return { state: 'failed', error: String(reason || `${t('exit code', '종료 코드')} ${code.trim()}`).slice(0, 400) }
}

export async function deliver(
  orca: Pick<OrcaWorkerApi, 'host' | 'log'>,
  message: { workspaceId: string; run: string; id: string; body: string },
  timeoutMs = 45_000
): Promise<Outcome> {
  const dir = await mkdtemp(join(tmpdir(), 'task-docs-'))
  let terminalId: string | undefined
  try {
    await writeFile(join(dir, 'send.sh'), sendScript(message.run, message.id, dir), { mode: 0o600 })
    await writeFile(join(dir, 'body.txt'), message.body, { mode: 0o600 })
    ;({ terminalId } = await orca.host.call('terminal.create', {
      workspaceId: message.workspaceId,
      title: `Task Docs ${message.id}`,
      command: `sh ${quote(join(dir, 'send.sh'))}`
    }))
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const code = await readFile(join(dir, 'code.txt'), 'utf8').catch(() => null)
      if (code !== null) {
        return readOutcome(code, await readFile(join(dir, 'out.txt'), 'utf8'))
      }
      if (Date.now() > deadline) {
        return { state: 'unknown', error: t('The terminal did not answer in time.', '터미널에서 제때 답이 오지 않았습니다.') }
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  } catch (error) {
    // After the terminal opened, the send may have gone through.
    return { state: terminalId ? 'unknown' : 'failed', error: String((error as Error).message) }
  } finally {
    if (terminalId) {
      await orca.host.call('terminal.close', { terminalId }).catch((error) => {
        orca.log(`could not close ${terminalId}: ${(error as Error).message}`)
      })
    }
    await rm(dir, { recursive: true, force: true })
  }
}
