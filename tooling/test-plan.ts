import { execFileSync } from "node:child_process"
import { appendFileSync, globSync, readFileSync } from "node:fs"

type Manifest = {
  name: string
  dependencies?: object
  devDependencies?: object
  optionalDependencies?: object
  peerDependencies?: object
}

// Workspaces export source. Include development dependencies too, since tests,
// Vite plugins and worker entry points can load different code from the apps.
function workspaces() {
  const packages = new Map<string, Manifest>()
  for (const file of globSync("{apps,packages}/*/package.json").sort()) {
    const folder = file.split(/[\\/]/).slice(0, 2).join("/")
    packages.set(folder, JSON.parse(readFileSync(file, "utf8")) as Manifest)
  }
  return packages
}

/** A missing comparison, or a file outside a known package or docs, runs all. */
export function testPlan(files: string[] | null) {
  const packages = workspaces()
  const affected = new Set<string>()
  const full =
    !files ||
    files.some((file) => {
      if (file.startsWith("docs/")) return false
      const folder = file.split("/").slice(0, 2).join("/")
      if (!packages.has(folder) || file === folder + "/package.json")
        return true
      affected.add(folder)
      return false
    })

  if (full) {
    for (const folder of packages.keys()) affected.add(folder)
  } else {
    // Set iteration visits newly added dependents, including through cycles.
    for (const folder of affected) {
      const { name } = packages.get(folder)!
      for (const [user, manifest] of packages) {
        if (
          [
            manifest.dependencies,
            manifest.devDependencies,
            manifest.optionalDependencies,
            manifest.peerDependencies,
          ].some((deps) => deps && Object.hasOwn(deps, name))
        )
          affected.add(user)
      }
    }
  }

  const server = affected.has("apps/server")
  const web = affected.has("apps/web")
  // Both shells start the built server in their end-to-end suites.
  const desktop = affected.has("apps/desktop") || server
  return {
    full,
    // A folder includes every Vitest project in it, also monaco-yjs/unit.
    units: [...affected].sort().map((folder) => folder + "/"),
    web,
    desktop,
    server,
    rtex: affected.has("packages/compiler-rtex"),
    folder: affected.has("packages/project-folder"),
    multi: web || server,
    browsers: [
      ...(web
        ? ["web-1", "web-2", "web-3", "web-4"]
        : server
          ? ["server"]
          : []),
      ...(desktop ? ["desktop"] : []),
    ],
  }
}

function changes(ci: boolean) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" })
  try {
    if (ci) {
      if (process.env.GITHUB_EVENT_NAME !== "pull_request") return null
      // Actions checks out the test merge. Its first parent is the PR base.
      git("rev-parse", "--verify", "HEAD^2")
      return git("diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD")
        .split("\0")
        .filter(Boolean)
    }
    const base = git("merge-base", "origin/main", "HEAD").trim()
    const tracked = git("diff", "--name-only", "--no-renames", "-z", base)
    const added = git("ls-files", "--others", "--exclude-standard", "-z")
    return (tracked + added).split("\0").filter(Boolean)
  } catch {
    console.warn("Cannot determine changed files. Running all tests.")
    return null
  }
}

function run(...args: string[]) {
  execFileSync("bun", args, { stdio: "inherit" })
}

if (import.meta.main) {
  const mode = process.argv[2]
  if (mode === "unit") {
    const units = JSON.parse(process.env.UNITS!) as string[]
    // Two projects run on dedicated runners.
    run(
      "run",
      "test",
      "tooling/",
      ...units.filter(
        (folder) =>
          folder !== "apps/server/" && folder !== "packages/compiler-rtex/"
      )
    )
  } else {
    const plan = testPlan(changes(mode === "ci"))
    console.log(plan)
    if (mode === "ci") {
      for (const [key, value] of Object.entries(plan)) {
        appendFileSync(
          process.env.GITHUB_OUTPUT!,
          `${key}=${JSON.stringify(value)}\n`
        )
      }
    } else if (mode === "verify" && plan.full) {
      run("run", "verify")
    } else if (mode === "verify") {
      run("fmt", "--check")
      run("lint")
      run("run", "check")
      run("run", "test", "tooling/", ...plan.units)
      for (const script of ["build", "licences", "licences:off"])
        run("run", script)
      if (plan.desktop) run("run", "--cwd", "apps/desktop", "install-electron")
      if (plan.web || plan.desktop) {
        run(
          "run",
          "playwright",
          "test",
          ...(!plan.web && plan.server
            ? ["e2e/server/", "e2e/desktop/"]
            : plan.web && plan.desktop
              ? []
              : [plan.web ? "--project=chromium" : "--project=desktop"])
        )
      }
    }
  }
}
