import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { projectPath } from "@unitex/project-model"
import { describe, expect, test } from "vitest"

import { openProjectFolder } from "../src/index.ts"
import { hashOf, OwnNames, put, remove } from "../src/files.ts"
import { BlockedError, Place, SwappedError } from "../src/place.ts"
import { Records } from "../src/records.ts"
import {
  clean,
  forged,
  later,
  listing,
  makeDisk,
  openFolder,
  project,
  report,
  text,
  type Disk,
} from "./setup.ts"
import { version } from "./versions.ts"

/** How long each race runs. Set it to run for minutes. */
const seconds = Number(process.env.UNITEX_FOLDER_RACE_SECONDS ?? 1)
const timeout = seconds * 1000 + 30_000
const windows = process.platform === "win32"

const at = (disk: Disk, name: string) => path.join(disk.folder, name)

function start(script: string, ...args: string[]): ChildProcess {
  const file = path.join(import.meta.dirname, "processes", script)
  const child = spawn(process.execPath, [file, ...args], {
    stdio: ["ignore", "pipe", "inherit"],
  })
  later(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL")
      await once(child, "exit")
    }
  })
  return child
}

describe("links", () => {
  test("are neither followed nor replaced", async () => {
    const disk = makeDisk()
    const victim = path.join(disk.outside, "victim")
    writeFileSync(victim, "victim")
    // Windows lets everyone make junctions, but not links to files.
    symlinkSync(disk.outside, at(disk, "folder"), "junction")
    symlinkSync(disk.outside, at(disk, "file.tex"), "junction")
    symlinkSync(at(disk, "nowhere"), at(disk, "dangling"), "junction")
    if (!windows) symlinkSync(victim, at(disk, "link.tex"))
    const before = listing(disk.folder)

    const folder = await openFolder(disk)
    const files = [
      "dangling/new",
      "file.tex",
      "folder/new/deep",
      "folder/victim",
      ...(windows ? [] : ["link.tex"]),
    ]
    const { conflicts, failed } = await report(
      folder.write(files.map((path) => text(path, "attack")))
    )
    expect(failed).toEqual([])
    expect(conflicts).toEqual(
      files.map((path) => ({
        path,
        kind: "blocked",
        found: null,
        deleting: false,
      }))
    )
    for (const path of files) {
      expect(await folder.read(projectPath(path))).toEqual({
        ok: true,
        version: { kind: "blocked" },
      })
      await folder.settle(projectPath(path), hashOf(Buffer.from("victim")))
    }
    // Not even after someone has agreed, and not to delete either.
    await folder.apply([])
    await folder.write([])
    expect(listing(disk.folder)).toEqual(before)
    expect(listing(disk.outside)).toEqual(["victim"])
    expect(readFileSync(victim, "utf8")).toBe("victim")
  })

  test("that take the place of our files and folders are not followed", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "fig/a.tex": "a", "fig/b.tex": "b" }))
    renameSync(at(disk, "fig"), path.join(disk.outside, "fig"))
    symlinkSync(path.join(disk.outside, "fig"), at(disk, "fig"), "junction")
    const changed = await report(folder.write(project({ "fig/a.tex": "x" })))
    expect(changed.conflicts).toMatchObject([
      { path: "fig/a.tex", kind: "blocked", deleting: false },
      { path: "fig/b.tex", kind: "blocked", deleting: true },
    ])
    expect(listing(disk.outside)).toEqual(["fig/", "fig/a.tex", "fig/b.tex"])
    expect(lstatSync(at(disk, "fig")).isSymbolicLink()).toBe(true)
  })

  test("between files never carry a change to the other name", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a" }))
    const twin = path.join(disk.outside, "twin")
    linkSync(at(disk, "a.tex"), twin)
    expect(await folder.write(project({ "a.tex": "b" }))).toEqual(clean)
    expect(readFileSync(twin, "utf8")).toBe("a")
    expect(readFileSync(at(disk, "a.tex"), "utf8")).toBe("b")
  })
})

