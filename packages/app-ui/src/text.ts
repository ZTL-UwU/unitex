import type { FailureReason, MissingItem } from "@unitex/compiler-api"
import type { PathProblem } from "@unitex/project-model"
import { createContext, useContext } from "react"

import { timeAgo } from "./time-ago.ts"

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
  cancel: "Cancel",
  more: "More",
  allProjects: "All projects",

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
  fileActions: (name: string) => `Actions for ${name}`,
  open: "Open",
  rename: "Rename",
  renameOrMove: "Rename or move",
  delete: "Delete",
  setAsMain: "Set as main file",
  create: "Create",
  save: "Save",
  path: "Path",
  pathDetail: (example: string) =>
    `Put folder names in front to place it in a folder: ${example}`,
  deleteFile: (name: string) => `Delete ${name}?`,
  deleteFileDetail: "Its content is deleted for good.",
  deleteFolder: (name: string) => `Delete the folder ${name}?`,
  deleteFolderDetail: (count: number) =>
    count === 1
      ? "The file in it is deleted for good."
      : `The ${count} files in it are deleted for good.`,
  replaceFiles: (paths: readonly string[]) =>
    paths.length === 1
      ? `Replace ${paths[0]}?`
      : `Replace ${paths.length} files?`,
  replaceFilesDetail: (paths: readonly string[]) =>
    paths.length === 1
      ? "The project already has this file. What is in it now is lost."
      : "The project already has these files. What is in them now is lost.",
  replace: "Replace",
  keepExisting: "Keep existing",
  notText: "This file is not text",
  notShown: "It cannot be shown here.",
  fileMissing: "The content of this file is missing",
  fileMissingDetail: "Delete it and add it again.",
  image: (name: string) => `Image ${name}`,
  download: "Download",
  fileDeleted: (name: string) => `${name} was deleted in another window`,
  fileDeletedDetail: "Its text is still here. Closing it deletes the text.",
  addAgain: "Add it again",
  closeWithoutKeeping: "Close",
  editorFailed: "The editor could not be loaded",
  editorFailedDetail: "Check your connection and try again. Your text is safe.",
  textMissing: (path: string) => `The content of ${path} is missing`,
  sharedPath: (path: string) =>
    `Two files want the path ${path}, so this one is shown under another name`,

  // Why a file cannot have a name
  pathProblem: (problem: PathProblem) =>
    ({
      empty: "Enter a name. Folder names cannot be empty either.",
      "too-long": "This is too long.",
      absolute: "Start with a name, not with a slash or a drive letter.",
      character:
        'Names cannot contain < > : " | ? * \\ ` $ or invisible characters.',
      "dot-segment": "A name cannot be “.” or “..”.",
      "trailing-dot-or-space": "A name cannot end with a dot or a space.",
      "reserved-name": "Windows or Git reserve this name.",
      "leading-dash":
        "It cannot start with a dash. Compilers would read it as an option.",
    })[problem],
  pathTaken: (path: string) => `The project already has ${path}.`,
  pathBlocked: (path: string) =>
    `This cannot be next to ${path}. A file and a folder need different names.`,
  fileGone: "This file no longer exists.",
  intoItself: "A folder cannot be moved into itself.",
  cannotChange: "This version of the app cannot change the project.",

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
  buildNow: "Build now",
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
  engineMissing: "Not installed",
  engineBroken: "Did not start",
  projectSettings: "Project settings",
  projectSettingsDetail: "These apply to everyone who works on the project.",
  mainFile: "Main file",
  noMainFile: "None",
  compiler: "Compiler",
  version: "Version",
  approximateTitle: "This PDF is approximate",
  approximateDetail: (engine: string, target: string) =>
    `The project needs ${target}, and only ${engine} is available. Line and page breaks can differ from the final document.`,
  downloadPdf: "Download PDF",
  pdfErrors: "There is no PDF, because the document has errors",
  pdfWithErrors: "The PDF was made from a document with errors",
  pdfFailed: "The PDF could not be made",
  pdfFailedBecause: {
    crash: "The engine stopped working.",
    timeout: "The engine took too long.",
    memory: "The engine ran out of memory.",
  },

  // People
  people: (count: number) =>
    count === 1 ? "1 other person here" : `${count} other people here`,
  offline: "Offline",
  offlineDetail:
    "Your changes are saved on this device. They sync when you are back online.",
  reconnecting: "Reconnecting",
  reconnectingDetail:
    "Your changes are saved on this device. They sync when the server answers.",

  // Projects
  projects: "Projects",
  projectsDetail:
    "Projects are stored only in this browser. Clearing its site data deletes them, so download a copy of what you want to keep.",
  noProjects: "No projects yet",
  noProjectsDetail: "Create one, or import a folder or a zip file.",
  import: "Import",
  importFolder: "Folder",
  importZip: "Zip file",
  importing: "Importing",
  name: "Name",
  language: "Language",
  nameNeeded: "Enter a name.",
  changed: (date: Date) =>
    `Changed ${date.toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })}`,
  timeAgo: (date: Date, now: Date) => timeAgo(date, now, "en"),
  searchProjects: "Search projects",
  clearSearch: "Clear search",
  noProjectFound: (query: string) => `No project is called “${query}”`,
  projectActions: (name: string) => `Actions for ${name}`,
  renameProject: "Rename project",
  downloadProject: "Download project",
  deleteProject: (name: string) => `Delete ${name}?`,
  deleteProjectDetail:
    "All its files are deleted for good. There is no other copy unless you downloaded one.",
  projectIsOpen: (name: string) => `${name} is open in another window`,
  projectIsOpenDetail: "Close it there, then delete it.",
  importFailed: "Nothing was imported",
  importProblem: {
    "too-many-entries": "It has more than 5,000 files and folders.",
    "too-large": "It is larger than 250 MiB unpacked.",
    "not-a-zip": "This is not a zip file.",
    damaged: "The zip file is damaged.",
    unsupported: "This kind of zip file cannot be read. Pack it again.",
    "no-document": "It has no LaTeX or Typst file to build.",
  },
  imported: (name: string) => `${name} was imported`,
  skippedFiles: (count: number) =>
    count === 1 ? "1 file was left out:" : `${count} files were left out:`,
  binaryFiles: (count: number) =>
    count === 1
      ? "1 file is not UTF-8 text and cannot be edited here:"
      : `${count} files are not UTF-8 text and cannot be edited here:`,
  skippedBecause: {
    "too-large": "Larger than 50 MiB",
    encrypted: "Needs a password",
    link: "A link to another file",
    compression: "Unknown compression",
    damaged: "Damaged",
    "name-encoding": "Unreadable name",
    "system-file": "Not part of the project",
    clash: "Same name as another file",
  },
  andMore: (count: number) => `and ${count} more`,
  filesNotAdded: "Some files were not added",
  incompleteCopy: "The download is not complete",
  incompleteCopyDetail: "The content of these files is missing or damaged:",
  somethingFailed: "That did not work",
  notStored: "The browser could not store it.",
  notStoredFull:
    "There is no space left. Free some on this device, or delete a project.",

  // A project that cannot be opened
  openingProject: "Opening the project",
  projectNotFound: "This project is not in this browser",
  projectNotFoundDetail:
    "It was deleted, or it is in another browser or on another device.",
  projectDamaged: "This project is damaged",
  projectDamagedDetail: "What is stored of it cannot be read.",
  projectNewer: "This project needs a newer version of the app",
  projectNewerDetail: "Reload the page to get it.",
  storageFailed: "The browser does not give access to its storage",
  storageFailedDetail:
    "Projects are stored in the browser. Allow this site to store data, then reload.",
  insecurePage: "Open this page over HTTPS or on localhost",
  insecurePageDetail:
    "Browsers do not offer what the app needs over plain HTTP.",
  notFound: "There is nothing at this address",
  crashed: "Something went wrong in the app",
  crashedDetail: "Text you typed before is saved. Reload the page to go on.",
  reload: "Reload",

  // Saving
  notSaved: "Your latest changes are not saved",
  notSavedDetail: {
    full: "There is no space left for this site. Free some space, or download the project now. Closing this window loses the changes.",
    failed:
      "The browser does not store them. Download the project now. Closing this window loses the changes.",
  },
  leaveUnsaved: "Leave and lose changes?",
  leaveUnsavedDetail:
    "Your latest changes could not be saved. If you leave now, they are lost.",
  leave: "Leave",
  stay: "Stay",

  // About
  about: "About unitex",
  versionIs: (version: string) => `Version ${version}`,
  aboutDetail:
    "Collaborative editor for LaTeX and Typst, under the MIT licence.",
  notices: "Third-party software and fonts",
  noticesLoading: "Loading",
  noticesFailed: "The notices could not be loaded.",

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
  noMain: "No main file",
  noMainDetail: "Choose the file that the project is built from.",
  noTarget: "Nothing says how to build this project",
  noTargetDetail: "Choose a compiler for it.",
  chooseMain: "Choose main file",
  chooseCompiler: "Choose compiler",
  noEngineFor: (language: string) => `No engine for ${language} here`,
  noEngineForDetail:
    "You can edit and download the project, but not preview it.",
  chosenEngineGone: "The engine you chose cannot build now",
  chosenEngineGoneDetail: "Choose another one, or let the app choose.",
  letAppChoose: "Let the app choose",
  noPreviewYet: (errors: number) =>
    errors === 1
      ? "An error keeps the first preview from showing"
      : `${errors} errors keep the first preview from showing`,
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
  engineOffline: (engine: string) => `${engine} could not be loaded`,
  engineOfflineDetail:
    "You are offline. Your text is saved on this device. The preview starts when you are back online.",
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
