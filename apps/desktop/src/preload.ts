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
  repairStorage: (how) => ask("repairStorage", how),
  getCompilers: () => ask("getCompilers"),
  callCompiler: (call) => ask("callCompiler", call),
  choices: (input) => ask("choices", input),
  folder: (input) => ask("folder", input),
  getSites: (input) => ask("getSites", input),
  texyon: (input) => ask("texyon", input),
  getServers: () => ask("getServers"),
  addServer: (address) => ask("addServer", address),
  removeServer: (server) => ask("removeServer", server),
  askServer: (request) => ask("askServer", request),
  signInWithBrowser: (input) => ask("signInWithBrowser", input),
  cancelSignIn: () => ask("cancelSignIn"),
  openSocket: (input) => ask("openSocket", input),
  sendToSocket: (input) => ask("sendToSocket", input),
  closeSocket: (socket) => ask("closeSocket", socket),
  forgetServerProjects: (input) => ask("forgetServerProjects", input),
  completeLatex: (question) => ask("completeLatex", question),
  explainLatex: (question) => ask("explainLatex", question),
  closeLatex: (project) => ask("closeLatex", project),
  findTexlab: () => ask("findTexlab"),
  downloadTexlab: () => ask("downloadTexlab"),
  cancelTexlabDownload: () => ask("cancelTexlabDownload"),
  onAboutChosen: (listener) => listen("aboutChosen", listener),
  onCompilerSaid: (listener) => listen("compilerSaid", listener),
  onLinkRefused: (listener) => listen("linkRefused", listener),
  onSocketSaid: (listener) => listen("socketSaid", listener),
}
contextBridge.exposeInMainWorld("unitexDesktop", bridge)
