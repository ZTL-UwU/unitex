import type { FailureReason, MissingItem } from "@unitex/compiler-api"
import type { PathProblem } from "@unitex/project-model"
import type { ErrorCode, Role } from "@unitex/server-api"
import { createContext, useContext } from "react"

import type { System } from "./computer/types.ts"
import type { StorageProblem } from "./storage-problem.ts"
import { timeAgo } from "./time-ago.ts"

/** Such as "Ann, Ben and 3 others". */
function listPeople(names: readonly string[]): string {
  const shown = names.length > 4 ? names.slice(0, 3) : names
  const others = names.length - shown.length
  return new Intl.ListFormat("en").format([
    ...shown,
    ...(others > 0 ? [`${others} others`] : []),
  ])
}

const day = (date: Date) =>
  date.toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })

/**
 * All text the components show, in one object. To translate, write a second
 * object of type `Text` and pass it to `TextProvider`. Text that depends on a
 * value is a function, so that each language can order and count its own way.
 */
export const english = {
  // Frame
  files: "Files",
  editor: "Editor",
  split: "Editor and preview",
  preview: "Preview",
  fileMenu: "File",
  view: "View",
  help: "Help",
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
  fileDeleted: (name: string) => `${name} was deleted`,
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
  showPreview: "Show preview",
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
  buildNow: "Build now",
  /** By what the build is at. */
  stopBuild: {
    queued: "Stop waiting for the server",
    loading: "Stop loading the engine",
    running: "Stop building",
  },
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
  makingPdf: "Making the PDF",
  /** The same where there is little room, beside a spinner. */
  pdf: "PDF",
  pdfErrors: "There is no PDF, because the document has errors",
  pdfWithErrors: "The PDF was made from a document with errors",
  pdfFailed: "The PDF could not be made",
  pdfFailedBecause: {
    crash: "The engine stopped working.",
    timeout: "The engine took too long.",
    memory: "The engine ran out of memory.",
  },

  // Compilers on this computer
  noCompiler: "No LaTeX compiler on this computer",
  brokenCompiler: "The LaTeX compiler on this computer does not work",
  brokenCompilerDetail: "The settings show what it says.",
  /** What to install, for someone who never did. */
  installLatex: {
    linux:
      "Install TeX Live with your system’s package manager: texlive-full on Ubuntu and Debian, texlive-scheme-full on Fedora, or texlive-meta on Arch.",
    macos: "Install MacTeX. It has everything that LaTeX needs on a Mac.",
    windows: "Install TeX Live. It has everything that LaTeX needs on Windows.",
  } satisfies Record<System, string>,
  installLatexLink: {
    linux: "About TeX Live",
    macos: "Get MacTeX",
    windows: "Get TeX Live",
  } satisfies Record<System, string>,
  showCompilers: "Show compilers",

  // Both are also in the menus
  computerSettings: "Settings on this computer",
  openFolder: "Open folder",

  // People
  people: (count: number) =>
    count === 1 ? "1 other person here" : `${count} other people here`,
  peopleNamed: (names: readonly string[]) =>
    `${listPeople(names)} ${names.length === 1 ? "is" : "are"} here`,
  offline: "Offline",
  offlineDetail:
    "Your changes are saved on this device. They sync when you are back online.",
  reconnecting: "Reconnecting",
  reconnectingDetail:
    "Your changes are saved on this device. They sync when the server answers.",
  viewOffline: "You see the project as it was last on this device.",
  unstoredDetail:
    "The browser does not store your changes. Keep this window open until they are sent, or download the project.",
  onlyInWindow:
    "Your last changes are only in this window. You can only read this project now, so they are not sent. Download the project to keep them.",
  notTakenOffline:
    "Your last changes are only on this device. You can only read this project now, so they are not sent.",
  sending: "Sending changes",
  sendingDetail:
    "Your latest changes are saved on this device, and not on the server yet.",
  readOnly: "Read only",
  readOnlyDetail:
    "You can read this project. To change it, ask one of its owners.",

  // A project on the server
  needsConnection: "This project needs a connection",
  needsConnectionDetail:
    "It was never open on this device. After the first time, it also opens offline.",
  notFilled: "This project has no files yet",
  notFilledDetail: "Choose what to write it in.",
  notFilledWait: "Someone who can edit it has to open it first.",
  start: "Start",
  lostAccess: "You have no access to this project any more",
  lostAccessDetail:
    "It was deleted, or you were removed from it. Ask one of its owners for an invitation.",
  lostUnsent:
    "Some of your changes did not reach the server. They are still here. Download them if you want to keep them.",
  deleteCopy: "Delete from this device",
  notTaken: "Your last changes are not in the project",
  notTakenDetail:
    "You can only read it now, so others do not see them. Download your version, or discard it to see the project as it is.",
  downloadMine: "Download my version",
  discard: "Discard my changes",
  discardTitle: "Discard your changes?",
  discardDetail: "What the server does not have yet is lost.",
  stuck: "Some of your changes cannot be added to the project",
  /** `hasText`: there is something to download. */
  stuckDetail: (hasText: boolean) =>
    `They build on changes that are missing here, probably because a window closed too early. If this project is open in another window, look there first. Otherwise, ${hasText ? "download their text and add it again" : "make them again"}.`,
  downloadText: "Download the text",
  discardStuck: "Discard these changes",
  discardStuckTitle: "Discard these changes?",
  discardStuckDetail:
    "They are deleted from this device, and nobody else has them. The rest of the project stays as it is.",
  stuckNotDiscarded: "They could not be deleted from this device. Try again.",
  stuckFile: (project: string) => `${project}, changes not added`,
  syncEnded: {
    refused: "The server does not take your changes",
    "too-large": "This project is too large for the server",
  },
  syncEndedDetail: {
    refused: (isStored: boolean) =>
      `They are ${isStored ? "saved on this device" : "only in this window"}. Download the project to be safe, then try again.`,
    "too-large": (isStored: boolean) =>
      `Your changes are ${isStored ? "saved on this device" : "only in this window"}, and others do not see them. Delete some text, then try again.`,
  },
  notUploaded: (paths: readonly string[]) =>
    paths.length === 1
      ? `${paths[0]} was not uploaded`
      : `${paths.length} files were not uploaded`,
  notArrived: (paths: readonly string[]) =>
    paths.length === 1
      ? `${paths[0]} is not here yet`
      : `${paths.length} files are not here yet`,
  /** `isOnline`: whoever reads this. */
  notArrivedDetail: (isOnline: boolean) =>
    isOnline
      ? "The person who added it may be offline. The preview shows it as soon as it arrives."
      : "It was never on this device. The preview shows it once you are back online.",
  notArrivedHere: (isOnline: boolean) =>
    isOnline
      ? "The person who added it may be offline. It shows as soon as it arrives."
      : "It was never on this device. It shows once you are back online.",

  // Signing out while something is unsent
  unsentTitle: "Some changes are not on the server yet",
  unsentDetail:
    "Signing out deletes them from this device. They are in these projects:",
  silentTitle: "Another window did not answer",
  silentDetail:
    "It may have changes that are not on the server yet, and signing out deletes them. Go to that window first, then sign out again.",
  silentToo:
    "Another window did not answer and may have more changes. Go to that window first, then sign out again.",
  signOutAnyway: "Sign out anyway",
  unsentWaiting:
    "Some changes on this device are not on the server yet. They are sent when the person who made them signs in again.",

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
  changed: (date: Date) => `Changed ${day(date)}`,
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
  inThisBrowser: "In this browser",
  onTheServer: "On the server",
  localProjectsDetail:
    "Projects marked “In this browser” are stored only here. Clearing this site’s data deletes them, so copy them to the server or download them.",
  notHere: "Needs a connection",
  notSent: "Changes not sent yet",
  onlyHere: "Changes only on this device",
  noAccess: "No access any more",
  copyToServer: "Copy to the server",
  copying: "Copying",
  /** `server` is its address, where people use several. */
  incompleteServerCopy: (name: string, server = "the server") =>
    `${name} is on ${server} now, but not all of its files`,
  versionsNotCopied: (count: number) =>
    count === 1
      ? "1 saved version is damaged and was left out."
      : `${count} saved versions are damaged and were left out.`,
  copyFailed: "The project was not copied",
  copiedToServer: (name: string, server = "the server") =>
    `${name} is on ${server} now`,
  copiedToServerDetail:
    "The one in this browser is still there. Changes in one do not show up in the other.",
  deleteOriginal: "Delete the one in this browser",
  keepBoth: "Keep both",
  signedOutDetail: (hasLocal: boolean) =>
    `Sign in to see your projects on the server.${hasLocal ? " Those below are stored only in this browser, and clearing its site data deletes them." : ""}`,
  noAccountYet:
    "Nobody has an account on this server yet. The first one becomes its administrator.",
  createFirstAccount: "Create the first account",
  where: "Where",
  whereDetail: {
    server: "You can share it, and open it on other devices.",
    browser: "Only you can open it, and only here.",
  },
  nameNotAllowed: "Use a name without line breaks or invisible characters.",
  deleteSharedDetail: (others: readonly string[]) =>
    others.length === 0
      ? "Nobody else has access. All its files are deleted for good."
      : `${listPeople(others)} ${others.length === 1 ? "loses" : "lose"} access, and all its files are deleted for good.`,
  leaveProject: (name: string) => `Leave ${name}?`,
  leaveProjectDetail: "You can come back only if an owner invites you again.",
  onlyOwner: (name: string) => `You are the only owner of ${name}`,
  onlyOwnerDetail:
    "A project always needs an owner. Before you leave, make someone else an owner. You can also delete the project.",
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
  notStoredLimit:
    "It is more than the app can store at once, which is 512 MiB.",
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
  /** What is stored could not be read. */
  storageProblem: {
    newer: {
      title: "Your projects need a newer version of the app",
      detail: "Nothing is lost. Reload the page to get it.",
    },
    damaged: {
      title: "What is stored of your projects is damaged",
      detail: "The app changes nothing in it.",
    },
    full: {
      title: "There is no space left to open your projects",
      detail: "Nothing is lost. Free some space on this device, then reload.",
    },
    limit: {
      title: "This is more than the app can read at once",
      detail: "Nothing is lost. A project can take up to 512 MiB.",
    },
    failed: {
      title: "The browser does not give access to its storage",
      detail:
        "Projects are stored in the browser. Allow this site to store data, then reload.",
    },
  } satisfies Record<StorageProblem, { title: string; detail: string }>,
  showFile: "Show the file",
  startWithout: "Start without them",
  startWithoutDetail:
    "You can also start without your projects. Then this file is kept under another name.",
  insecurePage: "Open this page over HTTPS or on localhost",
  insecurePageDetail:
    "Browsers do not offer what the app needs over plain HTTP.",
  notFound: "There is nothing at this address",
  crashed: "Something went wrong in the app",
  crashedDetail: "Text you typed before is saved. Reload the page to go on.",
  reload: "Reload",

  serverProjectNotFound: "You cannot open this project",
  serverProjectNotFoundDetail: (address: string) =>
    `It was deleted, or you have no access to it as ${address}. Ask one of its owners for an invitation.`,

  // The server
  connecting: "Asking the server",
  serverUnreachable: "The server cannot be reached",
  serverUnreachableDetail:
    "Check your connection. Projects in this browser still work.",
  appOutdated: "This page is older than the server",
  appOutdatedDetail:
    "Reload it to sign in. Projects in this browser still work.",
  serverOutdated: "The server is older than this app",
  serverOutdatedDetail:
    "Whoever runs it has to update it before you can sign in. Projects in this browser still work.",
  serverUnreachableHere:
    "Check your connection. Projects that were open on this device still work, and your changes are sent later.",
  serverProjectsFailed: (server = "the server") =>
    `Your projects on ${server} could not be loaded`,

  // Why the server refused, in place of its own words
  serverProblem: {
    "invalid-request": "The server does not accept this.",
    "hash-mismatch": "The file was damaged on its way. Try again.",
    "signed-out": "You are signed out. Sign in and try again.",
    "wrong-credentials":
      "The address or the password is wrong. If you forgot your password, ask whoever runs this server for a new one.",
    forbidden: "Your role does not allow this any more.",
    "wrong-origin":
      "The server expects to be opened at another address. Ask whoever runs it for the right one.",
    "invitation-needed":
      "You need an invitation to create an account here. Ask someone who has one.",
    "setup-code-wrong":
      "This is not the code from the log. The server makes a new one each time it starts, so use the last.",
    "not-found": "This no longer exists, or you have no access to it any more.",
    "invitation-invalid":
      "This invitation was used or taken back, or has expired.",
    "email-taken": "There is already an account with this address. Sign in.",
    "last-owner":
      "A project always needs an owner. Make someone else an owner first.",
    "already-filled": "Someone else has opened this new project first.",
    "too-large": "This is larger than the server accepts.",
    "too-many-requests": "That was too many tries. Wait a minute.",
    internal: "Something went wrong on the server. Try again later.",
    "storage-unavailable":
      "The server cannot store or read files at the moment. Try later, or tell whoever runs it.",
    "provider-unavailable":
      "The other sign-in service cannot be reached now. Try later, or use a password.",
    /** No answer at all. */
    offline: "The server cannot be reached. Check your connection.",
  } satisfies Record<ErrorCode | "offline", string>,

  // Signing in. `provider` is the name that the server gives its provider.
  signIn: "Sign in",
  signOut: "Sign out",
  createAccount: "Create account",
  yourName: "Name",
  yourNameDetail: "Others in your projects see it.",
  email: "Email",
  emailNotValid: "Enter an email address, such as ann@example.com.",
  password: "Password",
  passwordNeeded: "Enter your password.",
  newPasswordDetail: "At least 10 characters.",
  newPasswordNotValid: "Use 10 to 128 characters.",
  showPassword: "Show password",
  or: "or",
  continueWith: (provider: string) => `Continue with ${provider}`,
  noAccount: "No account yet?",
  haveAccount: "Already have an account?",
  accountByInvitation: "No account yet? Ask someone who has one to invite you.",
  accountByProvider: (provider: string) =>
    `No account yet? Continue with ${provider} to get one.`,
  firstAccount: "Create the first account",
  firstAccountDetail: (server = "this server") =>
    `It becomes the administrator of ${server}, who can invite others.`,
  setupCode: "Setup code",
  setupCodeDetail:
    "It shows that this server is yours. The server wrote it to its log when it started. With Docker Compose, “docker compose logs” shows the log.",
  setupCodeNeeded: "Enter the code from the server’s log.",
  /** By the code in the address that the provider's sign-in ends at. */
  providerProblem: (provider: string): Record<string, string> => ({
    account_not_linked: `There is an account with your address that was not made with ${provider}. Sign in with its password.`,
    "email-taken": `There is an account with your address that was not made with ${provider}. Sign in with its password.`,
    access_denied: `${provider} did not let you in.`,
    email_not_found: `${provider} did not tell your email address, and an account needs one.`,
  }),
  providerFailed: (provider: string) =>
    `Signing in with ${provider} did not work. Try again.`,

  // Invitations
  invitedTo: (project: string) => `Join ${project}`,
  invitedToServer: "Create your account",
  invitedBy: "Invited by",
  yourRole: "Your role",
  worksUntil: "Works until",
  date: day,
  signedInAs: "Signed in as",
  join: "Join project",
  signInAndJoin: "Sign in and join",
  createAccountAndJoin: "Create account and join",
  useOtherAccount: "Use another account",
  invitationInvalid: "This invitation does not work any more",
  invitationInvalidDetail:
    "Each one lets one person in. It was used or taken back, or has expired. If you used it yourself, sign in. If not, ask for a new one.",
  invitationMissing: "The invitation is not in this address",
  invitationMissingDetail: "Open the whole link that you were sent once more.",
  invitationNotNeeded: "You already have an account here",
  invitationNotNeededDetail:
    "This invitation only creates accounts. It still works for someone else.",

  // Account
  account: "Account",
  accountOf: (name: string, initials: string) =>
    `${initials}, account of ${name}`,
  changePassword: "Change password",
  changePasswordDetail: "This signs you out on your other devices.",
  noPasswordWith: (provider: string) =>
    `If you sign in with ${provider}, you change your password there.`,
  currentPassword: "Current password",
  newPassword: "New password",
  currentPasswordWrong: "This is not your current password.",
  passwordChanged: "Your password is changed",
  passwordChangedDetail: "You are signed out on your other devices.",
  inviteToServer: "Invite someone",
  inviteToServerDetail:
    "They get an account on this server, and no access to any project.",

  // Sharing
  role: {
    owner: "Owner",
    editor: "Editor",
    commenter: "Commenter",
    viewer: "Viewer",
  } satisfies Record<Role, string>,
  roleDetail: {
    owner: "Can also share and delete the project",
    editor: "Can change text and files",
    commenter: "Can read and comment",
    viewer: "Can only read",
  } satisfies Record<Role, string>,
  shareProject: (name: string) => `Share ${name}`,
  membersOf: (name: string) => `Members of ${name}`,
  members: "Members",
  you: "You",
  roleOf: (name: string) => `Role of ${name}`,
  onlyOwnerHere: "The only owner. A project always needs one.",
  remove: "Remove",
  removeMember: (name: string) => `Remove ${name}`,
  removeMemberTitle: (name: string) => `Remove ${name}?`,
  removeMemberDetail: "They lose access to the project at once.",
  alsoRevoke: (count: number) =>
    count === 1
      ? "Also revoke the open link"
      : `Also revoke the ${count} open links`,
  alsoRevokeDetail: "Anyone who has an open link can use it to come back.",
  giveUpOwner: "Stop being an owner?",
  giveUpOwnerDetail:
    "You can no longer share or delete the project. Only another owner can change that.",
  change: "Change",
  inviteByLink: "Invite by link",
  inviteRole: "Role",
  expiresAfter: "Expires after",
  days: (count: number) => (count === 1 ? "1 day" : `${count} days`),
  createLink: "Create link",
  invitationLink: "Invitation link",
  copyLink: "Copy link",
  copied: "Copied",
  notCopied: "Select the link and copy it.",
  linkDetail: "Send it to one person. It lets one in, and is shown only now.",
  openInvitations: "Open links",
  invitationFor: (role: Role | null) =>
    ({
      owner: "For an owner",
      editor: "For an editor",
      commenter: "For a commenter",
      viewer: "For a viewer",
      account: "For an account",
    })[role ?? "account"],
  invitationTimes: (createdAt: Date, expiresAt: Date, now: Date) =>
    `Made ${timeAgo(createdAt, now, "en")}, works until ${day(expiresAt)}`,
  revoke: "Revoke",
  revokeInvitation: (what: string, times: string) =>
    `Revoke the link ${what.toLowerCase()}, ${times.toLowerCase()}`,

  // Saving
  notSaved: "Your latest changes are not saved",
  /** Everything so far has reached the server. */
  notSavedHere: "This device does not store the project",
  notSavedDetail: {
    "on-server":
      "Your changes are on the server. Without a connection, what you type is lost when this window closes.",
    full: "There is no space left for this site. Free some space, or download the project now. Closing this window loses the changes.",
    failed:
      "The browser does not store them. Download the project now. Closing this window loses the changes.",
    "too-large":
      "They are more than the app can store at once, which is 512 MiB. Download the project now. Closing this window loses the changes.",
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
  buildStopped: "You stopped the build",
  buildStoppedDetail: "It starts again when the text changes.",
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

/** For the desktop app, which is no browser and has no site. */
export const englishOnDesktop: Text = {
  ...english,
  editorFailedDetail: "Try again. Your text is safe.",
  inBrowser: "Part of this app",
  notSavedDetail: {
    ...english.notSavedDetail,
    full: "There is no space left. Free some space, or download the project now. Closing this window loses the changes.",
    failed:
      "The app cannot store them. Download the project now. Closing this window loses the changes.",
  },
  projectsDetail:
    "Projects are stored only on this computer. Download a copy of what you want to keep safe.",
  unstoredDetail:
    "The app cannot store your changes. Keep this window open until they are sent, or download the project.",
  inThisBrowser: "On this computer",
  localProjectsDetail:
    "Projects marked “On this computer” are stored only here. Upload them to a server, or download a copy of what you want to keep safe.",
  copyToServer: "Upload to a server",
  copying: "Uploading",
  copyFailed: "The project was not uploaded",
  copiedToServerDetail:
    "The one on this computer is still there. Changes in one do not show up in the other.",
  deleteOriginal: "Delete the one on this computer",
  serverUnreachableDetail:
    "Check your connection. Projects on this computer still work.",
  appOutdated: "This app is older than the server",
  appOutdatedDetail:
    "Update the app to use this server. Projects on this computer still work.",
  serverOutdatedDetail:
    "Whoever runs it has to update it before you can use it. Projects on this computer still work.",
  notStored: "The app could not store it.",
  projectNotFound: "This project is not on this computer",
  projectNotFoundDetail: "It was deleted, or it is on another computer.",
  projectNewerDetail: "Update the app to open it.",
  storageProblem: {
    ...english.storageProblem,
    newer: {
      title: english.storageProblem.newer.title,
      detail:
        "A newer version has changed how they are stored. Nothing is lost. Update the app to open them.",
    },
    damaged: {
      title: "The file with your projects is damaged",
      detail:
        "The app changes nothing in it. If you have a backup of this file, put it in its place and try again.",
    },
    full: {
      title: english.storageProblem.full.title,
      detail: "Nothing is lost. Free some space on the disk, then try again.",
    },
    failed: {
      title: "The app cannot read its projects",
      detail:
        "Nothing was deleted. Try again. If that does not help, restart the app.",
    },
  },
  crashedDetail: "Text you typed before is saved. Reload the window to go on.",
}

const TextContext = createContext<Text>(english)
export const TextProvider = TextContext.Provider
export function useText(): Text {
  return useContext(TextContext)
}
