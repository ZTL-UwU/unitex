/**
 * The text this package adds to Monaco's own, in one object, as in
 * `packages/app-ui/src/text.ts`. Pass another one to `createEditor` and
 * `createDiffView` to translate it.
 */
export const english = {
  showInPreview: "Show in preview",
  /** What people read when they try to type. */
  readOnly: {
    viewer: "You can only view this project",
    binary: "This file is not text",
    missing: "This file was deleted",
  },
  /** What screen readers call the two sides of the diff view. */
  before: "Before",
  after: "After",
}
export type EditorText = typeof english
