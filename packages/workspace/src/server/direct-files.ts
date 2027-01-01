import { hashContent, type Bytes } from "@unitex/project-model"

/** Some networks don't refuse an address, but never answer. */
const ANSWER_MS = 10_000
/** A download can be slow, but one that stands still has ended. */
const SILENCE_MS = 20_000
/** How long the server is asked instead after this way failed. */
const PAUSE_MS = 10 * 60_000

/**
 * Gets files from where the server keeps them, if it says where that is. Only
 * for a page of the server itself, whose policy allows that address.
 *
 * Answers with null if the file did not arrive, for whatever reason: a network
 * can block the address, or the bucket can refuse this page. Then the server
 * has to be asked for it.
 */
export function createDirectFiles() {
  let pausedUntil = 0

  async function get(url: string, hash: string): Promise<Response | null> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const waitFor = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(() => controller.abort(), ms)
    }
    waitFor(ANSWER_MS)
    try {
      const response = await fetch(`${url}?direct=1`, {
        // Signing out promises that no copy stays in the browser.
        cache: "no-store",
        signal: controller.signal,
      })
      if (!response.ok) {
        // What the server itself says is final.
        return response.redirected ? null : response
      }
      const chunks: Bytes[] = []
      const reader = response.body!.getReader()
      for (;;) {
        waitFor(SILENCE_MS)
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
      }
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer())
      // Something on the way can change it. The server's copy may be fine.
      return (await hashContent(bytes)) === hash ? new Response(bytes) : null
    } catch {
      return null
    } finally {
      clearTimeout(timer!)
    }
  }

  return async (url: string, hash: string): Promise<Response | null> => {
    if (Date.now() < pausedUntil) return null
    const response = await get(url, hash)
    if (!response) pausedUntil = Date.now() + PAUSE_MS
    return response
  }
}