test("names that lead out are skipped, whatever the types say", async () => {
  const disk = makeDisk()
  const folder = await openFolder(disk)
  const paths = [
    "../outside/a",
    "a/../../outside/a",
    "..\\outside\\a",
    path.join(disk.outside, "a"),
    ".git/hooks/pre-commit",
    "a:b",
  ].map(forged)
  const { skipped } = await report(
    folder.write([
      ...paths.map((path) => ({ ...text("x", "x"), path })),
      text("ok", "ok"),
    ])
  )
  expect(skipped.map(({ path }) => path).sort()).toEqual([...paths].sort())
  const victim = path.join(disk.outside, "a")
  writeFileSync(victim, "victim")
  for (const path of paths) {
    await folder.settle(path, hashOf(Buffer.from("victim")))
    expect(await folder.read(path)).toMatchObject({
      version: { kind: "blocked" },
    })
  }
  await folder.write([text("ok", "ok")])
  expect(listing(disk.folder)).toEqual(["ok"])
  expect(readFileSync(victim, "utf8")).toBe("victim")
})

test.skipIf(windows)("a pipe does not make us wait", async () => {
  const disk = makeDisk()
  spawnSync("mkfifo", [at(disk, "a.tex")])
  const folder = await openFolder(disk)
  const { conflicts } = await report(folder.write(project({ "a.tex": "a" })))
  expect(conflicts).toMatchObject([{ kind: "blocked" }])
})

