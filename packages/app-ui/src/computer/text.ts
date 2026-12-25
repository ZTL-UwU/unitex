import type {
  FolderProblem,
  WhyNotTaken,
  OutsideChange,
  ServerNotAdded,
  SkippedReason,
  TexlabState,
  TexyonState,
} from "./types.ts"

/** Only the desktop app shows it, so it is not part of what every page loads. */
export const englishOfComputer = {
  // Settings on this computer
  computerSettingsDetail: "They apply only to you, and only here.",
  thisProject: "This project",
  projectFolder: "Folder",
  noFolder:
    "The project is in the app. It can also be written to a folder, for other programs.",
  folderDetail:
    "Every change is written here. Nothing comes back into the project unless you say so.",
  chooseFolder: "Choose folder",
  changeFolder: "Choose another",
  leaveFolder: "Stop writing",
  notWritten: (count: number) =>
    count === 1 ? "1 file is not written:" : `${count} files are not written:`,
  skippedReason: {
    "acts-by-itself": "Programs use it without being asked",
    "misread-name": "Programs would misread its name",
    clash: "Same name as another file on some computers",
  } satisfies Record<SkippedReason, string>,
  shellEscape: "Programs that the document runs",
  shellEscapeOff: "Not allowed. Some LaTeX packages need them, such as minted.",
  shellEscapeOn:
    "Allowed. The document can do everything on this computer that you can: read, change, delete and send your files.",
  shellEscapeNameUnknown:
    "The project’s server cannot be reached, so the app cannot check which project this is. Try again when you are connected.",
  /** For the folder too: both belong to an account. */
  accountUnknown:
    "The app does not know who is signed in to the project’s server. Connect to it and sign in, then choose again.",
  allow: "Allow",
  takeBack: "Take back",
  takenBackUntilQuit:
    "This holds only until you close the app, because it could not be stored. Allow it and take it back again once there is space on your disk.",
  compilers: "Compilers",
  compilerIsAsked: "Checking",
  /** Only TeX Live has a year. MiKTeX comes with its name. */
  compilerVersion: (version: string, isLatex: boolean) => {
    if (!/^\d/.test(version)) return version
    return isLatex && /^\d{4}$/.test(version)
      ? `TeX Live ${version}`
      : `Version ${version}`
  },
  compilerUnknownVersion: "Works, but does not say which version it is",
  compilerMissing: (names: readonly string[]) =>
    names.length === 0
      ? "Not installed"
      : `Not installed: ${new Intl.ListFormat("en").format(names)}`,
  compilerBroken: "Does not work",
  unusableDescription: (file: string) => `${file} does not describe a compiler`,
  links: "Links",
  noSites: "The app asks before it opens a website for the first time.",
  sitesDetail: "Links to these websites open without asking.",
  forget: "Forget",
  forgetSite: (site: string) => `Forget ${site}`,
  texlab: "More suggestions for LaTeX",
  texlabDetail:
    "TexLab adds commands and packages to the suggestions while you type. It is a separate program by other people, under the GPL, version 3.0.",
  texlabState: {
    missing: "The download has about 10 MB and comes from github.com.",
    installed:
      "One is installed on this computer, and is used if it is version 5.21 or later. You can also download one for this app only: about 10 MB, from github.com.",
    downloaded: "It is downloaded and in use.",
  } satisfies Record<Exclude<TexlabState["is"], "unsupported">, string>,
  texlabProblem: {
    offline:
      "TexLab could not be downloaded. Look whether you are online, and try again.",
    damaged:
      "What arrived is not the TexLab that this app knows, so it was thrown away. Try again later.",
    failed:
      "TexLab could not be stored on this computer. Look whether there is space, and try again.",
  } satisfies Record<
    Exclude<TexlabState["download"], null | "running">,
    string
  >,
  downloadTexlab: "Download TexLab",
  downloadingTexlab: "Downloading TexLab",
  aboutTexlab: "About TexLab",
  texyon: "Texyon",
  texyonDetail:
    "Builds LaTeX inside the app, without a compiler on this computer. It is by other people, has another licence than this app, and is downloaded separately.",
  texyonState: {
    open: "You were not asked yet.",
    refused: "You did not want to download it.",
    agreed: "You agreed to download it.",
  } satisfies Record<Exclude<TexyonState, "hidden">, string>,
  downloadTexyon: "Download Texyon",

  // The folder that a project is written to
  folderProblem: {
    missing: {
      title: "The project’s folder cannot be found",
      detail: "If it is on a disk that is not connected, connect it.",
    },
    "other-folder": {
      title: "The project’s folder is gone, or another one is in its place",
      detail: "Nothing is written there until you decide.",
    },
    "not-a-folder": {
      title: "The project’s folder is not a folder any more",
      detail: "Something else has its name now.",
    },
    "not-allowed": {
      title: "The app may not write to the project’s folder",
      detail: "Change who may write to it, or choose another folder.",
    },
    "read-only": {
      title: "The disk with the project’s folder cannot be written to",
      detail: "Choose a folder on another disk.",
    },
    full: {
      title: "The disk with the project’s folder is full",
      detail: "Free some space on it.",
    },
    "in-use": {
      title: "Another program holds files in the project’s folder",
      detail: "Close that program.",
    },
    "name-too-long": {
      title: "The path of the project’s folder is too long",
      detail: "Choose a folder with a shorter path.",
    },
    swapped: {
      title: "The project’s folder changed while the app wrote to it",
      detail: "Nothing of it was replaced.",
    },
    disk: {
      title: "The project’s folder cannot be used",
      detail: "The disk does not say why.",
    },
    unsuitable: {
      title: "A project cannot be written to this folder",
      detail:
        "Choose a folder of its own for it, not your home folder or a whole disk.",
    },
    taken: {
      title: "A project is already written to this folder",
      detail:
        "It is another project, or this one with another account. Choose another folder.",
    },
    busy: {
      title: "Another copy of the app writes to the project’s folder",
      detail: "Close it there.",
    },
    records: {
      title: "The app does not know any more what it wrote to the folder",
      detail: "Restart the app.",
    },
    "records-damaged": {
      title: "The app’s list of what it wrote to your folders is damaged",
      detail: "Nothing is written to folders until the app has a new one.",
    },
    closed: {
      title: "The project’s folder is closed",
      detail: "Open it again.",
    },
  } satisfies Record<FolderProblem, { title: string; detail: string }>,
  /** After each of these, while it is true. */
  safeInApp: "Your project is safe in the app.",
  writeAgainHere: "Write there again",
  /** The system then asks, and says what it means. */
  repairRecords: "Start a new list",
  filesNotWritten: (count: number) =>
    count === 1
      ? "1 file could not be written to the folder"
      : `${count} files could not be written to the folder`,
  fileProblem: {
    missing: "Not there",
    "other-folder": "Not there",
    "not-a-folder": "A file is where a folder should be",
    "not-allowed": "You may not write there",
    "read-only": "The disk cannot be written to",
    full: "No space left",
    "in-use": "Another program holds it",
    "name-too-long": "The path is too long",
    swapped: "It changed at the same time",
    disk: "The disk does not say why",
    unsuitable: "Not in this folder",
    taken: "Not in this folder",
    busy: "Another copy of the app holds it",
    records: "The app could not remember it",
    "records-damaged": "The app could not remember it",
    closed: "The folder is closed",
  } satisfies Record<FolderProblem, string>,
  changedOutside: (count: number) =>
    count === 1
      ? "1 file in the folder was changed outside the app"
      : `${count} files in the folder were changed outside the app`,
  changedOutsideDetail: "They stay as they are until you decide.",
  decide: "Decide",
  outsideTitle: "Which version do you want to keep?",
  outsideDetail:
    "These files in the folder are not as the app wrote them. The version that you do not keep is lost.",
  outsideNone: "Nothing is left to decide",
  outsideKind: (change: OutsideChange) =>
    change.kind === "blocked"
      ? "A link or a folder has its place. Move that away, then check again."
      : change.deleting
        ? "Deleted in the project, but changed in the folder"
        : {
            changed: "Changed in the folder",
            deleted: "Deleted in the folder",
            foreign: "Was in the folder before",
          }[change.kind],
  /** What each choice does with a change. */
  keepOutside: ({ kind, deleting }: OutsideChange) =>
    deleting
      ? "Leave in folder"
      : kind === "deleted"
        ? "Delete in project"
        : "Take into project",
  keepProject: ({ kind, deleting }: OutsideChange) =>
    deleting
      ? "Delete in folder"
      : kind === "deleted"
        ? "Write again"
        : "Replace in folder",
  notTaken: {
    "not-text":
      "Not taken into the project: it is not UTF-8 text. Save it as UTF-8 in the other program, then try again.",
    "too-large": "Not taken into the project: it is too large.",
    changed: "It has changed again. Look at it before you decide.",
    "not-stored":
      "The app could not store it, so the file in the folder stays as it is.",
    "read-only": "You can read this project, but not change it.",
    failed: "This did not work. Try again.",
  } satisfies Record<WhyNotTaken, string>,
  keepAllOutside: "All as in the folder",
  keepAllProject: "All as in the project",
  ofFile: (what: string, path: string) => `${what}: ${path}`,

  // Uploading a project
  uploadTitle: (name: string) => `Upload ${name}?`,
  uploadDetail:
    "The server gets a copy of the project as it is now, without what was deleted from it. Whoever runs the server can read it. The project on this computer stays, and the two do not follow each other.",
  server: "Server",
  alsoVersions: (count: number) =>
    count === 1
      ? "Also upload its saved version"
      : `Also upload its ${count} saved versions`,
  alsoVersionsDetail:
    "They can contain text that you have deleted since. Everyone who can open the project on the server can read them.",
  upload: "Upload",

  // Servers
  servers: "Servers",
  serversDetail:
    "On a unitex server, you can work on a project with others and open it on other computers. You do not need one.",
  addServer: "Add a server",
  addServerDetail:
    "Enter its address, or paste a link that someone sent you to invite you.",
  serverAddress: "Address",
  serverAddressHint: "Such as latex.example.org",
  add: "Add",
  serverActions: (server: string) => `Actions for ${server}`,
  signedInAs: (address: string) => `Signed in as ${address}`,
  notSignedIn: "Not signed in",
  noAccountYet: "Nobody has an account there yet",
  ofServer: (what: string, server: string) => `${what}: ${server}`,
  serverSays: (server: string, what: string) => `${server}: ${what}`,
  serversInTrouble: (names: readonly string[]) =>
    `${new Intl.ListFormat("en").format(names)} cannot be used now`,
  serversInTroubleDetail:
    "Projects on this computer still work, and so do those that were open here before. Below, each server says what is wrong.",
  removeServer: "Remove",
  removeServerTitle: (server: string) => `Remove ${server}?`,
  removeServerDetail:
    "You are signed out, and its projects are deleted from this computer. They stay on the server.",
  removeWaitingDetail:
    "Some changes that others made on this computer were never sent, and are lost too.",
  removeUnsentDetail:
    "Removing the server deletes them from this computer. They are in these projects:",
  removeAnyway: "Remove anyway",
  serverNotAdded: {
    address: "This is not the address of a server.",
    insecure:
      "The address has to start with https://. Otherwise, others on the way could read your password and your projects. Only this computer itself works with http://.",
    unreachable:
      "There is no server at this address, or it cannot be reached. Check the address and your connection.",
    certificate:
      "The connection to this server is not secure, because its certificate is wrong or has expired. Tell whoever runs it.",
    moved: "This server sends the app on to another address.",
    "not-unitex":
      "There is a server at this address, but unitex does not run on it.",
    "app-outdated": "The server is newer than this app. Update the app first.",
    "server-outdated":
      "The server is older than this app. Whoever runs it has to update it first.",
    "too-many": "You have 20 servers already. Remove one first.",
    failed: "The server could not be stored on this computer.",
  } satisfies Record<ServerNotAdded, string>,
  movedTo: (address: string) =>
    `It sends the app on to ${address}. Add that one if you trust it.`,
  serverUnreachableBecause: {
    certificate: {
      title: "The connection to the server is not secure",
      detail:
        "Its certificate is wrong or has expired, so nothing is sent. Tell whoever runs it.",
    },
    moved: {
      title: "The server sends the app on to another address",
      detail:
        "The app does not follow, so that your work goes nowhere else. Ask whoever runs it for the right address.",
    },
    "not-unitex": {
      title: "Something other than unitex answers at this address",
      detail: "The server may be starting. Try again, or ask whoever runs it.",
    },
  },
  continueInBrowser: "Continue in your browser",
  continueInBrowserDetail: (server: string) =>
    `Sign in to ${server} there. This window goes on by itself once you are done.`,

  // Links that do not open
  linkRefused: "This link was not opened",
  linkRefusedBecause: {
    "too-long": "It is longer than 2,000 characters.",
    kind: "Only websites and email addresses open.",
    deceiving:
      "It has a user name in front of the website, which can hide where it leads.",
    failed: "No program on this computer took it.",
  },
}
export type ComputerText = typeof englishOfComputer

/** Like `useText`. */
export const useComputerText = (): ComputerText => englishOfComputer
