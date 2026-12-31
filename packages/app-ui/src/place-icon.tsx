import { CloudIcon, HardDriveIcon } from "lucide-react"

/** Where a project is stored: locally on this device, or in the cloud. */
export type PlaceKind = "local" | "cloud"

/** The icon of a place. Nothing, where the place has no kind. */
export function PlaceIcon({
  kind,
  className,
}: {
  kind?: PlaceKind
  className?: string
}) {
  return kind === "cloud" ? (
    <CloudIcon className={className} />
  ) : kind === "local" ? (
    <HardDriveIcon className={className} />
  ) : null
}