describe("a race against links", () => {
  /** Its own content, so that nothing but the path speaks against it. */
  function bait(disk: Disk) {
    for (const name of ["a.tex", "main.tex"]) {
      writeFileSync(path.join(disk.outside, name), "0")
    }
    const state = () =>
      readdirSync(disk.outside).map((name) => {
        const file = path.join(disk.outside, name)
        const { ino, mtimeNs } = lstatSync(file, { bigint: true })
        return `${name} ${ino} ${mtimeNs} ${readFileSync(file, "utf8")}`
      })
    return { state, before: state() }
  }

  async function race(disk: Disk, round: (count: number) => Promise<void>) {
    const stop = path.join(path.dirname(disk.folder), "stop")
    const enemy = start("swap.ts", disk.folder, disk.outside, stop)
    let output = ""
    enemy.stdout!.on("data", (chunk) => (output += String(chunk)))
    const end = Date.now() + seconds * 1000
    let rounds = 0
    while (Date.now() < end) await round(rounds++)
    writeFileSync(stop, "")
    await once(enemy, "close")
    if (process.env.UNITEX_FOLDER_RACE_SECONDS) {
      console.log(`${rounds} writes, ${output.trim()} exchanges`)
    }
    expect(Number(output)).toBeGreaterThan(50)
  }
  test("writes and deletes nothing outside", { timeout }, async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    const { state, before } = bait(disk)
    const files = { "main.tex": "0", "fig/a.tex": "0" }
    await folder.write(project(files))
    let done = 0
    await race(disk, async (count) => {
      const content = String(count % 2)
      const result = await folder.write(
        count % 5 === 0
          ? project({ "main.tex": content })
          : project({ "main.tex": content, "fig/a.tex": content })
      )
      if (!result.ok) throw new Error(result.problem)
      if (result.conflicts.length + result.failed.length === 0) done++
      for (const { path, found } of result.conflicts) {
        await folder.settle(path, found)
      }
    })
    expect(state()).toEqual(before)
    // Some have to get through, or this shows nothing.
    expect(done).toBeGreaterThan(0)
  })

  // The same, but with nothing between the calls, to hit one right in the
  // middle. Only macOS refuses links on ordinary paths too.
  const ways = process.platform === "darwin" ? [true, false] : [true]
  test.skipIf(windows).each(ways)(
    "leads no single call outside (fixed: %s)",
    { timeout },
    async (fixed) => {
      const disk = makeDisk()
      mkdirSync(at(disk, "fig"))
      const { state, before } = bait(disk)
      const root = await Place.root(disk.folder, { fixed })
      const fig = await root.enter("fig")
      const [file, second, moved] = [
        fig.at("a.tex"),
        fig.at("second"),
        fig.at("moved"),
      ] as const
      const calls = [
        () => writeFileSync(file, "ours"),
        () => linkSync(file, second),
        () => renameSync(file, moved),
        () => unlinkSync(moved),
        () => unlinkSync(second),
        () => mkdirSync(second),
        () => rmdirSync(second),
      ]
      let done = 0
      await race(disk, async () => {
        for (let count = 0; count < 100; count++) {
          for (const call of calls) {
            try {
              call()
              done++
            } catch {
              // The folder was away, or an earlier call has failed.
            }
          }
        }
        expect(state()).toEqual(before)
      })
      expect(done).toBeGreaterThan(0)
      await fig.close()
      await root.close()
    }
  )

  test.skipIf(windows)("does not touch a folder that was entered", async () => {
    const disk = makeDisk()
    mkdirSync(at(disk, "fig"))
    const root = await Place.root(disk.folder)
    const fig = await root.enter("fig")
    renameSync(at(disk, "fig"), at(disk, "away"))
    symlinkSync(disk.outside, at(disk, "fig"))
    // Not the path that now leads outside, and no error either.
    writeFileSync(fig.at("a.tex"), "")
    fig.confirm()
    expect(listing(at(disk, "away"))).toEqual(["a.tex"])
    expect(listing(disk.outside)).toEqual([])
    await fig.close()
    await root.close()
  })

  test.runIf(windows)("cannot move a folder that is held", async () => {
    const disk = makeDisk()
    mkdirSync(at(disk, "a/b"), { recursive: true })
    const root = await Place.root(disk.folder)
    const a = await root.enter("a")
    const b = await a.enter("b")
    const letGo = await b.hold("held")
    const moved = path.join(disk.outside, "moved")
    for (const folder of [disk.folder, at(disk, "a"), at(disk, "a/b")]) {
      expect(() => renameSync(folder, moved)).toThrow(/EPERM|EBUSY|EACCES/)
    }
    await letGo()
    expect(listing(disk.folder)).toEqual(["a/", "a/b/"])
    renameSync(at(disk, "a"), moved)
  })

  test("is noticed on ordinary paths too", async () => {
    const disk = makeDisk()
    mkdirSync(at(disk, "fig"))
    const root = await Place.root(disk.folder, { fixed: false })
    const fig = await root.enter("fig")
    const names = new OwnNames("test")
    const options = { names, durable: false }
    const zero = Buffer.from("0")
    expect(await put(fig, "a.tex", zero, { ...options, expected: null })).toBe(
      true
    )
    renameSync(at(disk, "fig"), at(disk, "away"))
    const { state, before } = bait(disk)
    symlinkSync(disk.outside, at(disk, "fig"), "junction")
    const expected = new Set([hashOf(zero)])
    await expect(
      put(fig, "a.tex", Buffer.from("1"), { ...options, expected })
    ).rejects.toThrow(SwappedError)
    await expect(remove(fig, "a.tex", names, expected)).rejects.toThrow(
      SwappedError
    )
    await expect(fig.make("new")).rejects.toThrow(SwappedError)
    await expect(root.enter("fig")).rejects.toThrow(BlockedError)
    expect(state()).toEqual(before)
    await fig.close()
    await root.close()
  })
})

