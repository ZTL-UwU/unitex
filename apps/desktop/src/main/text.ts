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
}
