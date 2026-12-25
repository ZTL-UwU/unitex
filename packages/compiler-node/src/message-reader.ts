/** Far more than the two headers that there are. */
const maxHeaderBytes = 4096

/**
 * Cuts what a language server prints into its messages: a header with the
 * length, an empty line, and JSON. The returned function takes what arrives, in
 * pieces of any size, and throws if that is not such a message or a larger one.
 */
export function messageReader(
  onMessage: (message: unknown) => void,
  maxBytes: number
): (chunk: Uint8Array) => void {
  let chunks: Uint8Array[] = []
  let size = 0
  /** Of the message whose header has been read. */
  let expected: number | null = null

  return (chunk) => {
    chunks.push(chunk)
    size += chunk.length
    while (size > 0 && (expected === null || size >= expected)) {
      const all = Buffer.concat(chunks)
      let rest: Buffer
      if (expected === null) {
        const end = all.indexOf("\r\n\r\n")
        if ((end < 0 ? size : end) > maxHeaderBytes)
          throw new Error("No header")
        chunks = [all]
        if (end < 0) return
        const header = all.toString("latin1", 0, end)
        const length = /^content-length: *(\d{1,15})$/im.exec(header)?.[1]
        if (!length) throw new Error("No length")
        expected = Number(length)
        if (expected > maxBytes) throw new Error("Too long a message")
        rest = all.subarray(end + 4)
      } else {
        const message: unknown = JSON.parse(all.toString("utf8", 0, expected))
        rest = all.subarray(expected)
        expected = null
        onMessage(message)
      }
      chunks = [rest]
      size = rest.length
    }
  }
}

export function frame(message: object): Buffer {
  const body = Buffer.from(JSON.stringify(message))
  return Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),
    body,
  ])
}
