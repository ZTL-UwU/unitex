/**
 * Vitest's `expect`, which the contract tests use, reads the name of the test
 * file from here. Import this first.
 */
Object.assign(globalThis, { __vitest_worker__: { filepath: "", config: {} } })
