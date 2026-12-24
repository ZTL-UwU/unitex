import { Alert, AlertDescription } from "@unitex/ui/components/alert"
import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@unitex/ui/components/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@unitex/ui/components/input-group"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
} from "@unitex/ui/components/item"
import { Spinner } from "@unitex/ui/components/spinner"
import {
  ChevronDownIcon,
  DownloadIcon,
  FileArchiveIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  InfoIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SearchXIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"

import { MoreMenu } from "../menu.tsx"
import { useText } from "../text.ts"

export interface ListedProject {
  id: string
  name: string
  changedAt: Date
}

/** Fewer than this can be seen at a glance. */
const SEARCH_FROM = 6

/** Whether every word of the search is somewhere in the name. */
const matches = (name: string, query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => name.toLowerCase().includes(word))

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
  const now = useNow()
  const [query, setQuery] = useState("")
  const count = projects?.length ?? 0
  const canSearch = count > 0 && (count >= SEARCH_FROM || query !== "")
  const shown = projects?.filter(({ name }) => matches(name, query.trim()))
  const buttons = (
    <>
      <ImportMenu importing={importing} onImport={onImport} />
      <Button onClick={onNew}>
        <PlusIcon data-icon="inline-start" />
        {text.newProject}
      </Button>
    </>
  )

  return (
    <div className="min-h-0 flex-1 sm:p-2 sm:pt-0">
      <main className="size-full overflow-y-auto bg-background max-sm:border-t sm:rounded-xl sm:panel-edge">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 sm:px-8 sm:py-12">
          {notice}
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <h2 className="text-2xl font-semibold tracking-tight">
              {text.projects}
            </h2>
            {count > 0 && <div className="flex gap-2">{buttons}</div>}
          </div>
          <Alert role="note" className="border-transparent bg-muted/60">
            <InfoIcon className="text-muted-foreground!" />
            <AlertDescription>{text.projectsDetail}</AlertDescription>
          </Alert>
          {projects && count === 0 && (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <FolderOpenIcon />
                </EmptyMedia>
                <EmptyTitle>{text.noProjects}</EmptyTitle>
                <EmptyDescription>{text.noProjectsDetail}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <div className="flex flex-wrap justify-center gap-2">
                  {buttons}
                </div>
              </EmptyContent>
            </Empty>
          )}
          {canSearch && <Search query={query} onChange={setQuery} />}
          {/* It has to be there before the text, or nobody hears of it. */}
          <div role="status" className="empty:hidden">
            {canSearch && shown?.length === 0 && (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SearchXIcon />
                  </EmptyMedia>
                  <EmptyTitle className="wrap-anywhere">
                    {text.noProjectFound(query.trim())}
                  </EmptyTitle>
                </EmptyHeader>
              </Empty>
            )}
          </div>
          {shown && shown.length > 0 && (
            <ItemGroup
              aria-label={text.projects}
              // The text of the rows lines up with the title.
              className="-mx-3 w-auto gap-0.5! max-sm:-mx-2"
            >
              {shown.map((project) => (
                <Item
                  key={project.id}
                  role="listitem"
                  size="xs"
                  title={`${project.name}\n${text.changed(project.changedAt)}`}
                  className="relative min-h-14 flex-nowrap gap-3 px-3 hover:bg-muted max-sm:px-2"
                >
                  <ItemMedia className="size-8 rounded-lg bg-kind-document/10 text-kind-document dark:bg-kind-document/15">
                    <FileTextIcon className="size-4" />
                  </ItemMedia>
                  <ItemContent className="min-w-0 gap-0 sm:flex-row sm:items-center sm:gap-4">
                    {/* The link covers the whole row. */}
                    {link(
                      project,
                      "min-w-0 flex-1 truncate font-medium outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
                    )}
                    <time
                      dateTime={project.changedAt.toISOString()}
                      className="shrink-0 text-muted-foreground max-sm:text-xs"
                    >
                      {text.timeAgo(project.changedAt, now)}
                    </time>
                  </ItemContent>
                  <ItemActions className="relative z-10">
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
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          )}
        </div>
      </main>
    </div>
  )
}

/** The time, by the minute. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function Search({
  query,
  onChange,
}: {
  query: string
  onChange: (query: string) => void
}) {
  const text = useText()
  const input = useRef<HTMLInputElement>(null)
  return (
    <InputGroup>
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput
        ref={input}
        aria-label={text.searchProjects}
        placeholder={text.searchProjects}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onChange("")
        }}
      />
      {query && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label={text.clearSearch}
            title={text.clearSearch}
            onClick={() => {
              onChange("")
              input.current?.focus()
            }}
          >
            <XIcon />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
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
      <Button variant="outline" disabled role="status">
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
      <DropdownMenuTrigger render={<Button variant="outline" />}>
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
