/**
 * Reads a single file of the package bundle, for BibTeX. The engine reads the
 * bundle too, but has no way to hand a file out.
 *
 * A bundle is a 66-byte header and then gzip blobs. One of them is the index,
 * with a line `offset gzipLength length hash path` for each file.
 */
export async function readFromBundle(
  url: string,
  name: string
): Promise<Uint8Array | null> {
  const header = new DataView(await range(url, 0, 66))
  const indexOffset = Number(header.getBigUint64(18, true))
  const indexLength = header.getUint32(26, true)
  const index = await unzip(await range(url, indexOffset, indexLength))
  const line = findLine(new TextDecoder().decode(index), name)
  if (!line) return null
  const [offset, length] = line.split(" ").map(Number)
  return unzip(await range(url, offset!, length!))
}

function findLine(index: string, name: string): string | null {
  const end = index.indexOf(`/${name}\n`)
  if (end === -1) return null
  return index.slice(index.lastIndexOf("\n", end) + 1, end)
}

async function range(url: string, offset: number, length: number) {
  const last = offset + length - 1
  const response = await fetch(url, {
    headers: { range: `bytes=${offset}-${last}` },
  })
  if (response.status !== 206) throw new Error(`${response.status} for ${url}`)
  return response.arrayBuffer()
}

async function unzip(data: ArrayBuffer): Promise<Uint8Array> {
  const gzip = new DecompressionStream("gzip")
  const stream = new Blob([data]).stream().pipeThrough(gzip)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
