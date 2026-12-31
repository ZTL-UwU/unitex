import { can, type Role } from "@unitex/server-api"
import { Alert, AlertDescription } from "@unitex/ui/components/alert"
import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import {
  Empty,
  EmptyContent,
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
import { cn } from "@unitex/ui/lib/utils"
import {
  ChevronDownIcon,
  CloudUploadIcon,
  DownloadIcon,
  FileArchiveIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  InfoIcon,
  LogOutIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SearchXIcon,
  Trash2Icon,
  UserPlusIcon,
  UsersIcon,
  XIcon,
} from "lucide-react"
import { type ReactNode, useRef, useState } from "react"

import { Page, PageTitle } from "../frame/page.tsx"
import { MoreMenu, type MenuItem } from "../menu.tsx"
import { PlaceIcon } from "../place-icon.tsx"
import { useText } from "../text.ts"
import { useNow } from "../use-now.ts"
import type { ProjectPlace } from "./project-dialogs.tsx"

export interface ListedProject {
  id: string
  name: string
  changedAt: Date
  /** The ID of the `ProjectPlace` where it is. Another can have the same ID. */
  place: string
  /** What the person is in a project on the server. Others are only here. */
  role?: Role
  /**
   * What to know of a project on the server:
   * - `not-here`: there is no connection, and this device has no copy.
   * - `unsent`: the server does not have all changes from this device.
   * - `only-here`: the same, and they may not edit it any more.
   * - `lost`: they have no access any more, and some changes were never sent.
   */
  note?: "not-here" | "unsent" | "only-here" | "lost"
}

/** Where to put a project that is imported. */
export type ImportFrom = "folder" | "zip"

/**
 * - `none`: the app has no server, or cannot use it now.
 * - `first`: there is one, and nobody has an account yet.
 */
export type ServerAccount = "none" | "first" | "signed-out" | "signed-in"

/** Fewer than this can be seen at a glance. */
const SEARCH_FROM = 6

/** Whether every word of the search is somewhere in the name. */
const matches = (name: string, query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => name.toLowerCase().includes(word))

/** The projects here and on servers. Fills the window below a `TopBar`. */
export function ProjectsScreen({
  projects,
  isAsking = false,
  places,
  account = "none",
  busy = null,
  notice,
  link,
  onSignIn,
  onNew,
  onImport,
  onShare,
  onRename,
  onDownload,
  onLeave,
  onDelete,
  onCopyToServer,
  children,
}: {
  /** Null while they load. */
  projects: readonly ListedProject[] | null
  /** They still load, because a server takes long to answer. */
  isAsking?: boolean
  /** Where projects can be. If it is only one, nothing says which. */
  places: readonly ProjectPlace[]
  account?: ServerAccount
  /** Such as "Importing", while that goes on. */
  busy?: string | null
  /** A `Message` as a bar. */
  notice?: ReactNode
  /** The name of a project, as a link that opens it. */
  link: (project: ListedProject, className: string) => ReactNode
  /** Or to create the first account. */
  onSignIn?: () => void
  onNew: () => void
  onImport: (from: ImportFrom, place: string) => void
  /** Only for local projects. Without it, there is no server. */
  onCopyToServer?: (project: ListedProject) => void
  onRename: (project: ListedProject) => void
  onDelete: (project: ListedProject) => void
  /** Only for local projects. */
  onDownload: (project: ListedProject) => void
  /** Only for projects in the cloud. */
  onShare?: (project: ListedProject) => void
  onLeave?: (project: ListedProject) => void
  /** Below the projects. */
  children?: ReactNode
}) {
  const text = useText()
  const now = useNow()
  const [query, setQuery] = useState("")
  const count = projects?.length ?? 0
  const hasPlaces = places.length > 1
  const placeOf = (id: string) => places.find((place) => place.id === id)
  const canSearch = count > 0 && (count >= SEARCH_FROM || query !== "")
  const shown = projects?.filter(({ name }) => matches(name, query.trim()))
  const buttons = (
    <>
      <ImportMenu busy={busy} places={places} onImport={onImport} />
      <Button onClick={onNew}>
        <PlusIcon data-icon="inline-start" />
        {text.newProject}
      </Button>
    </>
  )

  const actionsFor = (project: ListedProject): MenuItem[] => {
    const { role } = project
    const rename = {
      label: text.rename,
      icon: <PencilIcon />,
      onSelect: () => onRename(project),
    }
    const remove = {
      label: text.delete,
      icon: <Trash2Icon />,
      destructive: true,
      onSelect: () => onDelete(project),
    }
    if (!role) {
      return [
        rename,
        ...(onCopyToServer
          ? [
              {
                label: text.copyToCloud,
                icon: <CloudUploadIcon />,
                onSelect: () => onCopyToServer(project),
              },
            ]
          : []),
        {
          label: text.download,
          icon: <DownloadIcon />,
          onSelect: () => onDownload(project),
        },
        remove,
      ]
    }
    const isManager = can(role, "manage")
    return [
      {
        label: isManager ? text.share : text.members,
        icon: isManager ? <UserPlusIcon /> : <UsersIcon />,
        onSelect: () => onShare?.(project),
      },
      ...(can(role, "edit") ? [rename] : []),
      {
        label: text.leave,
        icon: <LogOutIcon />,
        onSelect: () => onLeave?.(project),
      },
      ...(isManager ? [remove] : []),
    ]
  }

  return (
    <Page>
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 sm:px-8 sm:py-12">
        {notice}
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <PageTitle>{text.projects}</PageTitle>
          {(count > 0 || isAsking) && (
            <div className="flex flex-wrap gap-2">{buttons}</div>
          )}
        </div>
        {/* It has to be there before the text, or nobody hears of it. */}
        <p
          role="status"
          className="py-8 text-center text-sm text-muted-foreground empty:hidden"
        >
          {isAsking && text.connecting}
        </p>
        {projects && (
          <StorageNote
            account={account}
            hasLocal={projects.some(({ role }) => !role)}
            onSignIn={onSignIn}
          />
        )}
        {projects && count === 0 && (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FolderOpenIcon />
              </EmptyMedia>
              <EmptyTitle>{text.noProjects}</EmptyTitle>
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
                key={`${project.place} ${project.id}`}
                role="listitem"
                size="xs"
                title={`${project.name}\n${text.changed(project.changedAt)}`}
                className="relative min-h-14 flex-nowrap gap-3 px-3 hover:bg-muted max-sm:px-2"
              >
                <ItemMedia className="size-8 rounded-lg bg-kind-document/10 text-kind-document dark:bg-kind-document/15">
                  <FileTextIcon className="size-4" />
                </ItemMedia>
                <ItemContent className="min-w-0 gap-0 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-col sm:flex-1">
                    {/* The link covers the whole row. */}
                    {link(
                      project,
                      "truncate font-medium outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
                    )}
                    {hasPlaces && (
                      <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                        <PlaceIcon
                          kind={placeOf(project.place)?.kind}
                          className="size-3.5 shrink-0"
                        />
                        <span className="truncate">
                          {project.role
                            ? [
                                placeOf(project.place)?.name ?? project.place,
                                project.note === "lost"
                                  ? text.noAccess
                                  : text.role[project.role],
                                ...(project.note === "unsent"
                                  ? [text.notSent]
                                  : project.note === "only-here"
                                    ? [text.onlyHere]
                                    : project.note === "not-here"
                                      ? [text.notHere]
                                      : []),
                              ].join(" · ")
                            : (placeOf(project.place)?.name ?? project.place)}
                          <span aria-hidden className="sm:hidden">
                            {` · ${text.timeAgo(project.changedAt, now)}`}
                          </span>
                        </span>
                      </span>
                    )}
                  </div>
                  <time
                    dateTime={project.changedAt.toISOString()}
                    className={cn(
                      "shrink-0 text-muted-foreground sm:ml-4",
                      hasPlaces ? "max-sm:sr-only" : "max-sm:text-xs"
                    )}
                  >
                    {text.timeAgo(project.changedAt, now)}
                  </time>
                </ItemContent>
                <ItemActions className="relative z-10">
                  {project.note === "lost" ? (
                    <div className="size-8" />
                  ) : (
                    <MoreMenu
                      label={text.projectActions(project.name)}
                      items={actionsFor(project)}
                    />
                  )}
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
        {children}
      </div>
    </Page>
  )
}

/** Where projects are, and what that means. */
function StorageNote({
  account,
  hasLocal,
  onSignIn,
}: {
  account: ServerAccount
  hasLocal: boolean
  onSignIn?: () => void
}) {
  const text = useText()
  if (account === "signed-in" && !hasLocal) return null
  const detail = {
    none: text.projectsDetail,
    first: text.noAccountYet,
    "signed-out": text.signedOutDetail(hasLocal),
    "signed-in": text.localProjectsDetail,
  }[account]
  const canSignIn = account === "first" || account === "signed-out"
  return (
    <Alert role="note" className="border-transparent bg-muted/60">
      <InfoIcon className="text-muted-foreground!" />
      <div className="flex flex-col items-start gap-3">
        <AlertDescription>{detail}</AlertDescription>
        {canSignIn && (
          <Button size="sm" onClick={onSignIn}>
            {account === "first" ? text.createFirstAccount : text.signIn}
          </Button>
        )}
      </div>
    </Alert>
  )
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
  busy,
  places,
  onImport,
}: {
  busy: string | null
  places: readonly ProjectPlace[]
  onImport: (from: ImportFrom, place: string) => void
}) {
  const text = useText()
  if (busy) {
    return (
      <Button variant="outline" disabled role="status">
        <Spinner
          data-icon="inline-start"
          role="presentation"
          aria-label={undefined}
          aria-hidden
        />
        {busy}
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
      <DropdownMenuContent align="end" className="w-auto max-w-72 min-w-44">
        {places.map(({ id, name, kind }) => (
          <DropdownMenuGroup key={id}>
            {places.length > 1 && (
              <DropdownMenuLabel className="flex items-center gap-2">
                <PlaceIcon
                  kind={kind}
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="truncate">{name}</span>
              </DropdownMenuLabel>
            )}
            <DropdownMenuItem onClick={() => onImport("folder", id)}>
              <FolderIcon />
              {text.importFolder}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onImport("zip", id)}>
              <FileArchiveIcon />
              {text.importZip}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
