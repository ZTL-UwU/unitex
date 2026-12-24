/** Makes a tar archive. Names over 100 characters are cut, as in `ustar`. */
export function tar(
  files: Record<string, string | Uint8Array>,
  type = "0"
): Uint8Array {
  const blocks = Object.entries(files).flatMap(([name, content]) => {
    const data =
      typeof content === "string" ? new TextEncoder().encode(content) : content
    const padding = (512 - (data.length % 512)) % 512
    return [header(name, data.length, type), data, new Uint8Array(padding)]
  })
  return join([...blocks, new Uint8Array(1024)])
}

export function header(name: string, size: number, type: string): Uint8Array {
  const block = new Uint8Array(512)
  const put = (text: string, at: number) =>
    block.set(new TextEncoder().encode(text), at)
  put(name.slice(0, 100), 0)
  put(`${size.toString(8).padStart(11, "0")}\0`, 124)
  put(" ".repeat(8), 148)
  put(type, 156)
  put("ustar\x0000", 257)
  const sum = block.reduce((sum, byte) => sum + byte, 0)
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148)
  return block
}

export function join(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0))
  let at = 0
  for (const part of parts) {
    all.set(part, at)
    at += part.length
  }
  return all
}
