import { packFile } from "./node-engine.ts"

const bytes = (value: number, count: number) =>
  Array.from(
    { length: count },
    (_, i) => Math.floor(value / 256 ** (count - 1 - i)) % 256
  )

/**
 * A font for a project, `virtual.tfm` and `virtual.vf`, whose characters all
 * come from Computer Modern. TeX's older font packages are made like that.
 */
export function virtualFont() {
  const real = "cmr10"
  const tfm = packFile(`${real}.tfm`)
  const view = new DataView(tfm.buffer, tfm.byteOffset)
  const short = (at: number) => view.getUint16(at * 2)
  const [header, first, last] = [short(1), short(2), short(3)]
  const checksum = Array.from(tfm.subarray(24, 28))
  const infos = 24 + header * 4
  const widths = infos + (last - first + 1) * 4
  const characters = Array.from({ length: last - first + 1 }, (_, i) => {
    const width = widths + tfm[infos + i * 4]! * 4
    // The packet: its length, the character, its width, and "set" as DVI.
    const set = [128, first + i]
    return [
      set.length,
      first + i,
      ...tfm.subarray(width + 1, width + 4),
      ...set,
    ]
  }).flat()
  const size = Array.from(tfm.subarray(28, 32))
  const vf = [
    ...[247, 202, 0, ...checksum, ...size],
    ...[243, 0, ...checksum, ...bytes(2 ** 20, 4), ...size],
    ...[0, real.length, ...new TextEncoder().encode(real)],
    ...characters,
    248,
  ]
  while (vf.length % 4 > 0) vf.push(248)
  return { "virtual.tfm": tfm, "virtual.vf": Uint8Array.from(vf) }
}
