/**
 * How many objects are on their way at once. Browsers open six connections to a
 * server without HTTP/2, and the engine's own requests need one. The server also
 * counts all people behind one address together.
 */
const parallel = 5
/** After so many ms without a single byte, the engine tries by itself. */
const patience = 3000

export interface LoadRequest {
  role: "ahead"
  url: string
  hashes: string[]
}

/**
 * Puts objects into the browser's cache. It ends at the first problem, and never
 * throws. Nobody checks the bytes here, because the engine's worker does so when it
 * uses them.
 *
 * This belongs into a worker of its own, which ends afterwards: Chromium keeps in
 * memory what a page has loaded.
 */
export async function loadObjects(
  { url, hashes }: LoadRequest,
  onLoaded: (hash: string) => void
): Promise<void> {
  const waiting = [...hashes]
  const controller = new AbortController()
  const { signal } = controller
  let lastByte = performance.now()
  const hear = () => void (lastByte = performance.now())
  const check = setInterval(() => {
    if (performance.now() - lastByte > patience) controller.abort()
  }, 500)

  const next = async (): Promise<void> => {
    const hash = waiting.shift()
    if (!hash || signal.aborted) return
    const response = await fetch(url + hash, { signal })
    if (!response.ok) throw new Error(`Answered with ${response.status}`)
    // Read to the end, or the browser would not keep it.
    await response.body!.pipeTo(new WritableStream({ write: hear }))
    onLoaded(hash)
    return next()
  }
  try {
    await Promise.all(Array.from({ length: parallel }, next))
  } catch {
    // The engine loads the rest.
  } finally {
    clearInterval(check)
    controller.abort()
  }
}
