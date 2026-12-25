import { createSocket } from "node:dgram"
import { once } from "node:events"
import { createServer, type AddressInfo } from "node:net"

import { expect, test } from "./desktop.ts"

declare global {
  /** What the preload script gives the page. */
  var unitexDesktop: Record<string, (value?: unknown) => Promise<unknown>>
}

test("gives the page a few functions and nothing of Node", async ({
  start,
}) => {
  const { app, page } = await start()
  await expect(page.getByText("No projects yet")).toBeVisible()
  expect(
    await page.evaluate(() => ({
      node: ["require", "process", "module", "Buffer", "ipcRenderer"].filter(
        (name) => name in globalThis
      ),
      bridge: Object.keys(unitexDesktop),
    }))
  ).toEqual({
    node: [],
    bridge: [
      ...["getVersion", "setTheme", "storage", "repairStorage"],
      ...["getCompilers", "callCompiler", "choices", "folder", "getSites"],
      "texyon",
      ...["getServers", "addServer", "removeServer", "askServer"],
      ...["signInWithBrowser", "cancelSignIn"],
      ...["openSocket", "sendToSocket", "closeSocket", "forgetServerProjects"],
      ...["completeLatex", "explainLatex", "closeLatex"],
      ...["findTexlab", "downloadTexlab", "cancelTexlabDownload"],
      ...["onAboutChosen", "onCompilerSaid", "onLinkRefused"],
      "onSocketSaid",
    ],
  })
  const isUnsafe = await app.evaluate(({ app }) =>
    app.commandLine.hasSwitch("no-sandbox")
  )
  expect(isUnsafe).toBe(false)
})

test("checks every message, and who sends it", async ({ start }) => {
  const { app, page } = await start()
  await expect(page.getByText("No projects yet")).toBeVisible()

  // In the page. A script in it can say whatever it wants.
  const answers = await page.evaluate(async () => {
    const attempt = (promise: Promise<unknown>) =>
      promise.then(String, (error: Error) => error.message)
    const { getVersion, setTheme } = unitexDesktop
    return {
      version: await attempt(getVersion!()),
      theme: await attempt(setTheme!("dark")),
      wrongTheme: await attempt(setTheme!("purple")),
      wrongType: await attempt(setTheme!({ toString: "dark" })),
    }
  })
  expect(answers).toEqual({
    version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    theme: "undefined",
    wrongTheme: expect.stringContaining("Refused"),
    wrongType: expect.stringContaining("Refused"),
  })

  // From another page that somehow got the functions.
  const refused = await app.evaluate(async ({ app, BrowserWindow }) => {
    const other = new BrowserWindow({
      show: false,
      webPreferences: { preload: `${app.getAppPath()}/dist/main/preload.cjs` },
    })
    await other.loadURL("data:text/html,<title>Other</title>")
    const answer = (await other.webContents.executeJavaScript(
      "unitexDesktop.getVersion().catch((error) => error.message)"
    )) as string
    other.destroy()
    return answer
  })
  expect(refused).toContain("Refused")

  // And the page checks what the main process says.
  const about = page.getByRole("dialog")
  const say = (value?: string) =>
    app.evaluate(
      ({ BrowserWindow }, value) =>
        BrowserWindow.getAllWindows()[0]!.webContents.send(
          "aboutChosen",
          value
        ),
      value
    )
  const problem = page.waitForEvent("pageerror")
  await say("wrong")
  await problem
  await expect(about).toBeHidden()
  await say()
  await expect(about).toBeVisible()
})

test("stays on its page and reads nothing else", async ({ start }) => {
  const { app, page } = await start()
  await expect(page.getByText("No projects yet")).toBeVisible()
  const read = await page.evaluate(() =>
    Promise.all(
      [
        "/index.html",
        "/%2e%2e/main/main.cjs",
        "/..%2fmain/main.cjs",
        "/..%5cmain%5cmain.cjs",
        "file:///etc/passwd",
        "https://example.com/",
      ].map((address) =>
        fetch(address).then(
          ({ status }) => status,
          () => "refused"
        )
      )
    )
  )
  expect(read).toEqual([200, 404, 404, 404, "refused", "refused"])

  // Playwright waits for a navigation to end, and these never start. So the
  // main process looks at the page.
  const after = await app.evaluate(async ({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]!
    let left = 0
    webContents.on("did-navigate", () => left++)
    for (const address of [
      "https://example.com/",
      "file:///etc/passwd",
      "data:text/html,hi",
      "app://other/",
    ]) {
      await webContents.executeJavaScript(
        `location.href = "${address}"
         new Promise((done) => setTimeout(done, 100))`
      )
    }
    return {
      left,
      url: webContents.getURL(),
      text: (await webContents.executeJavaScript(
        "document.body.innerText"
      )) as string,
    }
  })
  expect(after).toEqual({
    left: 0,
    url: "app://unitex/",
    text: expect.stringContaining("No projects yet"),
  })
})

