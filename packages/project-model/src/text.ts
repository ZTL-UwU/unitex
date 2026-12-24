/**
 * Turns CRLF and CR into LF, the only line ending in a document. Everything
 * that brings text in from outside goes through this.
 */
export function toLineFeeds(text: string): string {
  return text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text
}

/**
 * Yjs sends half of a surrogate pair as U+FFFD, so the sender has to store the
 * same, or the two would differ.
 */
export function toDocumentText(text: string): string {
  return toLineFeeds(text).replace(/\p{Cs}/gu, "\ufffd")
}
