# Design

The app should look like shadcn/ui as it comes, in its inset layout. Take a component as the registry has it. If something seems to need its own classes, look for a variant or another component first. Look at a change in light and dark, at 1366×850 and at 390×844.

- **Type:** Geist for the interface, Geist Mono for the text that people edit and for what compilers say, both at the editor's 13 px.
- **Surfaces:** the window has `--sidebar`. The top bar and the file list lie on it without lines, and their controls get `on-window`, because `--muted` can hardly be seen there. What people work on is one panel on it, `rounded-xl panel-edge` with 8 px around it: the projects page, or the editor, the problems and the preview with lines between them. The line, or the gap beside the files, is also the handle that resizes them. On phones, the panel has no margin, radius or shadow.
- **Radii:** 14 px for panels and notices, 10 px for rows in lists, round for buttons and fields. Menus, popovers and dialogs keep their own.
- **Heights:** 44 px for the top bar, 28 px for the controls in it, 36 px for the header of a panel, 32 px for a row in the file tree and 40 px on touch screens, 56 px for a project.
- **Text:** 14 px, medium for titles and what is selected, `text-muted-foreground` for the rest. 12 px for group labels, badges and second lines. 24 px semibold only for the title of a page.
- **Colour** means something: an error, a warning, an exact or approximate build, a person, or the kind of a file (`--kind-*`, for icons only). `contrast.test.ts` checks every pair, also on tints. Add new ones there.
- **Components:** `Menubar` for commands, `Badge` for a status, `Segmented` to choose between a few things in view, `Message` for what happened (`fill` is an `Empty` in place of content, `bar` is an `Alert` above it), `IconButton` for every button without text, `Item` for rows of a page, `InputGroup` for search.
- **Forms** that fill a page have one column of 384 px with the title at its start, one button as wide as the column, and errors at the field they are about. That field gets the focus. `FormPage` and `ServerForm` do this.
- **Lists of people and projects:** the name, and a second line of 12 px for the rest, such as "On the server · Editor". On phones, controls go below the name rather than cut it.
- **Names of files** are typed in the tree, in the row that has or gets the name. What is wrong with one is below the input and over the other rows, which don't move.
- **Preview:** the pages lie on the colour of the panel, with a thin line around each. Page, zoom and the download of the PDF are in a bar above them, as high as the file tabs, so that both have one line below. While there are no pages, the bar stays and what needs them is disabled. Notices are between the bar and the pages, and never cover them. The download is the only command for the whole project here, and is the same as in the File menu.
- **Top bar:** what people look at or press all the time is in view: the build button, the engine, the people, Share and the account. Every other command is in the menus, by what it is about: the project, the window or the app. `useMenus` has them in one list, for the menu bar and for the one menu behind three dots that phones have instead. The project's name is in the middle of the window, or as near as the two sides allow. What comes and goes, such as "Offline", is after the menus, where it moves nothing, and beside the build button on phones.
- **Menus:** names as on the buttons that do the same, no icons, and only what this person can do here. A command that cannot be used right now is disabled.
- **Results of a build** are in one place. The header of the problems counts errors and warnings, and is in view in every layout. The preview says why there is nothing new to see. While the preview is hidden, that header says that a build failed, and leads there.
- **Monaco** has the colours of the panel and the popovers. `themes.ts` has the colours, and `editor.css` the radii and shadows.
- **Calm:** no gradients, no animation when something appears by itself, and nothing that moves other things while it loads. Keep its place, disabled or empty.

We don't use shadcn's `Sidebar`. It brings its own state, cookie and shortcut, while our files are a tree in a panel that can be resized. The file list only follows its look.
