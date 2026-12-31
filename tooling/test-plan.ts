import { execFileSync } from "node:child_process"
import { appendFileSync, globSync, readFileSync } from "node:fs"
import { join } from "node:path"

const cwd = join(import.meta.dirname, "..")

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
  for (const file of globSync("{apps,packages}/*/package.json", {
    cwd,
  }).sort()) {
    const folder = file.split(/[\\/]/).slice(0, 2).join("/")
    const text = readFileSync(join(cwd, file), "utf8")
    packages.set(folder, JSON.parse(text) as Manifest)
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
    tex: affected.has("packages/compiler-tex"),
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
    execFileSync("git", args, { cwd, encoding: "utf8" })
  try {
    if (ci) {
      // One based on another branch keeps its result when that branch is merged
      // and `main` becomes its base, but only `main` has had every test.
      const { GITHUB_EVENT_NAME, GITHUB_BASE_REF } = process.env
      if (GITHUB_EVENT_NAME !== "pull_request" || GITHUB_BASE_REF !== "main")
        return null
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
  execFileSync("bun", args, { cwd, stdio: "inherit" })
}

if (import.meta.main) {
  const mode = process.argv[2]
  if (mode === "unit") {
    // These run on runners of their own. A full run names no folders, so
    // that it has every other project, wherever that is.
    const others = ["@unitex/compiler-rtex", "@unitex/compiler-tex"]
    const units = JSON.parse(process.env.UNITS!) as string[]
    run(
      "run",
      "test",
      ...others.flatMap((name) => ["--project", "!" + name]),
      ...(process.env.FULL === "true" ? [] : ["tooling/", ...units])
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
      if (plan.server) run("run", "test:server")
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
