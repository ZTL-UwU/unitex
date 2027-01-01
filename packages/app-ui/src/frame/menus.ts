import { useHistoryText } from "../history/text.ts"
import { useText } from "../text.ts"
import { type FrameView, useFrame } from "./frame-context.ts"

export type Theme = "light" | "dark" | "system"

/** What people do with the open project. */
export interface FileCommands {
  /** Without these two, the person may not change the project. */
  onNewFile?: () => void
  onAddFiles?: () => void
  /** Null while there is no file open that can be formatted. */
  onFormatFile?: (() => void) | null
  /** The keys that do the same. */
  formatKeys?: string
  /** Null while there is nothing to make it from. */
  onDownloadPdf: (() => void) | null
  onDownloadProject: () => void
  onNameVersion?: () => void
  onSettings?: () => void
  onAllProjects: () => void
  /** Shows the folder that the project is written to. */
  onOpenFolder?: () => void
}

/** What every page has in its top bar. */
export interface AppCommands {
  theme: Theme
  onThemeChange: (theme: Theme) => void
  onAbout: () => void
  /** What is only for this person on this computer. */
  onComputerSettings?: () => void
}

/** A command, a switch, or a choice between a few things. */
export type MenuEntry =
  | {
      type: "command"
      label: string
      /** The keys that do the same. */
      keys?: string
      onSelect: (() => void) | null
    }
  | {
      type: "switch"
      label: string
      isOn: boolean
      onChange: (isOn: boolean) => void
    }
  | {
      type: "choice"
      label: string
      /** Not if the options speak for themselves. */
      showLabel: boolean
      value: string
      options: readonly { value: string; label: string }[]
      onChoose: (value: string) => void
    }

export interface Menu {
  label: string
  /** With lines between them. */
  groups: readonly (readonly MenuEntry[])[]
}

/**
 * Everything in the menus of the top bar. The menu bar and the one menu of a
 * phone both show this list.
 */
export function useMenus({
  app,
  file,
}: {
  app: AppCommands
  file?: FileCommands
}): readonly Menu[] {
  const text = useText()
  const history = useHistoryText()
  const frame = useFrame()

  /** Nothing if there is no way to do it. */
  const command = (
    label: string,
    onSelect?: (() => void) | null,
    keys?: string
  ) =>
    onSelect === undefined
      ? []
      : [{ type: "command", label, onSelect, keys } as const]
  const { onNewFile } = file ?? {}
  const newFile =
    onNewFile &&
    (() => {
      // Its name is asked for there.
      frame?.showFiles()
      onNewFile()
    })
  const { onFormatFile } = file ?? {}
  const formatFile =
    onFormatFile &&
    (() => {
      // What changes should be in view.
      frame?.filePicked()
      onFormatFile()
    })
  const files = file
    ? [
        [
          ...command(text.newFile, newFile),
          ...command(text.addFiles, file.onAddFiles),
        ],
        command(text.formatFile, formatFile, file.formatKeys),
        [
          ...command(text.downloadPdf, file.onDownloadPdf),
          ...command(text.downloadProject, file.onDownloadProject),
        ],
        command(history.addTagMenu, file.onNameVersion),
        command(text.openFolder, file.onOpenFolder),
        [
          ...command(text.projectSettings, file.onSettings),
          ...command(text.computerSettings, app.onComputerSettings),
        ],
        command(text.allProjects, file.onAllProjects),
      ]
    : [command(text.computerSettings, app.onComputerSettings)]

  const views: readonly FrameView[] =
    frame?.size === "narrow"
      ? ["editor", "preview"]
      : ["editor", "split", "preview"]
  const panels: MenuEntry[][] = frame
    ? [
        [
          {
            type: "choice",
            label: text.view,
            showLabel: false,
            value: frame.view,
            options: views.map((value) => ({ value, label: text[value] })),
            onChoose: (value) => frame.setView(value as FrameView),
          },
        ],
        [
          {
            type: "switch",
            label: text.files,
            isOn: frame.filesOpen,
            onChange: frame.toggleFiles,
          },
          {
            type: "switch",
            label: text.problems,
            isOn: frame.problemsOpen,
            onChange: frame.setProblemsOpen,
          },
        ],
      ]
    : []
  const theme: MenuEntry = {
    type: "choice",
    label: text.theme,
    showLabel: true,
    value: app.theme,
    options: (["light", "dark", "system"] as const).map((value) => ({
      value,
      label: text[value],
    })),
    onChoose: (value) => app.onThemeChange(value as Theme),
  }

  const fileGroups = files.filter((group) => group.length > 0)
  return [
    ...(fileGroups.length > 0
      ? [{ label: text.fileMenu, groups: fileGroups }]
      : []),
    { label: text.view, groups: [...panels, [theme]] },
    { label: text.help, groups: [command(text.about, app.onAbout)] },
  ]
}
