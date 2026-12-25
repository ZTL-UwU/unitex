import { Button } from "@unitex/ui/components/button"
import {
  FilePlusIcon,
  FileTextIcon,
  FolderOpenIcon,
  PlusIcon,
  UploadIcon,
} from "lucide-react"

import { useFrame } from "../frame/frame-context.ts"
import { useText } from "../text.ts"
import { Message } from "./message.tsx"

/** Fills the window below a `TopBar`. Buttons appear for what can be done. */
export function NoProjectOpen({
  onNew,
  onOpen,
}: {
  onNew?: () => void
  onOpen?: () => void
}) {
  const text = useText()
  return (
    <Message
      icon={<FolderOpenIcon />}
      title={text.noProject}
      detail={text.noProjectDetail}
      actions={
        <>
          {onNew && (
            <Button size="sm" onClick={onNew}>
              <PlusIcon data-icon="inline-start" />
              {text.newProject}
            </Button>
          )}
          {onOpen && (
            <Button size="sm" variant="outline" onClick={onOpen}>
              <FolderOpenIcon data-icon="inline-start" />
              {text.openProject}
            </Button>
          )}
        </>
      }
    />
  )
}

/** Takes the place of the editor. */
export function EmptyProject({
  onNewFile,
  onAddFiles,
}: {
  onNewFile?: () => void
  onAddFiles?: () => void
}) {
  const text = useText()
  const frame = useFrame()
  return (
    <Message
      icon={<FilePlusIcon />}
      title={text.emptyProject}
      detail={onNewFile && text.emptyProjectDetail}
      actions={
        <>
          {onNewFile && (
            <Button
              size="sm"
              onClick={() => {
                // Its name is asked for there.
                frame?.showFiles()
                onNewFile()
              }}
            >
              <FilePlusIcon data-icon="inline-start" />
              {text.newFile}
            </Button>
          )}
          {onAddFiles && (
            <Button size="sm" variant="outline" onClick={onAddFiles}>
              <UploadIcon data-icon="inline-start" />
              {text.addFiles}
            </Button>
          )}
        </>
      }
    />
  )
}

/** For `empty` of `FileTabs`. */
export function NoFileOpen() {
  const text = useText()
  return (
    <Message
      icon={<FileTextIcon />}
      title={text.noFileOpen}
      detail={text.noFileOpenDetail}
    />
  )
}
