/** The licences of the Rust crates inside WebAssembly files, for the notices. */
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

interface Crate {
  name: string
  version: string
  repository: string | null
  manifest_path: string
}
interface License {
  name: string
  text: string
  used_by: { crate: Crate }[]
}

/**
 * Writes `file` in this folder. `builds` are the folders of crates, with the
 * features that they are built with. Needs Cargo and cargo-about.
 */
export function writeCrates(
  file: string,
  heading: string,
  builds: readonly (readonly [folder: string, features: string])[]
) {
  const licenses = builds.flatMap(([folder, features]) => {
    const answer = execFileSync(
      "cargo",
      [
        ...["about", "generate", "--format", "json", "--no-default-features"],
        ...["--features", features, "--config"],
        join(import.meta.dirname, "about.toml"),
        ...["--manifest-path", join(folder, "Cargo.toml")],
      ],
      {
        encoding: "utf8",
        maxBuffer: 2 ** 28,
        // The crates ask for a nightly toolchain.
        env: { ...process.env, RUSTC_BOOTSTRAP: "1" },
      }
    )
    return (JSON.parse(answer) as { licenses: License[] }).licenses
  })

  /** Texts that differ only in their line breaks are one. */
  const byText = new Map<string, { text: string; users: Set<string> }>()
  const crates = new Map<string, Crate>()
  for (const { text, used_by } of licenses) {
    const key = text.replace(/\s+/g, " ").trim()
    const entry = byText.get(key) ?? { text: text.trim(), users: new Set() }
    byText.set(key, entry)
    for (const { crate } of used_by) {
      const label = `${crate.name} ${crate.version}`
      crates.set(label, crate)
      entry.users.add(
        crate.repository ? `${label} (${crate.repository})` : label
      )
    }
  }
  // The Apache License asks to pass these on, and cargo-about leaves them out.
  // Crates from a Git repository keep theirs in the repository's root.
  for (const [label, { manifest_path }] of crates) {
    const checkout = /^.*\/git\/checkouts\/[^/]+\/[^/]+/.exec(
      manifest_path
    )?.[0]
    const folder = checkout ?? dirname(manifest_path)
    for (const file of readdirSync(folder)) {
      if (!/^notice/i.test(file)) continue
      const text = readFileSync(join(folder, file), "utf8").trim()
      const entry = byText.get(text) ?? { text, users: new Set() }
      byText.set(text, entry)
      entry.users.add(label)
    }
  }

  const line = "-".repeat(80)
  const sections = [...byText.values()]
    .map(({ text, users }) => ({ text, users: [...users].sort() }))
    .sort((a, b) => (a.users[0]! < b.users[0]! ? -1 : 1))
    .map(({ text, users }) => `${users.join("\n")}\n\n${text}\n`)
  writeFileSync(
    join(import.meta.dirname, file),
    heading +
      sections
        .join(`\n${line}\n\n`)
        .replace(/\r\n?/g, "\n")
        .replace(/[ \t]+$/gm, "")
  )
  console.log(`${crates.size} crates, ${sections.length} texts`)
}
