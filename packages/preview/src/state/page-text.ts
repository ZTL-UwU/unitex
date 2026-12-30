import type { PageBox } from "@unitex/compiler-api"

/** A piece of text on one line of a page, in the order of the document. */
export interface PageText extends PageBox {
  text: string
}