test("lets the page use no camera, place or clipboard", async ({ start }) => {
  const { page } = await start()
  await expect(page.getByText("No projects yet")).toBeVisible()
  const states = await page.evaluate(async () => {
    const names = [
      "camera",
      "microphone",
      "geolocation",
      "notifications",
      "clipboard-read",
      "persistent-storage",
    ]
    const states: Record<string, string> = {}
    for (const name of names) {
      const query = { name: name as PermissionName }
      states[name] = (await navigator.permissions.query(query)).state
    }
    const attempt = (promise: Promise<unknown>) =>
      promise.then(
        () => "allowed",
        (error: Error) => error.name
      )
    return {
      ...states,
      reading: await attempt(navigator.clipboard.readText()),
      asking: await Notification.requestPermission(),
    }
  })
  expect(states).toEqual({
    camera: "denied",
    microphone: "denied",
    geolocation: "denied",
    notifications: "denied",
    "clipboard-read": "denied",
    "persistent-storage": "granted",
    reading: "NotAllowedError",
    asking: "denied",
  })
})

test("asks before a link opens, once for each site", async ({ start }) => {
  /** Answers each question, and notes what the person would see and get. */
  const watch = ({ app }: Awaited<ReturnType<typeof start>>, answer: string) =>
    app.evaluate(({ dialog, shell }, answer) => {
      const seen: string[] = []
      Object.assign(globalThis, { seen })
      dialog.showMessageBox = async (...options: unknown[]) => {
        const { detail, buttons, defaultId } = options.at(
          -1
        ) as Electron.MessageBoxOptions
        const isSafe = buttons![defaultId!] === "Cancel"
        seen.push(`asked ${isSafe} ${detail!.split("\n")[0]}`)
        // Time for the page to try something.
        await new Promise((done) => setTimeout(done, 300))
        const response = buttons!.indexOf(answer)
        return { response, checkboxChecked: false }
      }
      shell.openExternal = async (link) => void seen.push(`opened ${link}`)
    }, answer)
  const seen = ({ app }: Awaited<ReturnType<typeof start>>) =>
    app.evaluate(() => (globalThis as { seen?: string[] }).seen)
  const link = "https://example.com/a"

  const first = await start()
  await expect(first.page.getByText("No projects yet")).toBeVisible()
  await watch(first, "Cancel")
  await first.page.evaluate(async (link) => {
    window.confirm = () => true
    localStorage.setItem("sites", JSON.stringify([link]))
    for (const other of ["file:///etc/passwd", "app://unitex/", link]) {
      window.open(other)
    }
    // While it asks.
    for (const key of ["Enter", " ", "o"]) {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key }))
    }
    for (const other of [link, "https://example.org/", "mailto:a@b.example"]) {
      window.open(other)
    }
    await new Promise((done) => setTimeout(done, 1000))
  }, link)
  expect(await seen(first)).toEqual([`asked true ${link}`])
  await watch(first, "Open")
  await first.page.evaluate((link) => void window.open(link), link)
  await expect
    .poll(() => seen(first))
    .toEqual([`asked true ${link}`, `opened ${link}`])
  expect(first.app.windows()).toHaveLength(1)
  await first.app.close()

  const second = await start()
  await expect(second.page.getByText("No projects yet")).toBeVisible()
  await watch(second, "Cancel")
  await second.page.evaluate((link) => void window.open(`${link}/b`), link)
  await expect.poll(() => seen(second)).toEqual([`opened ${link}/b`])
})

test("sends nothing through WebRTC, which no policy stops", async ({
  start,
}) => {
  let received = 0
  const udp = createSocket("udp4", () => received++).bind(0, "127.0.0.1")
  const tcp = createServer((socket) => {
    received++
    socket.destroy()
  }).listen(0, "127.0.0.1")
  await Promise.all([once(udp, "listening"), once(tcp, "listening")])
  const ports = [udp.address().port, (tcp.address() as AddressInfo).port]

  const { page } = await start()
  const state = await page.evaluate(async ([udp, tcp]) => {
    const connection = new RTCPeerConnection({
      iceServers: [
        { urls: `stun:127.0.0.1:${udp}` },
        {
          urls: `turn:127.0.0.1:${tcp}?transport=tcp`,
          username: "text of a project",
          credential: "x",
        },
      ],
    })
    connection.createDataChannel("any")
    await connection.setLocalDescription()
    await new Promise((done) => setTimeout(done, 1500))
    return connection.iceGatheringState
  }, ports)
  expect(state).not.toBe("new")
  expect(received).toBe(0)
  udp.close()
  tcp.close()
})
