/** Calls `onTick(from)` now, then every second down to 1, then `onDone` a second after that. */
export function startCountdown(opts: { from: number; onTick: (n: number) => void; onDone: () => void }): {
  cancel(): void
} {
  let timer: ReturnType<typeof setTimeout>
  const step = (n: number) => {
    if (n < 1) return opts.onDone()
    opts.onTick(n)
    timer = setTimeout(() => step(n - 1), 1000)
  }
  step(opts.from)
  return { cancel: () => clearTimeout(timer) }
}
