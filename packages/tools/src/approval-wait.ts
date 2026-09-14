/** Stop waiting promptly without treating a late UI decision as authorization. */
export async function waitForApproval<T>(request: () => Promise<T>, signal: AbortSignal, cancelled: () => Error): Promise<T> {
  if (signal.aborted) throw cancelled()
  let onAbort: () => void = () => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(cancelled())
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const decision = await Promise.race([aborted, Promise.resolve().then(request)])
    if (signal.aborted) throw cancelled()
    return decision
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
