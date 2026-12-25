import { choose, file, lines, png } from "../app/app.ts"
import { compose } from "./compose.ts"
import { button, expect, test, type Team } from "./team.ts"

async function healthy() {
  await expect
    .poll(async () => {
      const response = await fetch(process.env.UNITEX_URL + "/api/health", {
        signal: AbortSignal.timeout(3000),
      }).catch(() => null)
      return response?.status
    })
    .toBe(200)
}

// No writer may repair the server from a local copy during this check.
async function coldStart(team: Team, files: Team["initial"]) {
  await Promise.all(team.writers.map(({ page }) => page.close()))
  await compose("down")
  await compose("up", "--wait", "--no-build")
  await team.fresh(files)
}

test("a silent connection times out with changes still pending", async ({
  team,
}) => {
  const writers = await team.start()
  await compose("pause", "server")
  try {
    await Promise.all(writers.map((w) => team.write(w)))
    await expect(button(writers[0].page, "Sending changes")).toBeVisible()
    await expect(button(writers[0].page, "Reconnecting")).toBeVisible({
      timeout: 40_000,
    })
  } finally {
    await compose("unpause", "server")
  }
  await team.fresh(await team.check(writers))
})

for (const failure of ["restart", "kill", "postgres"] as const) {
  test(
    "writers recover through " + failure + " and a second start from disk",
    async ({ team }) => {
      const writers = await team.start()
      const [a, b, c] = writers
      const before = await team.write(a)
      await expect(lines(b.page)).toContainText(before)
      await c.disconnect()
      await team.write(c)
      if (failure === "restart") {
        await Promise.all([
          compose("restart", "server"),
          team.write(a),
          team.write(b),
        ])
      } else {
        const database = failure === "postgres"
        await compose(
          database ? "stop" : "kill",
          database ? "postgres" : "server"
        )
        try {
          await Promise.all([team.write(a), team.write(b)])
          if (database)
            expect(
              (await fetch(process.env.UNITEX_URL + "/api/health")).status
            ).toBe(503)
        } finally {
          await compose("up", "--no-build", "-d")
        }
      }
      await healthy()
      await c.reconnect()
      await coldStart(team, await team.check(writers))
    }
  )
}

test("an acknowledged edit survives SIGKILL without any writer reconnecting", async ({
  team,
}) => {
  const writers = await team.start()
  const [a] = writers
  // Hold the server until the delayed sending indicator appears.
  await compose("pause", "server")
  try {
    await team.write(a)
    await expect(button(a.page, "Sending changes")).toBeVisible()
    // While nothing can be stored, the server must not say that it was.
    await compose("pause", "postgres")
  } finally {
    await compose("unpause", "server")
  }
  const isSent = expect(button(a.page, "Sending changes")).toBeHidden({
    timeout: 1500,
  })
  const sentTooEarly = await isSent.then(
    () => true,
    () => false
  )
  await compose("unpause", "postgres")
  // The pause can make it seem broken, and then the server does not start.
  await expect
    .poll(async () => {
      const health = await compose("ps", "--format", "{{.Health}}", "postgres")
      return health.trim()
    })
    .toBe("healthy")
  expect(sentTooEarly).toBe(false)
  await expect(button(a.page, "Sending changes")).toBeHidden()
  await compose("kill", "server")
  await Promise.all(writers.map((w) => w.page.close()))
  await compose("up", "--no-build", "-d")
  await healthy()
  await team.fresh({ ...team.initial, "main.typ": Buffer.from("w0x Start") })
})

test("an upload interrupted by a restart arrives byte for byte", async ({
  team,
}) => {
  const writers = await team.start()
  const [a, b] = writers
  // Let the preflight check succeed, then cut the server under the PUT.
  const failed = a.page.waitForEvent(
    "requestfailed",
    (r) => r.method() === "PUT" && r.url().includes("/files/")
  )
  await a.page.route(
    /\/files\/[a-f0-9]{64}$/,
    async (route) => {
      expect(route.request().method()).toBe("PUT")
      await compose("kill", "server")
      await route.continue()
    },
    { times: 1 }
  )
  try {
    await choose(a.page, () => button(a.page, "Add files").first().click(), {
      name: "pixel.png",
      mimeType: "image/png",
      buffer: png,
    })
    await failed
  } finally {
    await compose("up", "--no-build", "-d")
  }
  await healthy()
  await file(b.page, "pixel.png").click()
  await expect(
    b.page.getByRole("img", { name: "Image pixel.png" })
  ).toBeVisible()
  await coldStart(
    team,
    await team.check(writers, { ...team.initial, "pixel.png": png })
  )
})

test("random edits, moves, disconnections and restarts", async ({ team }) => {
  const seconds = Number(process.env.UNITEX_MULTI_SECONDS || 30)
  const seed = Number(process.env.UNITEX_MULTI_SEED || Date.now() >>> 0)
  if (
    !Number.isSafeInteger(seconds) ||
    seconds < 1 ||
    !Number.isSafeInteger(seed)
  )
    throw new Error("Expected integer seed and positive seconds")
  test.setTimeout(seconds * 1000 + 100_000)
  console.log({ seed, seconds })
  let state = seed
  const pick = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * n)
  }
  const writers = await team.start()
  const [a, b] = writers
  let offline = false
  let path = "references.bib"
  const end = Date.now() + seconds * 1000
  let rounds = 0
  while (Date.now() < end) {
    const action = pick(10)
    const writer = writers[pick(3)]!
    if (action < 2) {
      await Promise.all([
        offline ? b.reconnect() : b.disconnect(),
        team.write(a),
      ])
      offline = !offline
    } else if (action < 4) {
      const next =
        path === "references.bib" ? "data/books.bib" : "references.bib"
      await Promise.all([a.move(path.split("/").at(-1)!, next), team.write(b)])
      path = next
    } else if (action === 4) {
      await Promise.all([compose("restart", "server"), team.write(writer)])
      await healthy()
    } else {
      await Promise.all([
        team.write(writer),
        team.write(writers[(writers.indexOf(writer) + 1) % 3]!),
      ])
    }
    rounds++
  }
  console.log({ rounds, edits: team.words.length })
  if (offline) await b.reconnect()
  await coldStart(
    team,
    await team.check(writers, { [path]: team.initial["references.bib"]! })
  )
})
