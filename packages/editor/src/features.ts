/**
 * The parts of Monaco we use. Its command palette and menus list what is
 * loaded, so a feature that has nothing to do here, such as "Go to Definition"
 * without a language server, is also not offered. Language features add their
 * parts, such as `rename`, when they arrive.
 */
import "monaco-editor/features/bracketMatching/register.js"
import "monaco-editor/features/clipboard/register.js"
import "monaco-editor/features/codicon/register.js"
import "monaco-editor/features/comment/register.js"
import "monaco-editor/features/contextmenu/register.js"
import "monaco-editor/features/cursorUndo/register.js"
import "monaco-editor/features/diffEditor/register.js"
import "monaco-editor/features/dnd/register.js"
import "monaco-editor/features/find/register.js"
import "monaco-editor/features/folding/register.js"
import "monaco-editor/features/gotoError/register.js"
import "monaco-editor/features/gotoLine/register.js"
import "monaco-editor/features/hover/register.js"
import "monaco-editor/features/iPadShowKeyboard/register.js"
import "monaco-editor/features/lineSelection/register.js"
import "monaco-editor/features/linesOperations/register.js"
import "monaco-editor/features/links/register.js"
import "monaco-editor/features/longLinesHelper/register.js"
import "monaco-editor/features/multicursor/register.js"
import "monaco-editor/features/parameterHints/register.js"
import "monaco-editor/features/placeholderText/register.js"
import "monaco-editor/features/quickCommand/register.js"
import "monaco-editor/features/readOnlyMessage/register.js"
import "monaco-editor/features/smartSelect/register.js"
import "monaco-editor/features/snippet/register.js"
// `features/suggest` lacks the list of suggestions, and has only its variant as
// grey text behind the caret.
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js"
import "monaco-editor/features/toggleTabFocusMode/register.js"
import "monaco-editor/features/wordHighlighter/register.js"
import "monaco-editor/features/wordOperations/register.js"
