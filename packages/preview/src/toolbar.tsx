import { IconButton } from "@unitex/app-ui"
import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import { Input } from "@unitex/ui/components/input"
import { Spinner } from "@unitex/ui/components/spinner"
import { Toggle } from "@unitex/ui/components/toggle"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@unitex/ui/components/tooltip"
import {
  DownloadIcon,
  MinusIcon,
  MoveHorizontalIcon,
  PlusIcon,
} from "lucide-react"
import { type ReactNode, useState } from "react"

import { type Zoom, zoomSteps } from "./state/zoom.ts"
import { usePreviewText } from "./text.ts"
import type { PreviewController } from "./view/viewer.ts"
import { usePreviewState } from "./viewer.tsx"

const percent = (factor: number) => `${Math.round(factor * 100)}%`

/**
 * On touch screens, a finger can press the whole height of the bar. Without the
 * usual transition of the opacity, nothing fades in when the pages come.
 */
const control =
  "relative transition-colors pointer-coarse:w-9 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1"

/**
 * The bar over the pages: page, zoom and the PDF. For the `controls` slot of
 * `PreviewPanel`. It is always there, so that nothing moves when pages come.
 */
export function PreviewControls({
  preview,
  hidden = false,
  onDownload,
}: {
  preview: PreviewController
  /** Something else is in the place of the pages. */
  hidden?: boolean
  /** Null while there is nothing to download. Without it, there is no button. */
  onDownload?: (() => void) | null
}) {
  const text = usePreviewText()
  const { page, pageCount, zoom, zoomFactor } = usePreviewState(preview)
  const hasPages = pageCount > 0 && !hidden
  return (
    <div className="@container shrink-0">
      <div
        role="group"
        aria-label={text.controls}
        // As high as the file tabs, with the same line.
        className="flex h-[calc(2.25rem+1px)] items-center gap-0.5 border-b px-1"
      >
        {/* The two sides share the rest, so that the zoom is in the middle. */}
        <div className="flex flex-1">
          {hasPages && (
            <PageNumber
              page={page}
              count={pageCount}
              onChange={(page) => preview.goToPage(page)}
            />
          )}
        </div>
        <IconButton
          label={text.zoomOut}
          className={control}
          disabled={!hasPages}
          onClick={() => preview.zoomOut()}
        >
          <MinusIcon />
        </IconButton>
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={!hasPages}
            render={
              <Button
                variant="ghost"
                size="sm"
                aria-label={
                  hasPages ? `${text.zoom}: ${percent(zoomFactor)}` : text.zoom
                }
                className={`w-12 px-0 font-normal text-muted-foreground tabular-nums ${control} pointer-coarse:w-12`}
              />
            }
          >
            {/* The zoom that fits is not known before the pages. */}
            {hasPages ? percent(zoomFactor) : "–"}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" className="w-36">
            <DropdownMenuRadioGroup
              value={String(zoom)}
              onValueChange={(value: string) =>
                preview.setZoom(Number(value) || (value as Zoom))
              }
            >
              <DropdownMenuRadioItem value="width" closeOnClick>
                {text.fitWidth}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="page" closeOnClick>
                {text.fitPage}
              </DropdownMenuRadioItem>
              <DropdownMenuSeparator />
              {zoomSteps.map((step) => (
                <DropdownMenuRadioItem
                  key={step}
                  value={String(step)}
                  closeOnClick
                >
                  {percent(step)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <IconButton
          label={text.zoomIn}
          className={control}
          disabled={!hasPages}
          onClick={() => preview.zoomIn()}
        >
          <PlusIcon />
        </IconButton>
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                size="sm"
                aria-label={text.fitWidth}
                // The menu has it too, for when there is no space.
                className={`w-7 px-0 @max-[22rem]:hidden ${control}`}
                disabled={!hasPages}
                pressed={zoom === "width"}
                // Pressing it again changes nothing: there is no other zoom to
                // go back to.
                onPressedChange={() => preview.setZoom("width")}
              />
            }
          >
            <MoveHorizontalIcon />
          </TooltipTrigger>
          <TooltipContent side="bottom">{text.fitWidth}</TooltipContent>
        </Tooltip>
        <div className="flex flex-1 justify-end">
          {onDownload !== undefined && (
            <IconButton
              label={text.downloadPdf}
              className={`aria-disabled:pointer-events-none aria-disabled:opacity-50 ${control}`}
              disabled={!onDownload}
              // It is disabled while it works, and would lose the focus.
              focusableWhenDisabled
              onClick={() => onDownload?.()}
            >
              <DownloadIcon />
            </IconButton>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * A shorter bar, for pages beside others. `children` go in the middle.
 */
export function PagesBar({
  preview,
  hidden = false,
  busy = null,
  onZoom,
  children,
}: {
  preview: PreviewController | null
  /** Something else is in the place of the pages. */
  hidden?: boolean
  /** What is on its way, while the last pages are still in view. */
  busy?: string | null
  onZoom: (by: 1 | -1) => void
  children?: ReactNode
}) {
  const text = usePreviewText()
  const isEmpty = hidden || !preview
  return (
    <div
      role="group"
      aria-label={text.controls}
      className="flex h-[calc(2.25rem+1px)] shrink-0 items-center gap-0.5 border-b px-1"
    >
      <div className="flex min-w-0 flex-1 items-center">
        <span role="status" className="sr-only">
          {busy}
        </span>
        {busy ? (
          // Mostly this is quick, and what flashes would be in the way.
          <span className="mx-2 animate-in text-muted-foreground delay-300 duration-75 fade-in-0 fill-mode-backwards motion-reduce:duration-0">
            <Spinner role="presentation" aria-label={undefined} aria-hidden />
          </span>
        ) : (
          !isEmpty && <PageInView preview={preview} />
        )}
      </div>
      {children}
      <div className="flex flex-1 justify-end">
        <IconButton
          label={text.zoomOut}
          className={control}
          disabled={isEmpty}
          onClick={() => onZoom(-1)}
        >
          <MinusIcon />
        </IconButton>
        <IconButton
          label={text.zoomIn}
          className={control}
          disabled={isEmpty}
          onClick={() => onZoom(1)}
        >
          <PlusIcon />
        </IconButton>
      </div>
    </div>
  )
}

function PageInView({ preview }: { preview: PreviewController }) {
  const { page, pageCount } = usePreviewState(preview)
  if (pageCount === 0) return null
  return (
    <PageNumber
      page={page}
      count={pageCount}
      onChange={(page) => preview.goToPage(page)}
    />
  )
}

/** The page in view. Typing another number goes there. */
function PageNumber({
  page,
  count,
  onChange,
}: {
  page: number
  count: number
  onChange: (page: number) => void
}) {
  const text = usePreviewText()
  /** What is being typed, or null. */
  const [draft, setDraft] = useState<string | null>(null)
  const finish = () => {
    const number = Number.parseInt(draft ?? "", 10)
    setDraft(null)
    if (number > 0 && number !== page + 1) onChange(number - 1)
  }
  return (
    <span className="flex shrink-0 items-center gap-0.5 pr-1.5 text-sm text-muted-foreground tabular-nums">
      <Input
        aria-label={text.pageNumber}
        inputMode="numeric"
        autoComplete="off"
        value={draft ?? String(page + 1)}
        // Wide enough for the highest number.
        style={{ width: `${String(count).length}ch` }}
        className="box-content h-7 border-0 bg-transparent px-2 py-0 text-center text-foreground hover:bg-muted focus:bg-muted dark:bg-transparent pointer-coarse:h-9"
        onFocus={(event) => event.target.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={finish}
        onKeyDown={(event) => {
          if (event.key === "Enter") finish()
          else if (event.key === "Escape") setDraft(null)
        }}
      />
      <span aria-hidden>/ {count}</span>
      <span className="sr-only">{text.ofPages(count)}</span>
    </span>
  )
}
