/**
 * Runs in the page's process, in a world of its own. It gives the page named
 * functions and nothing of Electron. The sandbox lets it load no other file, so
 * it may only import types.
 */
import { contextBridge, ipcRenderer } from "electron"

import type { Bridge, EventName, RequestName } from "./messages.ts"

const ask = (name: RequestName, input?: unknown): Promise<unknown> =>
  ipcRenderer.invoke(name, input)

function listen(name: EventName, listener: (value: unknown) => void) {
  // The page must not get the event, which leads to `ipcRenderer`.
  const onEvent = (_: unknown, value: unknown) => listener(value)
  ipcRenderer.on(name, onEvent)
  return () => void ipcRenderer.off(name, onEvent)
}

const bridge: Bridge = {
  getVersion: () => ask("getVersion"),
  setTheme: (theme) => ask("setTheme", theme),
  storage: (input) => ask("storage", input),
  onAboutChosen: (listener) => listen("aboutChosen", listener),
}
contextBridge.exposeInMainWorld("unitexDesktop", bridge)
