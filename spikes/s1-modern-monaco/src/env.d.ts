/// <reference types="vite/client" />
declare module "virtual:grammars" {
  export const grammarSets: Record<string, string[]>
  export function loadGrammar(name: string): Promise<any>
}
declare module "#setup" {
  export function setup(): Promise<typeof import("modern-monaco/editor-core")>
}
