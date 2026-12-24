import type { FailureReason, MissingItem } from "@unitex/compiler-api"
import { createContext, useContext } from "react"

/**
 * All text the components show, in one object. To translate, write a second
 * object of type `Text` and pass it to `TextProvider`. Text that depends on a
 * value is a function, so that each language can order and count its own way.
 */
export const english = {
  // Frame
  files: "Files",
  editor: "Editor",
  split: "Split",
  preview: "Preview",
  view: "View",
  showFiles: "Show files",
  hideFiles: "Hide files",
  close: "Close",
  resizeFiles: "Resize files",
  resizePreview: "Resize preview",
  resizeProblems: "Resize problems",
  share: "Share",

  // Theme
  theme: "Theme",
  light: "Light",
  dark: "Dark",
  system: "System",

  // Files
  main: "Main",
  newFile: "New file",
  addFiles: "Add files",
  openFiles: "Open files",
  closeFile: (name: string) => `Close ${name}`,

  // Problems
  problems: "Problems",
  showProblems: "Show problems",
  noProblems: "No problems",
  nothingMatches: "All problems are hidden",
  error: "Error",
  warning: "Warning",
  info: "Info",
  errors: (count: number) => (count === 1 ? "1 error" : `${count} errors`),
  warnings: (count: number) =>
    count === 1 ? "1 warning" : `${count} warnings`,
  infos: (count: number) => (count === 1 ? "1 note" : `${count} notes`),

  // Build
  notBuilt: "Not built",
  queued: "Waiting for the server",
  loading: "Loading engine",
  building: "Building",
  upToDate: "Up to date",
  buildFailed: "Build failed",
  somethingMissing: "Something is missing",

  // Engines
  engine: "Engine",
  noEngine: "No engine",
  automatic: "Automatic",
  exact: "Exact",
  approximate: "Approximate",
  projectNeeds: (target: string) => `Project needs ${target}`,
  inBrowser: "In the browser",
  onComputer: "On this computer",
  onServer: "On the server",

  // People
  people: (count: number) =>
    count === 1 ? "1 other person here" : `${count} other people here`,
  offline: "Offline",
  offlineDetail:
    "Your changes are saved on this device. They sync when you are back online.",
  reconnecting: "Reconnecting",
  reconnectingDetail:
    "Your changes are saved on this device. They sync when the server answers.",

  // States
  noProject: "No project open",
  noProjectDetail: "Create a project or open one.",
  newProject: "New project",
  openProject: "Open project",
  emptyProject: "This project is empty",
  emptyProjectDetail: "Create a file, or add files you already have.",
  noFiles: "No files",
  noFileOpen: "No file open",
  noFileOpenDetail: "Choose a file from the list.",
  nothingToPreview: "Nothing to preview",
  firstPreview: "Preparing the first preview",
  oldPreview: (errors: number) =>
    errors === 1
      ? "This preview is from before the error"
      : "This preview is from before the errors",
  engineFailed: (engine: string, reason: Exclude<FailureReason, "missing">) =>
    ({
      crash: `${engine} stopped working`,
      timeout: `${engine} took too long`,
      memory: `${engine} ran out of memory`,
    })[reason],
  engineFailedDetail: "It failed twice. Your text is safe.",
  switchEngine: (engine: string) => `Use ${engine}`,
  tryAgain: "Try again",
  missingTitle: (items: readonly MissingItem[]) => {
    const [first] = items
    if (!first || items.length > 1) return `${items.length} things are missing`
    return {
      package: `The package ${first.name} is missing`,
      font: `The font ${first.name} is missing`,
      toolchain: `${first.name} is not installed`,
    }[first.kind]
  },
  missingFix: {
    package: "Install it, or use an engine that has it.",
    font: "Add the font file to the project, or choose another font.",
    toolchain: "Install it, or use another engine.",
    several: "Install them, or use another engine.",
  },
  missingKind: { package: "Package", font: "Font", toolchain: "Program" },
  checkAgain: "Check again",
  noExactEngine: (target: string) => `No exact engine for ${target}`,
  noExactEngineDetail: (engine: string) =>
    `${engine} shows an approximate preview. Line and page breaks can differ.`,
}
export type Text = typeof english

const TextContext = createContext<Text>(english)
export const TextProvider = TextContext.Provider
export function useText(): Text {
  return useContext(TextContext)
}
