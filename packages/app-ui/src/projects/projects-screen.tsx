import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import { Spinner } from "@unitex/ui/components/spinner"
import {
  ChevronDownIcon,
  DownloadIcon,
  FileArchiveIcon,
  FolderIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import type { ReactNode } from "react"

import { MoreMenu } from "../menu.tsx"
import { useText } from "../text.ts"

export interface ListedProject {
  id: string
  name: string
  changedAt: Date
}

/** The projects on this device. Fills the window below a `TopBar`. */
export function ProjectsScreen({
  projects,
  importing = false,
  notice,
  link,
  onNew,
  onImport,
  onRename,
  onDownload,
  onDelete,
}: {
  /** Null while they load. */
  projects: readonly ListedProject[] | null
  importing?: boolean
  /** A `Message` as a bar. */
  notice?: ReactNode
  /** The name of a project, as a link that opens it. */
  link: (project: ListedProject, className: string) => ReactNode
  onNew: () => void
  onImport: (from: "folder" | "zip") => void
  onRename: (project: ListedProject) => void
  onDownload: (project: ListedProject) => void
  onDelete: (project: ListedProject) => void
}) {
  const text = useText()
  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      {notice}
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6 sm:py-10">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-lg font-medium">{text.projects}</h2>
          <ImportMenu importing={importing} onImport={onImport} />
          <Button size="sm" onClick={onNew}>
            <PlusIcon data-icon="inline-start" />
            {text.newProject}
          </Button>
          <p className="basis-full text-sm text-muted-foreground">
            {text.projectsDetail}
          </p>
        </div>
        {projects?.length === 0 && (
          <div className="rounded-lg border border-dashed px-4 py-12 text-center text-sm">
            <p className="font-medium">{text.noProjects}</p>
            <p className="text-muted-foreground">{text.noProjectsDetail}</p>
          </div>
        )}
        {projects && projects.length > 0 && (
          <ul
            role="list"
            aria-label={text.projects}
            className="flex flex-col divide-y border-y"
          >
            {projects.map((project) => (
              <li
                key={project.id}
                className="relative flex items-center gap-2 py-1 pr-1 pl-2 hover:bg-muted/50"
              >
                <div className="flex min-w-0 flex-1 flex-col py-1.5 sm:flex-row sm:items-center sm:gap-4">
                  {/* The link covers the whole row. */}
                  {link(
                    project,
                    "min-w-0 flex-1 truncate text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                  )}
                  <time
                    dateTime={project.changedAt.toISOString()}
                    className="shrink-0 text-sm text-muted-foreground tabular-nums"
                  >
                    {text.changed(project.changedAt)}
                  </time>
                </div>
                <div className="relative z-10">
                  <MoreMenu
                    label={text.projectActions(project.name)}
                    items={[
                      {
                        label: text.rename,
                        icon: <PencilIcon />,
                        onSelect: () => onRename(project),
                      },
                      {
                        label: text.download,
                        icon: <DownloadIcon />,
                        onSelect: () => onDownload(project),
                      },
                      {
                        label: text.delete,
                        icon: <Trash2Icon />,
                        destructive: true,
                        onSelect: () => onDelete(project),
                      },
                    ]}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  )
}

function ImportMenu({
  importing,
  onImport,
}: {
  importing: boolean
  onImport: (from: "folder" | "zip") => void
}) {
  const text = useText()
  if (importing) {
    return (
      <Button size="sm" variant="outline" disabled role="status">
        <Spinner
          data-icon="inline-start"
          role="presentation"
          aria-label={undefined}
          aria-hidden
        />
        {text.importing}
      </Button>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant="outline" />}>
        {text.import}
        <ChevronDownIcon
          data-icon="inline-end"
          className="text-muted-foreground"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        <DropdownMenuItem onClick={() => onImport("folder")}>
          <FolderIcon />
          {text.importFolder}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onImport("zip")}>
          <FileArchiveIcon />
          {text.importZip}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
