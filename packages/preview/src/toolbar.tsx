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
import { Separator } from "@unitex/ui/components/separator"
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
import { useState } from "react"

import { type Zoom, zoomSteps } from "./state/zoom.ts"
import { usePreviewText } from "./text.ts"
import type { PreviewController } from "./view/viewer.ts"
import { usePreviewState, usePreviewValue } from "./viewer.tsx"

const percent = (factor: number) => `${Math.round(factor * 100)}%`

const round = "rounded-full pointer-coarse:size-9"

/**
 * For the `controls` slot of `PreviewPanel`: page and zoom in a pill that floats
 * over the pages. The space it needs under the last page is `below` in
 * `state/layout.ts`.
 */
export function PreviewControls({ preview }: { preview: PreviewController }) {
  const text = usePreviewText()
  const { page, pageCount, zoom, zoomFactor } = usePreviewState(preview)
  if (pageCount === 0) return null
  return (
    // It leaves the same space for a scroll bar as the pages, to be in their
    // middle. See viewer.css.
    <div className="preview-controls pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center overflow-hidden pt-6 pb-3">
      <div
        role="group"
        aria-label={text.controls}
        className="pointer-events-auto flex h-10 items-center gap-0.5 rounded-full bg-popover px-1.5 text-popover-foreground shadow-lg ring-1 ring-foreground/10 pointer-coarse:h-12"
      >
        <PageNumber
          page={page}
          count={pageCount}
          onChange={(page) => preview.goToPage(page)}
        />
        <Separator orientation="vertical" className="mx-1 my-auto h-4!" />
        <IconButton
          label={text.zoomOut}
          side="top"
          className={round}
          onClick={() => preview.zoomOut()}
        >
          <MinusIcon />
        </IconButton>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                aria-label={`${text.zoom}: ${percent(zoomFactor)}`}
                className="w-12 rounded-full px-0 font-normal text-muted-foreground tabular-nums pointer-coarse:h-9"
              />
            }
          >
            {percent(zoomFactor)}
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="center"
            sideOffset={10}
            className="w-36"
          >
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
          side="top"
          className={round}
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
                className={`w-7 px-0 ${round}`}
                pressed={zoom === "width"}
                // Pressing it again changes nothing: there is no other zoom to
                // go back to.
                onPressedChange={() => preview.setZoom("width")}
              />
            }
          >
            <MoveHorizontalIcon />
          </TooltipTrigger>
          <TooltipContent side="top">{text.fitWidth}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}

/** For the `download` slot of `TopBar`. */
export function DownloadButton({
  preview,
  onDownload,
  isMakingPdf = false,
  disabled = false,
}: {
  preview: PreviewController
  onDownload: () => void
  isMakingPdf?: boolean
  /** It is also disabled while there are no pages. */
  disabled?: boolean
}) {
  const text = usePreviewText()
  const hasPages = usePreviewValue(preview, ({ pageCount }) => pageCount > 0)
  return (
    <Button
      size="sm"
      variant="outline"
      aria-label={isMakingPdf ? text.makingPdf : text.downloadPdf}
      title={isMakingPdf ? text.makingPdf : text.downloadPdf}
      disabled={disabled || isMakingPdf || !hasPages}
      // Keeps the focus while it cannot be pressed.
      focusableWhenDisabled
      onClick={onDownload}
    >
      {isMakingPdf ? (
        <Spinner role="presentation" aria-label={undefined} aria-hidden />
      ) : (
        <DownloadIcon />
      )}
      {/* It stays the same while the PDF is made, or the bar would move. */}
      <span className="max-lg:hidden">{text.downloadPdf}</span>
    </Button>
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
        className="box-content h-7 rounded-full border-0 bg-transparent px-2 py-0 text-center text-foreground hover:bg-muted focus:bg-muted dark:bg-transparent pointer-coarse:h-9"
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
