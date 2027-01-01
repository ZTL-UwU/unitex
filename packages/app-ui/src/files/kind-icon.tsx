import { cn } from "@unitex/ui/lib/utils"
import {
  BookMarkedIcon,
  createLucideIcon,
  FileArchiveIcon,
  FileBracesIcon,
  FileCodeIcon,
  FileCogIcon,
  FileIcon,
  FileMusicIcon,
  FilePlayIcon,
  FileTextIcon,
  ImageIcon,
  SheetIcon,
  ShapesIcon,
  TypeIcon,
} from "lucide-react"

/** A page with a "P", because Lucide has no icon for a PDF. */
const FilePdfIcon = createLucideIcon("file-pdf", [
  [
    "path",
    {
      d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z",
      key: "page",
    },
  ],
  ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5", key: "corner" }],
  ["path", { d: "M9.5 18v-6.5h2.75a2.1 2.1 0 0 1 0 4.2H9.5", key: "letter" }],
])

/** Each kind has its own shape, and a quiet tint that finds it faster. */
const kinds = [
  [/\.(tex|ltx|typ)$/i, FileTextIcon, "text-kind-document"],
  [/\.pdf$/i, FilePdfIcon, "text-kind-pdf"],
  [
    /\.(png|jpe?g|jfif|gif|svgz?|webp|avif|heic|bmp|ico|tiff?|eps|ps)$/i,
    ImageIcon,
    "text-kind-image",
  ],
  // Pictures that are written as code.
  [/\.(tikz|pgf|asy|mp|dot|drawio)$/i, ShapesIcon, "text-kind-image"],
  [/\.(mp4|m4v|mov|webm|mkv|avi)$/i, FilePlayIcon, "text-kind-image"],
  [/\.(mp3|wav|ogg|flac|m4a)$/i, FileMusicIcon, "text-kind-image"],
  [/\.(bib|bbl|ris)$/i, BookMarkedIcon, "text-kind-data"],
  [/\.(csv|tsv|dat|xlsx?|ods)$/i, SheetIcon, "text-kind-data"],
  [/\.(jsonc?|ya?ml|toml|xml|csl)$/i, FileBracesIcon, "text-kind-data"],
  [
    /\.(lua|py|ipynb|r|jl|m|js|mjs|ts|sh|c|h|cc|cpp|hpp|cs|java|go|rs|rb|hs|sql|html?|css)$/i,
    FileCodeIcon,
    "text-kind-data",
  ],
  // What sets up LaTeX, and is rarely opened.
  [
    /(\.(sty|cls|clo|def|cfg|ldf|fd|dtx|ins|bst|bbx|cbx|lbx|dbx|ist)|^\.?latexmkrc)$/i,
    FileCogIcon,
    "text-muted-foreground",
  ],
  [/\.(otf|ttf|ttc|woff2?|pfb|afm|tfm)$/i, TypeIcon, "text-muted-foreground"],
  [
    /\.(zip|tar|t?gz|t?bz2|t?xz|zst|7z|rar)$/i,
    FileArchiveIcon,
    "text-muted-foreground",
  ],
  [
    /\.(txt|md|markdown|rst|log|rtf|docx?|odt)$/i,
    FileTextIcon,
    "text-muted-foreground",
  ],
] as const

/** For a file with this name, without its folders. */
export function KindIcon({ name }: { name: string }) {
  const [, Icon, color] = kinds.find(([pattern]) => pattern.test(name)) ?? [
    null,
    FileIcon,
    "text-muted-foreground",
  ]
  return <Icon className={cn("size-4 shrink-0", color)} />
}
