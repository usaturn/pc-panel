/** One gate is shared by all panels in this browser; other tabs still rely on server rate limits. */
export interface WriteGate { acquire(now: () => number, signal: AbortSignal): Promise<void> }
export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('接続を終了しました')); return }
    const abort = () => { clearTimeout(timer); reject(new Error('接続を終了しました')) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}
export function createWriteGate(): WriteGate {
  let tail: Promise<void> = Promise.resolve()
  let lastStart = -Infinity
  return { acquire(now, signal) {
    const turn = tail.then(async () => {
      if (signal.aborted) throw new Error('接続を終了しました')
      const delay = Math.max(0, lastStart + 3000 - now())
      if (delay) await wait(delay, signal)
      if (signal.aborted) throw new Error('接続を終了しました')
      lastStart = now()
    })
    tail = turn.catch(() => {})
    return turn
  } }
}
export const browserWriteGate = createWriteGate()

/** Debounce only schedules work. The controller owns durable status and flush barriers. */
export function createAutosave(run: () => Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    schedule() { if (timer) clearTimeout(timer); timer = setTimeout(() => { timer = undefined; void run() }, 1000) },
    cancel() { if (timer) clearTimeout(timer); timer = undefined },
  }
}
