import { SheetClose } from "@unitex/ui/components/sheet"
import { FilePlusIcon, UploadIcon, XIcon } from "lucide-react"
import type { ComponentProps } from "react"

import { useFrame } from "../frame/frame-context.ts"
import { IconButton } from "../icon-button.tsx"
import { useText } from "../text.ts"
import { FileTree } from "./file-tree.tsx"

/** For the `files` slot of `EditorFrame`. */
export function FilesPanel({
  onNewFile,
  onAddFiles,
  ...tree
}: ComponentProps<typeof FileTree> & {
  /** For a new file in the folder of what is selected. */
  onNewFile?: () => void
  onAddFiles?: () => void
}) {
  const text = useText()
  const inSheet = useFrame()?.size !== "wide"
  return (
    <div className="flex h-full flex-col on-window">
      <div className="flex h-9 shrink-0 items-center pr-2 pl-4 text-muted-foreground">
        <h2 className="mr-auto text-xs font-medium">{text.files}</h2>
        {onNewFile && (
          <IconButton label={text.newFile} onClick={onNewFile}>
            <FilePlusIcon />
          </IconButton>
        )}
        {onAddFiles && (
          <IconButton label={text.addFiles} onClick={onAddFiles}>
            <UploadIcon />
          </IconButton>
        )}
        {inSheet && (
          <SheetClose
            render={
              <IconButton label={text.close}>
                <XIcon />
              </IconButton>
            }
          />
        )}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {tree.files.length === 0 && !tree.naming && (
          // Over the tree, which takes files that are dropped here.
          <p className="pointer-events-none absolute px-4 py-1 text-sm text-muted-foreground">
            {text.noFiles}
          </p>
        )}
        <FileTree {...tree} />
      </div>
    </div>
  )
}
