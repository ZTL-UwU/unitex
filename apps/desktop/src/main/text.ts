import type { SkipReason } from "@unitex/project-folder"

/** What the main process shows. The page's text is in `packages/app-ui`. */
export const text = {
  about: "About unitex",
  leaveUnsaved: "Close and lose changes?",
  leaveUnsavedDetail:
    "Your latest changes could not be saved. If you close the window now, they are lost.",
  leave: "Close",
  stay: "Stay",
  crashed: "The window stopped working",
  crashedDetail:
    "Your last few words may be missing. Everything saved before is still there.",
  reload: "Reload",
  quit: "Quit",
  openLink: "Open this link in your browser?",
  openLinkDetail: (address: string, site: string) =>
    `${address}\n\nIf you open it, links to ${site} will open without asking from now on.`,
  open: "Open",
  cancel: "Cancel",
  pickFolder: "Choose a folder for the project",
  useFolder: "Use this folder",
  mixFolder: "This folder already has files in it",
  mixFolderDetail: (folder: string) =>
    `${folder}\n\nThe project's files are written next to them. A file that is there under the same name stays as it is until you decide about it.`,
  /** The page chooses the name, so it must not look like more of our text. */
  shellEscape: (project: string) => {
    const name = project.replace(/[\p{C}\p{Z}“”"]+/gu, " ").trim()
    const start = Array.from(name).slice(0, 60).join("")
    return `Let “${start}${start === name ? "" : "…"}” run programs?`
  },
  /** For a project that others can edit too, on a server. */
  shellEscapeOnServer: (server: string) =>
    `The project is on ${server}. Whoever can edit it there, and whoever runs that server, decides what runs.`,
  shellEscapeDetail:
    "When this project is built, its document can then do everything on this computer that you can: read, change, delete and send your files. This also holds for whatever anyone adds to the project later.\n\nSome LaTeX packages need it, such as minted. Allow it only if you trust everyone who can edit the project. It applies to this project on this computer, and you can take it back in the settings.",
  allow: "Allow",
  addServer: (server: string) => `Do you trust ${server}?`,
  addServerDetail:
    "Whoever runs this server can read and change every project that you put there or open from there. They also decide from which address the app downloads the files of these projects.\n\nIf you trust them, the app connects and checks whether unitex runs there.",
  trust: "Trust and connect",
  /** The page that a browser shows after signing in. */
  backToApp: "Go back to unitex",
  backToAppDetail: "You can close this tab.",
  setAside: "Start without your projects?",
  setAsideDetail:
    "The damaged file is not deleted. It gets another name in the same folder, and the app starts with an empty list.",
  setAsideConfirm: "Start without them",
  repairRecords: "Start a new list of the files in your folders?",
  repairRecordsDetail:
    "The app keeps a list of the files that it wrote to the folders of your projects. That list is damaged. It is not deleted: it gets another name, and the app starts a new one.\n\nThe app then no longer knows which files in these folders are its own, so it treats all of them as yours. It deletes none, and replaces none that differs from the project before you decide which version stays.",
  repairRecordsConfirm: "Start a new list",
  texyon: "Download Texyon?",
  texyonDetail: (host: string) =>
    `Texyon builds LaTeX inside the app, so you need no LaTeX on this computer. Line and page breaks can differ from TeX Live's.\n\nIt is a program by other people, with another licence than unitex, and not part of it. It is downloaded from ${host}.`,
  texyonDownload: "Download",
  notNow: "Not now",
  /** Below a file in the list of problems. */
  skipped: {
    "acts-by-itself":
      "Compilers on this computer do not get this file, because programs run or read files with such names without being asked.",
    "misread-name":
      "Compilers on this computer do not get this file, because programs would misread its name.",
    clash:
      "Compilers on this computer do not get this file, because another one has the same name on some computers.",
  } satisfies Record<SkipReason, string>,
}
