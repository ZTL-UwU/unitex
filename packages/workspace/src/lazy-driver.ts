import type { CompilerDriver } from "@unitex/compiler-api"

/**
 * A driver whose code loads when it is first asked something. Its ID and
 * language are known before, so an engine for another language never loads.
 */
export function lazyDriver(
  { id, language }: Pick<CompilerDriver, "id" | "language">,
  load: () => Promise<CompilerDriver>
): CompilerDriver {
  let loading: Promise<CompilerDriver> | null = null
  const driver = () => {
    loading ??= load().catch((error: unknown) => {
      // The next attempt can have a connection.
      loading = null
      throw error
    })
    return loading
  }
  return {
    id,
    language,
    probe: async () => (await driver()).probe(),
    open: async (project, options) => (await driver()).open(project, options),
  }
}
