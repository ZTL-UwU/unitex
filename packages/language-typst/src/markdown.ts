import type { Documentation } from "./lsp.ts"

/**
 * Tinymist passes on what packages and other people's files say, as Markdown.
 * This leaves no HTML and no pictures in it, and only links to websites. The
 * editor does not trust it either, and the page's policy loads nothing from
 * elsewhere.
 */
export function safeMarkdown(documentation: Documentation): string {
  const { kind, value } =
    typeof documentation === "string"
      ? { kind: "markdown", value: documentation }
      : documentation
  if (kind === "plaintext")
    return value.replace(/[\\`*_{}[\]()#+\-.!<>|~&]/g, "\\$&")
  // Everywhere, as nobody else has to agree on what is code. A picture turns
  // into a link that people can follow.
  const text = value.replace(/!(?=\[)/g, "")
  return text
    .split(/(^ {0,3}```[^]*?^ {0,3}```[^\n]*$|(?<!`)`[^`\n]+`(?!`))/m)
    .map((part, index) => (index % 2 === 0 ? prose(part) : code(part)))
    .join("")
    .trim()
}

function prose(text: string): string {
  return (
    text
      .replace(/<!--[^]*?(?:-->|$)/g, "")
      .replace(/<(https?:\/\/[^\s<>]+)>/g, "$1")
      .replace(/<\/?[a-z][^<>]*>/gi, "")
      .replace(/</g, "&lt;")
      .replace(/\[((?:[^[\]]|\[[^[\]]*\])*)\]\((?!https?:\/\/)[^)]*\)/g, "$1")
      // Where a link's address is given elsewhere.
      .replace(/^ {0,3}\[[^\]]+\]:(?!\s*<?https?:\/\/).*$/gm, "")
      // Headings would be larger than the text that people are writing.
      .replace(/^ {0,3}#{1,6} +(.+?) *#*$/gm, "**$1**")
  )
}

const code = (text: string): string =>
  text.trimStart().startsWith("```")
    ? // Highlighted with the colours of the editor.
      text.replace(/^( {0,3}```)typ[cm]?\b/, "$1typst")
    : // Typst's documentation marks values with braces.
      text.replace(/^`\{(.+)\}`$/, "`$1`")
