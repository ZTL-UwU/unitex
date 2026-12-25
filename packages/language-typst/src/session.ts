import type { LanguageServer } from "./lsp.ts"
import { rootUri } from "./uris.ts"

/** Says what we understand, before anything else. */
export async function initialize(server: LanguageServer): Promise<void> {
  await server.request("initialize", {
    processId: null,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: "project" }],
    capabilities: {
      general: { positionEncodings: ["utf-16"] },
      textDocument: {
        completion: {
          completionItem: {
            snippetSupport: true,
            labelDetailsSupport: true,
            documentationFormat: ["markdown"],
          },
        },
        hover: { contentFormat: ["markdown"] },
        signatureHelp: {
          signatureInformation: {
            documentationFormat: ["markdown"],
            parameterInformation: { labelOffsetSupport: true },
          },
        },
      },
    },
    initializationOptions: {
      // It asks us for the files that are not open.
      delegateFsRequests: true,
      // Without this, `(` and `,` answer nothing.
      completion: { triggerOnSnippetPlaceholders: true },
      // Items say what to ask next. Otherwise they do so for VS Code only.
      triggerSuggest: true,
      triggerParameterHints: true,
      triggerSuggestAndParameterHints: true,
    },
  })
  server.notify("initialized", {})
}
