// Upload only the objects reachable from this release. No mutable "latest"
// pointer, and no manifest if the first copy failed or a local file is bad.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"
import { sha } from "./engine.mjs"

export function publish(folder, remote, execute) {
  if (!remote)
    throw new Error("Pass the bundle folder and an rclone destination")
  const read = (name) => readFileSync(join(folder, name))
  function verified(hash) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Invalid object hash")
    const bytes = read(hash)
    if (sha(bytes) !== hash) throw new Error("Corrupt object " + hash)
    return bytes
  }
  const version = read("version").toString().trim()
  const manifest = JSON.parse(verified(version))
  if (manifest.schema !== 1) throw new Error("Unknown bundle schema")
  const index = JSON.parse(gunzipSync(verified(manifest.index)))
  const hashes = new Set([
    manifest.index,
    manifest.licences,
    ...index.map(([hash]) => hash),
  ])
  for (const hash of hashes) verified(hash)

  function copy(names) {
    execute(
      "rclone",
      [
        "copy",
        folder,
        remote,
        "--files-from-raw",
        "-",
        // Also replaces one that is there and damaged.
        "--checksum",
        "--s3-no-check-bucket",
        "--header-upload",
        "Content-Type: application/octet-stream",
        "--header-upload",
        "Cache-Control: public, max-age=31536000, immutable",
      ],
      { input: names.join("\n") + "\n", stdio: ["pipe", "inherit", "inherit"] }
    )
  }
  copy([...hashes])
  copy([version])
  return version
}

if (import.meta.main)
  console.log(publish(process.argv[2], process.argv[3], execFileSync))
