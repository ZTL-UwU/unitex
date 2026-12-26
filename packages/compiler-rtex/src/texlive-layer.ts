import type { Spill } from "./store.ts"
import type { LowerLayer, Reader } from "./store.ts"
import type { Texlive } from "./texlive.ts"

/**
 * TeX Live as files. An object of the bundle has one large file or many small ones.
 * It is loaded when TeX reads the first of them, and goes where the spill puts it.
 */
export function texliveLayer(texlive: Texlive, spill: Spill): LowerLayer {
  const packs = new Map<number, Reader>()
  return {
    find(path) {
      const found = texlive.find(path)
      if (!found || found === "folder") return found
      const { pack, offset, size } = found
      const read: Reader = (from, to) => {
        let data = packs.get(pack)
        if (!data) {
          data = spill(texlive.unpack(pack))
          packs.set(pack, data)
        }
        return data(offset + from, offset + Math.min(to, size))
      }
      return { size, read }
    },
    list: (path) => texlive.list(path) ?? [],
  }
}
