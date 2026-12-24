import { gzipSync } from "node:zlib"

/** A package's archive, as Typst's registry has them. */
export function archive(files: Record<string, string>): Buffer {
  const blocks = Object.entries(files).flatMap(([name, text]) => {
    const data = Buffer.from(text)
    const header = Buffer.alloc(512)
    header.write(name, 0)
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124)
    header.write(" ".repeat(8), 148)
    header.write("0", 156)
    header.write("ustar\x0000", 257)
    const sum = header.reduce((sum, byte) => sum + byte, 0)
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148)
    return [header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]
  })
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}

/** The archive of a package with one file. */
export const packageOf = (name: string, version: string, source: string) =>
  archive({
    "typst.toml": `[package]\nname = "${name}"\nversion = "${version}"\nentrypoint = "lib.typ"\n`,
    "lib.typ": source,
  })
