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
import { DownloadIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react"
import { useState } from "react"

import { type Zoom, zoomSteps } from "./state/zoom.ts"
import { usePreviewText } from "./text.ts"
import type { PreviewController } from "./view/viewer.ts"
import { usePreviewState } from "./viewer.tsx"

const percent = (factor: number) => `${Math.round(factor * 100)}%`

/** For the `toolbar` slot of `PreviewPanel`. */
export function PreviewToolbar({
  preview,
  onDownload,
  isMakingPdf = false,
}: {
  preview: PreviewController
  /** Without it there is no download button. */
  onDownload?: () => void
  isMakingPdf?: boolean
}) {
  const text = usePreviewText()
  const { page, pageCount, zoom, zoomFactor } = usePreviewState(preview)
  if (pageCount === 0) return null
  return (
    <div className="@container flex min-w-0 flex-1 items-center justify-end">
      <PageNumber
        page={page}
        count={pageCount}
        onChange={(page) => preview.goToPage(page)}
      />
      {/* In a narrow panel, the menu has to do. */}
      <span className="hidden @3xs:contents">
        <IconButton label={text.zoomOut} onClick={() => preview.zoomOut()}>
          <ZoomOutIcon />
        </IconButton>
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              aria-label={`${text.zoom}: ${percent(zoomFactor)}`}
              className="w-12 px-0 font-normal text-muted-foreground tabular-nums"
            />
          }
        >
          {percent(zoomFactor)}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-36">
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
      <span className="hidden @3xs:contents">
        <IconButton label={text.zoomIn} onClick={() => preview.zoomIn()}>
          <ZoomInIcon />
        </IconButton>
      </span>
      {onDownload && (
        <IconButton
          label={isMakingPdf ? text.makingPdf : text.downloadPdf}
          disabled={isMakingPdf}
          // Keeps the focus and the tooltip while it cannot be pressed.
          focusableWhenDisabled
          onClick={onDownload}
        >
          {isMakingPdf ? (
            <Spinner role="presentation" aria-label={undefined} aria-hidden />
          ) : (
            <DownloadIcon />
          )}
        </IconButton>
      )}
    </div>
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
    <span className="mr-1.5 flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground tabular-nums">
      <Input
        aria-label={text.pageNumber}
        inputMode="numeric"
        autoComplete="off"
        value={draft ?? String(page + 1)}
        // Wide enough for the highest number.
        style={{ width: `${String(count).length}ch` }}
        className="box-content h-6 rounded-lg px-2 py-0 text-center text-foreground"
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