describe("crashes", () => {
  test(
    "in the middle leave every file whole and known",
    async () => {
      const disk = makeDisk()
      const kills = Math.max(3, seconds * 3)
      for (let kill = 0; kill < kills; kill++) {
        const child = start("write.ts", disk.folder, disk.records)
        await once(child.stdout!, "data")
        // While the other one writes, we may not.
        if (kill === 0) {
          expect(await openProjectFolder({ ...disk, project: "one" })).toEqual({
            ok: false,
            problem: "busy",
          })
        }
        await sleep(Math.random() * 50)
        child.kill("SIGKILL")
        await once(child, "exit")

        for (const name of listing(disk.folder)) {
          if (name.endsWith("/") || name.includes(".unitex-")) continue
          const content = readFileSync(at(disk, name), "utf8")
          const number = content.split(" ")[0]!
          expect(content).toBe(
            name === "sometimes/a.tex" ? number : `${number} `.repeat(20_000)
          )
        }
        const folder = await openFolder(disk)
        expect(
          listing(disk.folder).filter((name) => /unitex/.test(name))
        ).toEqual([])
        expect(await folder.write(version(0))).toEqual(clean)
        await folder.close()
      }
    },
    60_000 + seconds * 3000
  )

  test("never delete someone's only copy", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a" }))
    await folder.close()
    const { token } = tokenOf(disk)
    const names = new OwnNames(token)
    const [half, ours, theirs] = [
      names.next("new"),
      names.next("old"),
      names.next("old"),
    ] as const
    writeFileSync(at(disk, half), "half a fi")
    writeFileSync(at(disk, ours), "a")
    writeFileSync(at(disk, theirs), "their change")
    writeFileSync(at(disk, ".unitex-other"), "not ours")
    await openFolder(disk)
    expect(listing(disk.folder)).toEqual(
      [theirs, ".unitex-other", "a.tex"].sort()
    )
  })
})

test(
  "a change that arrives while we write comes back",
  { timeout },
  async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a" }))
    // Saves over and over in the usual ways, each time with another content.
    const lost: string[] = []
    const end = Date.now() + seconds * 500
    for (let count = 0; Date.now() < end; count++) {
      const writing = folder.write(project({ "a.tex": `app ${count}` }))
      await sleep(Math.random() * 2)
      const last = `theirs ${count}`
      writeFileSync(at(disk, "a.tex"), last)
      const { conflicts } = await report(writing)
      const { conflicts: later } = await report(folder.apply([]))
      const there = readFileSync(at(disk, "a.tex"), "utf8")
      if (there !== last) lost.push(there)
      for (const { path, found } of [...conflicts, ...later]) {
        await folder.settle(path, found)
      }
      await folder.settle(projectPath("a.tex"), hashOf(Buffer.from(last)))
    }
    expect(lost).toEqual([])
  }
)

/** What a crash would leave has the token of this folder in its name. */
function tokenOf(disk: Disk): { token: string } {
  const records = new Records(disk.records)
  try {
    return records.folders()[0]!
  } finally {
    records.close()
  }
}

/** A disk of its own needs a user namespace, which not every Linux allows. */
const small = ["-Urm", "sh", "-c"]
const canMount =
  process.platform === "linux" &&
  spawnSync("unshare", [...small, "mount -t tmpfs tmpfs /mnt"]).status === 0

test.skipIf(!canMount)("a full disk keeps the old files", () => {
  const disk = makeDisk()
  const script = path.join(import.meta.dirname, "processes", "fill.ts")
  const { status, stdout, stderr } = spawnSync(
    "unshare",
    [
      ...small,
      `mount -t tmpfs -o size=1m tmpfs "$1" && exec "$2" "$3" "$1" "$4"`,
      "sh",
      disk.folder,
      process.execPath,
      script,
      disk.records,
    ],
    { encoding: "utf8" }
  )
  expect(stderr).toBe("")
  expect(status).toBe(0)
  expect(JSON.parse(stdout)).toEqual({
    full: {
      ok: true,
      conflicts: [],
      skipped: [],
      failed: [{ path: "a.bin", problem: "full" }],
    },
    files: ["a.bin", "z.tex"],
    size: 100_000,
    after: clean,
  })
})

test.skipIf(!canMount)("another disk in the folder is not entered", () => {
  const disk = makeDisk()
  mkdirSync(at(disk, "disk"))
  const script = path.join(import.meta.dirname, "processes", "print.ts")
  const { stdout, stderr } = spawnSync(
    "unshare",
    [
      ...small,
      `mount -t tmpfs tmpfs "$1/disk" && exec "$2" "$3" "$1" "$4" disk/a.tex`,
      "sh",
      disk.folder,
      process.execPath,
      script,
      disk.records,
    ],
    { encoding: "utf8" }
  )
  expect(stderr).toBe("")
  expect(JSON.parse(stdout)).toMatchObject({
    conflicts: [{ path: "disk/a.tex", kind: "blocked" }],
  })
})
