// The storage adapter is synchronous because LuaHBTeX reads synchronously.
// R6 can put the same byte ranges into its worker's file store.
export function lookup(index) {
  const entries = new Map()
  for (const [hash, gzip, files] of index) {
    let offset = 0
    for (const [path, size] of files) {
      entries.set(path, { hash, gzip, offset, size })
      offset += size
    }
  }
  return entries
}

export function bundle(version, engine, fetchObject, digest, inflate) {
  const cache = new Map()
  function get(hash, gzip) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Invalid object hash")
    if (!cache.has(hash)) {
      const data = fetchObject(hash)
      if (digest(data) !== hash) throw new Error("Corrupt TeX Live object")
      cache.set(hash, gzip ? inflate(data) : data)
    }
    return cache.get(hash)
  }
  const json = (data) => JSON.parse(new TextDecoder().decode(data))
  const manifest = json(get(version, false))
  if (manifest.schema !== 1) throw new Error("Unknown TeX Live bundle schema")
  if (manifest.engine !== engine)
    throw new Error("LuaLaTeX format was dumped by a different engine")
  const entries = lookup(json(get(manifest.index, true)))
  cache.delete(manifest.index)
  const sizes = new Map()
  for (const [path, entry] of entries) sizes.set(path, entry.size)
  return {
    sizes,
    read(path) {
      const entry = entries.get(path)
      if (!entry) return undefined
      const { hash, gzip, offset, size } = entry
      return get(hash, gzip).subarray(offset, offset + size)
    },
  }
}
