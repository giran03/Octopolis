# Changelog

## [0.1.9] - Unreleased

## [0.1.8] - 2026-12-26

### Added

- **Full HTML webpage preview**: HTML files now open as rendered webpages alongside a **Code** toggle, served safely in an isolated sandbox with local stylesheets, images, fonts, and scripts (plus a **JS** toggle to turn scripts on or off).
- **Richer Markdown and document previews**: Markdown previews add a **Preview / Source** switch, a collapsible heading **Outline**, word count, GitHub-style README layout tags (centered blocks, dark/light pictures, details/summary, key caps) with local relative images, and improved table styling. Code, text, HTML code, and Markdown previews also include **Ctrl+F** live find (with match count, case sensitivity, and next/previous navigation) and a remembered **Wrap** toggle.
- **Table row filtering**: CSV, TSV, and JSON Lines previews include a quick filter bar to narrow rows as you type.
- **Portable device detection**: Plugged-in smartphones, tablets, and cameras (MTP/PTP devices without a drive letter) now appear under **This PC → Portable devices** and open directly in File Explorer.
- **Project build artifact cleanup**: **Free up space** now detects rebuildable project folders across your home folder and fixed drives (Rust, Node, Next.js, Nuxt, SvelteKit, Turbo, .NET, Gradle, CMake, and Python), grouped by root project folder with separate checkboxes, an amber partial-selection indicator, search filtering, and live scanning progress.
- **Update status pill in the title bar**: Active update states (**Checking**, **Update available**, **Downloading**, **Update ready**, **Installing**, **Update failed**) now show a colored pill beside the window controls that opens **Settings → Updates**.
- **Disable RTSS overlay setting**: Added a **Disable RTSS overlay** toggle in **Settings → Appearance** (on by default) to ask RivaTuner Statistics Server not to hook or warn over Octopolis.
- **Hide/show Git diff in previews**: Added a remembered **Hide / Show** toggle for **Changes since the last commit** in the Inspector.
- **Double-click divider to center**: Double-clicking any split-pane divider now evenly centers its neighboring panes.

### Changed

- **Start folder defaults to Where I left off**: Opening Octopolis now restores your last open panes and tabs by default, falling back to your user folder only when no saved session exists.
- **Go to folder shortcut**: Changed the default shortcut for **Go to folder…** from `Ctrl+P` to `Ctrl+K`, and moved **Keyboard shortcuts** to `Ctrl+/`.
- **Win+E keeps your open tabs**: Pressing `Win+E` while Octopolis already has tabs open brings the active window to the front instead of creating a new tab.
- **Faster Free up space scanning**: Scans now run with a bounded worker pool, faster folder enumeration, live per-category streaming, row spinners, and a determinate progress bar. The primary button displays **Scanning…** while measuring.

### Fixed

- **Free up space crash on deep folders**: Prevented silent crashes when scanning deeply nested cache trees.
- **Project artifact checkboxes**: Fixed child checkboxes inside **Free up space → Project build artifacts** so individual projects can be checked and unchecked reliably.
- **Custom folder icon scaling**: Scaled and vertically centered custom emoji folder icons to match shell folder icons in Tiles and Grid views.
- **Tab strip scrollbar clipping**: Stopped the horizontal scrollbar from squeezing tabs vertically when tabs overflow; vertical wheel scrolling now scrolls through overflowing tabs.
- **Drag-hover overlap and flicker**: Fixed the `"Move here"` / `"Copy here"` preview row bleeding over rows behind it and flickering during drag hover.
- **Folder listing DataView error**: Handled alternate binary payload shapes when opening folders so `"First argument to DataView constructor must be an ArrayBuffer"` no longer blocks opening folders like Pictures.
- **Session restore reliability**: Ensured tab switches, folder navigations, opens/closes, and pin/color changes are saved for **Where I left off**.
- **RTSS warning suppression**: Suppressed the startup RTSS hook warning when **Disable RTSS overlay** is enabled.

## [0.1.7] - 2026-12-08

### Added

- **Find files from the search bar**: The search bar at the top right now opens a finder as you type, like the command palette but for files and folders. It suggests matches in this folder and in every subfolder (a few milliseconds once the folder is indexed; subfolders of an indexed folder need no indexing of their own), shows the rest of the likeliest name faintly so Tab completes it, completes filters such as `ext:`, `type:`, `dm:`, `size:` and `tag:`, and ranks what you opened before higher. Enter opens, Ctrl+Enter shows the item in its folder, Alt+Enter opens Properties, and Shift+Enter shows every result in the list. With an empty box it offers your recent searches and what you recently opened here. On the All Drives page the finder searches every fixed and removable drive at once: each drive is indexed in the background the first time, its results join as it becomes ready, and later searches use the indexes kept in memory.

- **Details page in Properties**: Properties has a General / Details switch. Details lists what Windows knows about the item, grouped as in Explorer and only what that file has: dimensions and resolution for pictures, length and bit rate for music and video, authors for documents, plus owner and computer. "Copy all details" copies the list. The General page is regrouped into cards, with a copy button for the path and a bar showing how full the drive is.

- **Animated drag preview**: Dragged files follow the pointer as springy thumbnails that trail, tilt with the motion and settle, with a count badge when there are several. At most three thumbnails are shown however many files you drag. The animation only runs while the cards move. It follows the Animations setting (Reduced keeps the cards still), and Settings > Appearance > Animated drag preview turns it off to bring back Windows' own drag picture.

- **Files fly to where they go**: Dropped files fly from the drag preview into what they were dropped on (the shelf, the Recycle Bin, a quick action, a folder, a tab) and it gives a small bump. Add to shelf, Delete and copy or move to the other pane fly the selected files into the shelf, the Recycle Bin or the other pane, and a permanent delete shrinks them away where they are. The shelf, the Recycle Bin and the footer actions take files in from straight above. Files sent to the other split pane, by dragging or with a command, drop into it from above the same way. When files are moved or copied between split panes (by dragging, a command, paste or undo), the files being moved fade back until they leave, and the new ones settle into the other list with a short glow. At most eight files fly at once, the movement runs on the compositor, and Settings > Appearance > Transfer animations turns it off.

- **Finder filter chips, preview and folder history**: Chips above the finder's results (Files, Folders, Today, This week, Pictures, Documents, Videos, Over 100 MB) add or remove a filter with one click. The highlighted file or folder is previewed beside the list with its picture, folder, size and date when the window is wide enough. Recent searches made in the current folder come first.

- **Edit details in Properties**: On the Details page, values such as title, subject, tags, comments, authors, copyright, category, artist, album, genre and year can be edited in place (click, then Enter to save or Esc to cancel), and the rating is set with stars. Details also work for several selected items (up to 50), showing the values they share.

- **Drop effect on the drag preview**: The drag preview shows whether a drop will copy, move, link or is not allowed where the pointer is.

- **Incoming files on a pane**: A folder that files are being copied or moved into shows a progress ring in its pane until the transfer finishes.

### Fixed

- **Dragging several files at once**: Pressing a file that is part of a selection no longer narrows the selection to that one file, so dragging it now carries every selected item (to another folder, Explorer, a browser or a chat app). A plain click without dragging still selects just that file, as in File Explorer.
- **Rejected drops no longer fly**: Dropping files where they cannot go no longer animates them into the target; the preview just fades away.
- **Fly animations use the active pane**: With split panes, Add to shelf, Delete and send to the other pane now animate the files selected in the active pane, not the other one.
- **Drag preview stays while dragging over the window's edges**: The preview no longer disappears when the pointer passes over the edge of a list or a panel; it hides only when the drag leaves the window.
- **Details on cloud and network files**: Details for OneDrive files that are not downloaded and for network shares only read what is already known, so opening them no longer downloads the file or stalls, and a slow read gives up after 10 seconds.
- **Automatic view remembers each folder**: With Automatic view on, a folder now opens in the view Auto first chose for it (or the one you last picked) on every later visit, instead of being judged again and sometimes switching away from Details. Choose Auto in the View menu to have it look at the folder afresh.

### Changed

- **Faster thumbnails while scrolling**: Thumbnails and icons now load what is on screen first, skip pictures you have already scrolled past, and are produced faster, so large picture and video folders fill in sooner.
- **Faster searches after browsing big folders**: Searching a whole drive is much faster (on one test, from 227 ms to 15 ms per search) after the app has listed very large folders.
- **Indexes kept between sessions**: Large search indexes are saved to disk, so after a restart the finder and All Drives answer at once from the saved index while it is refreshed in the background.
- **Quieter index updates**: Changes in temporary, cache, log, `node_modules`, `.git` and Windows system folders no longer make the search index update.

## [0.1.6] - 2026-12-02

### Added

- **Ready right after sign-in**: While Use Octopolis instead of File Explorer is on, Octopolis starts hidden when you sign in, through a Task Scheduler logon task with no delay and above-normal priority, so the first Win+E or folder you open is already running. Turning the setting off removes the task.
- **Icon-only sidebar rail**: Dragging the sidebar narrower now snaps smoothly to an icon-only rail before dragging further collapses it completely.
- **Conflicting overlay hook warning**: When RivaTuner Statistics Server (`RTSSHooks64.dll`) is hooked into Octopolis on startup, a notification advises excluding `octopolis.exe` and `msedgewebview2.exe` to prevent WebView2 crashes.

### Changed

- **Open folders aren't opened twice**: Opening a folder in a new tab, from the palette, or from outside the app now switches to the tab that already shows it, in any pane, instead of opening a second copy. Duplicate tab and New tab still make a copy.
- **Narrow sidebar hides secondary details**: Resizing the sidebar narrower automatically hides drive free-space labels, usage bars, and recent-folder parent paths (keeping them in hover tooltips) so drive text never wraps onto multiple lines.
- **Tags section shown by default**: The Tags section in the sidebar is now always visible even before you add your first tag.
- **Thumbnails in Tagged items**: Tagged images and videos now display cached thumbnails in the Tagged items list instead of generic file icons.
- **Disk space preview views**: Added **2D Bento**, interactive **3D** extruded blocks (drag to orbit), and **Icicle** hierarchy views alongside **Sunburst** in Disk space.

### Fixed

- **Dropping into an empty Pinned section**: Dropping a folder into the Pinned section when it has no pinned items yet now reliably pins it.
- **Blank window after start**: If the web engine behind the window crashes, Octopolis now recreates the window in-place (preserving active operations and background state), restarts as a fallback, or notifies you and exits cleanly instead of leaving an empty window.
- **Cleaner diagnostics logs**: Repeated identical UI errors are throttled and benign `ResizeObserver loop` notifications are filtered out so they no longer flood `octopolis.log`.

## [0.1.5] - 2026-11-21

### Added

- **Win+E works while Octopolis is closed**: A small background helper, `octopolis-keys.exe`, starts when you sign in and catches Win+E, so it opens Octopolis on This PC even when the app isn't running. If Octopolis doesn't open in time, File Explorer opens instead, so Win+E always does something.
- **Win+E checks itself**: Octopolis tests that its Win+E catcher is working when you turn it on and after unlocking, waking from sleep or Explorer restarting, and sets it up again if it stopped. While an app it can't test against is in front, such as a game, it waits instead of showing a false problem.
- **Win+E log**: Each Win+E press and check is written to `winkey.log` in the log folder, without recording any other keys.
- **Folder details in Properties**: Properties measures a folder in the background and shows its size, how many files and folders it holds, its full path, its flags and the drive's free space.
- **Themed date and time picker**: Date and time fields in Properties and Rules use a picker that matches the app theme instead of the browser's own popup.

### Changed

- **Faster Win+E**: Win+E brings the running Octopolis forward on This PC directly instead of starting a second copy first.
- **Simpler File Explorer settings**: Problems with Use Octopolis instead of File Explorer appear in one "Something isn't working" row with a single **Repair** button, shown only when something is wrong. **Catch Win+E myself** is now **Win+E opens Octopolis** and keeps your choice.
- **Another copy is not a problem**: When folders and Win+E are set up for another copy of Octopolis, Settings says so and offers **Use this copy instead**, which asks first. Only that copy catches Win+E and File Explorer windows.
- **Settings of other apps are left alone**: Turning on Use Octopolis instead of File Explorer never overwrites a setting another app made, and says which app keeps it.
- **Recycle Bin progress**: Sending many items to the Recycle Bin shows progress and the current item as it goes, and Cancel stops it between items.

### Fixed

- **Turning off puts things back**: Turning off Use Octopolis instead of File Explorer, or uninstalling, restores the settings that were there before instead of just deleting Octopolis's, and an interrupted change is finished on the next start. `RESTORE-FILE-EXPLORER.txt` in the app's data folder explains how to undo it by hand.
- **Win+E no longer falls through to File Explorer**: Win+E could open File Explorer while Octopolis was open, because the catcher was briefly removed while it was being set up again.
- **Blank window**: The window could stay empty when brought back from the tray or minimized; it now always redraws when shown.

## [0.1.4] - 2026-11-19

### Added

- **Win+E catcher**: When Octopolis replaces File Explorer, it also listens for Win+E itself, because some Windows 11 builds ignore the registry entry for that shortcut. It reacts to that one combination only and reads, stores and sends no other key. Turn it off under **Settings > General > Catch Win+E myself**. The privacy guide explains what the hook can and cannot see.
- **Fix Win+E**: **Settings > General > Fix Win+E** sets everything up again for this copy of Octopolis and restarts the Win+E catcher, for when Win+E still opens File Explorer.

### Changed

- **Explorer switch asks in a pop-up**: Turning on **Use Octopolis instead of File Explorer** now explains what it changes in a modal dialog instead of an inline note under the setting.

### Fixed

- **New folder and new file always start renaming**: After **New folder** or **New file**, the name field now opens in every view, scrolling to the new item first when it is out of sight (Icons, Tiles, List, Content, Bento and Columns), and it survives a folder refresh arriving at the same moment.

## [0.1.3] - 2026-11-18

### Added

- **Rename in every view**: Renaming (`F2`, **New folder**, **New file**, **Paste as new file**) now edits the name in place in Icons, Tiles, List, Content, Bento and Columns views, not only Details.
- **Extract archives from the context menu**: Right-click an archive file and choose **Extract here** or **Extract to "name\"**. With several archives selected, **Extract each to its own folder** extracts each one into its own folder.
- **Slow-click rename**: Click the name of the only selected item and wait, and it starts renaming, like File Explorer. Double-clicking, dragging or clicking elsewhere cancels it.
- **Tab through renames**: In the name field, `Tab` saves and starts renaming the next item; `Shift+Tab` goes to the previous one.
- **Extract from the Command Palette**: **Extract archive here** and **Extract archive to its own folder** run on the selected archives. When extraction finishes, a **Show** button selects the result. Names that are already taken get a number, so nothing is replaced.
- **Single-file `.gz` and `.bz2`**: A `notes.txt.gz` or `.bz2` file opens as an archive holding one file, so it can be previewed and extracted like any other archive.
- **Filter operators**: The folder filter understands `ext:png,jpg`, `size:>10mb` / `size:<1kb`, `modified:today|yesterday|week|month|year` and `type:file|folder`, alongside plain name text.
- **Speed and time left**: Copy, move and extract cards show the transfer speed and an estimated time remaining.
- **Retry failed items**: Copy, move and delete cards that finished with problems have a **Retry failed items** button that repeats the operation for just the items that failed.
- **Hints for other views**: The first time Bento, Columns, Content, Tiles or List is shown, a short toast explains how it works.

### Changed

- **Undo after renaming**: Renaming an item shows an Undo toast, like moves and deletes.
- **Screen-reader labels**: The rename field is labelled, and the icon, list, content and Bento views are exposed as selectable lists.
- **Clicking away ends a rename**: Clicking anywhere outside the name field, including empty space that starts a selection box, saves the name and closes the editor.
- **Update check icon**: **Settings > Updates** shows a clock instead of a spinning icon while checking for updates.

### Fixed

- **Toasts no longer pile up**: At most four toasts show at once, the oldest is removed when a new one arrives, and repeating the same message refreshes the one already showing instead of stacking another.
- **File operation cards no longer flicker**: The progress card for copies, moves and extractions now updates in place instead of being rebuilt on every progress tick.

## [0.1.2] - 2026-11-15

### Added

- **Show in folder lands in Octopolis**: With **Use Octopolis instead of File Explorer** on, **Show in folder** / **Reveal in Explorer** in browsers, editors and chat apps selects the file in Octopolis when a tab already has that folder open, instead of opening File Explorer.
- **Catch File Explorer windows other apps open**: New opt-in setting, shown while **Use Octopolis instead of File Explorer** is on. New File Explorer folder windows opened by other apps (including **Show in folder** for a folder that isn't open in a tab) are closed and opened in Octopolis with the same file selected. Control Panel, This PC and windows you already had open are left alone.
- **Help in Open and Save dialogs**: New opt-in setting under **Settings > General > File Explorer**. While another app's Open or Save dialog is in front, `Ctrl+G` sends it to the folder Octopolis is showing and `Ctrl+Shift+G` brings Octopolis forward to pick the file there (**Use selected file**, **Use this folder**). Save dialogs keep their file name, and an exclusion list leaves chosen programs alone.
- **Start-up failsafe for the default file manager**: If **Use Octopolis instead of File Explorer** is on and Octopolis fails to start twice in a row, folders are handed back to File Explorer automatically and the folder you were opening opens there.
- **Folder icons from your own pictures**: Pick a picture, GIF or short video as a folder's icon from the icon picker. Static images are scaled down; animated GIFs, WebP and short videos keep playing.
- **What's new after an update**: Octopolis shows the notes for the version you just installed the first time you open it, and **Settings > Updates > View changelogs** opens them any time.
- **Last tab opens All drives**: Closing the last tab no longer does nothing; it is replaced by the **All drives** overview. The **+** button in the tab bar also opens **All drives**.

### Changed

- **Shortcut hints follow your shortcuts**: Tooltips, menus and Settings hints that mention a shortcut now show the key you actually assigned, and drop it when the command has none.
- **Changelog text can't be selected**: The changelog in **Settings > Updates** and the What's new window no longer start a text selection, and the What's new window scrolls by dragging.
- **Summon shortcut without a keyboard hook**: `Ctrl+E` on the desktop and the anywhere shortcut are now registered Windows hotkeys, so Octopolis no longer watches the keyboard to catch them.
- **Summon anywhere is now `Ctrl+Shift+Alt+E`**: `Ctrl+Alt+E` also caught `AltGr+E`, which types € on many keyboard layouts. If you used it, your setting moves to the new shortcut.

## [0.1.1] - 2026-11-14

### Added

- **Movable & customizable Details columns**: Drag column headers directly in Details view to reorder them, auto-size one or all columns to fit, or open **Customize columns…** (header context menu or Command Palette) to toggle columns, drag/step reorder them, and adjust per-column widths.
- **PowerBar Settings search & `/` filter hints**: Search and jump straight to Settings tabs/rows from the Command Palette, and use `/` filter mode with clean, non-overlapping filter examples.
- **Runnable script & installer actions**: Run `.bat`/`.cmd` scripts directly and use **Run** / **Install** context menu actions on executables and installers.
- **Welcome wizard re-run**: Added a **Run wizard** button under **Settings > About > Help** to re-launch the first-run setup tour anytime.
- **Bento layout customization & media tags**: Added **Hide file names** and **Show tags** toggles under **Settings > Appearance > Bento layout** (both enabled by default). Non-folder Bento cards display colorized top-right media extension tags (`JPG`, `PNG`, `GIF`, `WEBP`, `SVG`, `AVIF`, `MP4`, `MOV`, `WEBM`, `MKV`, etc.) synced across all built-in themes and customizable in the Theme Factory.
- **Toolbar Sort & Group menu**: Added a **Sort & group** button beside the **View** button in the pane toolbar with **Sort by** (`Name`, `Date modified`, `Type`, `Size`, plus `Relevance` when searching), **Ascending / Descending** direction toggles, **Group by** (`None`, `Type`, `Date modified`, `Size`, `Name`), and **Reset to default**.
- **Custom actions Run button**: Added a **Run** icon button to each row in **Custom actions** to run it directly on the active explorer selection or focused item, and defaulted **Start in folder** on new actions to the active, focused explorer folder.
- **Drag & drop `.bat` / `.cmd` to Custom actions**: Dragging `.bat` or `.cmd` files onto the **Custom actions** footer button or into the **Custom actions** dialog adds them as runnable actions (with console output enabled, working folder set to the script's directory, row highlight, and a quick **Run** toast action).
- **Window corners setting**: Added **Window corners** (`Default`, `Square`, `Small`, `Rounded`) under **Settings > Appearance > Size and density** to customize the main window's corner roundedness.
- **Tooltip delay setting**: Added a **Tooltip delay** slider (`Instant` to `5.0 s`, defaulting to `0.7 s`) under **Settings > Appearance > Motion and help**.
- **Folder rules scheduling & presets**: Added per-rule schedules with one-click presets (`Manual`, `On startup`, `Every 15 min`, `Every hour`, `Every 6 hours`, `Daily 09:00`, `Weekly`, `Monthly`), custom intervals (`Every N minutes/hours/days`), bounded run limits (**Forever**, **N runs**, or **For duration** in hours/days), and **Run automatically** vs **Notify & preview** modes.
- **Type-ahead jump indicator**: Added a transient `Jump:` pill with match count (`index/total`) in the status bar when cycling or typing to jump to items.
- **All drives overview**: Added **All drives** as the first item in the sidebar **Drives** section, opening a **Devices and drives** grid view showing all local, USB/removable, optical, network drives, and WSL distros with usage bars, free/total capacity, and context actions.
- **Window buttons style**: Added **Window buttons** (`macOS` traffic lights or `Windows` controls, defaulting to `macOS`) under **Settings > Appearance > Size and density**.

### Changed

- **Responsive sidebar & density**: Sidebar footer tool icons automatically anchor to the left side of the status bar when the sidebar is narrow or collapsed; dragging the sidebar below ~100 px smoothly snaps it collapsed (and dragging back out re-opens it); **Compact** density defaults the sidebar to `150 px`.
- **Accent color dot**: Styled the **Accent color** preview in **Settings > Appearance** as a circular dot that reflects the active theme's default accent when set to **Theme default**.
- **Edit rule modal**: Re-styled the **Edit rule** dialog with grouped section cards, aligned labels and controls, and a clearer live rule summary card.
- **Settings > Appearance**: Moved **Shortcut hints in the status bar** into its own row under **Motion and help**, and added spacing between the **New theme…** and **Import file…** buttons under **Your themes**.
- **Shortcut tooltips**: Stylized tooltips containing keyboard shortcuts (including status bar hint tooltips) with inline `<kbd>` keycaps and wrapped key-action chips so shortcuts stay paired with their labels.
- **Checkboxes**: Replaced all native `<input type="checkbox">` controls across dialogs, Cleanup, Duplicates, Tags, Properties, Rules, Custom actions, and Terminal with the animated CafeTako Site Builder checkbox element (`data-ui="checkbox"`).
- **Shortcuts settings sections**: Grouped **Settings > Shortcuts** into categorized sections (`Navigate`, `File`, `Tabs`, `Panes`, `View`, `Search`, `List`, `App`, `Actions`) with icons, descriptions, command counts, and category filter chips.

### Fixed

- **Native browser shortcuts & tooltips**: Disabled native WebView2 browser shortcuts (such as `Ctrl+P` print) and prevented unstyled native `title` tooltips from flashing or appearing over Octopolis's styled tooltip layer.
- **Tag modal row icon hover**: Added contrasting hover backgrounds for row icon buttons in the **Tags** modal so their hover animations remain visible over hovered rows.
- **Letter-press cycling**: Pressing the same letter key repeatedly (such as `G`) now cycles cleanly through every matching folder and file in order instead of treating repeated presses as a multi-letter prefix.
- **Toolbar icon alignment**: Centered icons inside toolbar `.icon-btn` buttons (including the **View** and **Sort & group** buttons).

## [0.1.0] - 2026-11-13

### Added

- **Offline guide (`F1`)**: A full guide to Octopolis that opens in your browser and works offline. Press `F1` (or use **Settings > About**, the Welcome tour, or `?` in the palette) and it opens on the section matching what you have open. It includes animated demos, a searchable keyboard reference, a theme gallery, and this changelog, wearing the same theme, accent, font, and animation setting as the app. Search it with `/` or `Ctrl+K`, or type `;` in the command palette.
- **Command palette (`Ctrl+P`)**: Mode prefixes (`>` commands, `/` search subfolders, `@` open tabs, `#` pinned folders, `!` shell command, `?` help), fuzzy file matching, path completion (`~` and `%VAR%`), and inline math/unit calculation (`12*8`, `5 mb in kb`). Keys: `Ctrl+N`/`P` or `Ctrl+J`/`K`, `PageUp`/`PageDown`, `Home`/`End`, `Tab` completes, `Shift+Enter` new tab, `Ctrl+Enter` other pane, `Alt+Enter` Properties, `Alt+Shift+Enter` Explorer, `Ctrl+C` copy path, `Ctrl+D` pin, `Shift+Delete` forget. Reopening within 10 seconds keeps what you typed.
- **Full-width responsive cells**: Icon, tile, and list views stretch their cells to share the full width when resizing the window.
- **Auto view (on by default)**: Each folder opens in the view that suits what it holds (Bento for pictures/videos, rows for music, tiles for folders of folders, details for everything else and repositories). A manually picked view sticks to that folder; **Auto** in the View menu (`Ctrl+Shift+0`) hands it back. Toggleable under **Settings > General**.
- **Bento view (`Ctrl+Shift+9`)**: Pictures keep their aspect ratio and fill every row; hovered or selected items grow while neighbours give way, and `Ctrl+wheel` adjusts row height.
- **Custom folder icons**: Right-click menu shows the active emoji or Windows icon kind and marks **Reset icon** as Default. **Change icon** includes a **Windows** tab with special folders, Start menu app icons, and system icon files loaded on scroll.
- **Explorer-style views & zoom slider**: Toolbar **View** menu with Extra large, Large, Medium, and Small icons, List, Details, Tiles, Content, and Columns, plus a smooth zoom slider, `Ctrl+wheel` zoom, `Ctrl+Shift+1`–`8` shortcuts, per-folder view memory, marquee box selection, and drag-and-drop.
- **Batch file opening & properties**: Text files open together in your editor, other files open in one batch (asking above 10, max 50), and Properties loads in one call.
- **Native drag-and-drop out**: Drag selected files out to File Explorer, browser upload boxes, or chat/mail apps as real files.
- **Web & app drop support**: Drag files or file links from web pages or other apps onto a folder to save or copy them safely without overwriting.
- **Custom actions**: Searchable manager in the sidebar footer with per-action enable switches, duplicate, JSON import/export, 20 built-in presets, `cmd` / `PowerShell` / admin / confirmation / per-item / working-folder options, command palette & shortcut integration, live preview, missing-program warnings, and placeholders (`{path}`, `{paths}`, `{dir}`, `{parent}`, `{name}`, `{stem}`, `{ext}`, `{pslist}`, `{list}`, `{pickfolder}`, `{prompt:Label}`).
- **12 built-in themes & gallery**: Six families (`light`, `dark`, `high contrast`, `minimal`, `vibrant`, `pastel`), including **OLED Black** and light high contrast, with per-family gallery cards and separate light/dark **Follow Windows** themes.
- **Theme creator (Theme Factory)**: Create, edit, duplicate, delete, and import/export custom themes with a live mock-up, 3-color auto-shading, random palette generator, contrast warnings, and per-color undo.
- **Settings window (`Ctrl+,`)**: General, Appearance, Shortcuts, Advanced, Updates, and About tabs covering startup folder, folder sizes, thumbnails, delete confirmation, terminal shell, themes, accent, text size, density, animations, tooltips, sidebar/shelf options, custom shortcuts, backup/restore, and reset.
- **In-app updater**: Updates tab and About page with automatic background checks, SHA-256 verification, and silent install from GitHub Releases.
- **Sidebar & Shelf**: Collapsible sidebar sections, pinned and recent folders, resizable sidebar, and a Shelf that opens automatically while dragging files.
- **Custom title bar**: Window controls, go-to pill, and icon-font glyphs throughout.
- **High-speed directory listing**: Smooth browsing in folders with `100,000+` items.
- **Details list**: `Name`, `Date modified`, `Type`, and `Size` columns with natural number sorting and folders always on top.
- **Tabs & split panes**: Multi-tab panes, side-by-side or stacked splits, and draggable dividers.
- **Path bar (`Ctrl+L`)**: Clickable breadcrumbs, path suggestions as you type, and support for `~`, `%USERPROFILE%`, and file paths.
- **History navigation**: Back, forward, and up navigation returning focus to the folder you came from.
- **Quick filter (`Ctrl+F`)**: Narrow the current folder by name as you type.
- **Sidebar Quick access & drives**: Pinned folders and drives with free space indicators.
- **Clipboard & file transfers**: Copy, cut, paste, and drag-and-drop between panes (`Ctrl` to force copy) with a progress tray and Cancel button.
- **Delete & Recycle Bin**: Move to Recycle Bin or delete permanently (`Shift+Delete`) with confirmation, plus a built-in Recycle Bin window to search, restore, purge, or empty.
- **Inline rename (`F2`) & New folder (`Ctrl+Shift+N`)**: Quick creation and renaming directly in the list.
- **Live folder watching**: Automatic updates when files change outside Octopolis.
- **Context menu**: Type-to-filter right-click menu with pinned actions, **Copy path**, **Show in Explorer**, and link to the classic Windows menu.
- **Keyboard navigation**: Type-to-find and shortcuts for tabs (`Ctrl+T`, `Ctrl+W`, `Ctrl+Tab`) and panes (`Ctrl+\`, `F6`, `Tab`).
- **View toggles**: Show/hide hidden files (`Ctrl+H`) and toggle sidebar (`Ctrl+B`).
- **System theme sync**: Light and dark themes that follow Windows automatically.
- **Subfolder search (`Ctrl+Shift+F`)**: Fuzzy matching ranked by relevance, with filters (`ext:pdf,docx`, `size:>100mb`, `dm:today`, `dm:week`, `dm:2026-01-01..2026-03-31`, `re:`, `type:file`, `type:dir`, and `content:` inside files).
- **Flat view (`Ctrl+Shift+E`)**: List every file across subfolders in one sortable view.
- **Shortcuts editor (`Ctrl+K Ctrl+S`)**: Customize any shortcut, including two-step chords.
- **Optional Vim keys**: `h`, `j`, `k`, `l`, `gg`, `G`, `yy`, `dd`, `p`, `v` for visual selection, `/` to filter.
- **Reopen closed tab (`Ctrl+Shift+T`)**: Restore the last closed tab.
- **Inspector panel (`Ctrl+I` or `Space`)**: Syntax-highlighted code, Markdown, images, SVG, PDF, video, audio with waveform, 3D models (`OBJ`, `STL`), hex dumps, and folder thumbnails; plus **Quick look** (`Shift+Space`).
- **Archive browsing & compression**: Browse `.zip`, `.7z`, and `.tar` archives like folders, preview/copy items out, and compress files to `.zip`, `.7z`, or `.tar.gz` with progress and cancel.
- **Windows shell icons**: Native file icons in the list.
- **Batch rename (`F2` on multi-selection)**: Numbering, dates, photo/music tags, regex find/replace, editable name list, and conflict detection.
- **Lock inspector ("What is locking this?")**: Shows processes holding a file open with an option to end them.
- **Undo & redo (`Ctrl+Z`, `Ctrl+Y`)**: Supports moves, renames, copies, new folders, and Recycle Bin deletes.
- **Transfer queue**: Pause/resume, optional checksum verification, and speed limiting.
- **Folder sizes (`Ctrl+Shift+S`) & disk space treemap (`Ctrl+Shift+M`)**: Proportional size bars and interactive treemap.
- **Git integration**: Status badges, status bar branch indicator, optional last commit column, stage/unstage/discard, inspector diffs, and hide git-ignored files.
- **Built-in terminal (`Ctrl+``)**: Follows the active folder and syncs the file list when you `cd`.
- **Grid (`Ctrl+2`) & Column view (`Ctrl+3`)**: Thumbnail grid and macOS-style Miller columns.
- **Session restore**: *"Where I left off"* restores every pane and tab from your last session, plus workspace save/reopen and tab pinning/coloring.
- **Multi-selection tools**: Invert selection (`Ctrl+Shift+I`), select by pattern (`Ctrl+Shift+A`, e.g. `*.jpg; IMG_*` or `re:`), select same type, and multi-item Inspector summary.
- **New file templates (`Ctrl+Alt+N`)**: New text, Markdown, empty, or custom template files; **Copy as** formats (`Ctrl+Alt+C`), **Open with…**, **Run as administrator** (`Ctrl+Shift+Enter`), and USB **Eject**.
- **Conflict resolution**: Replace, Replace if newer, Skip, or Keep both (per item or for all).
- **Default file manager & single-instance**: Optional File Explorer replacement (`Win+E`), context-menu integration, notification area mode (`Ctrl+Q` to quit), and global summon shortcut (`Ctrl+E` / `Ctrl+Alt+E`).
- **Symlinks, long paths & OneDrive**: Copy/create symbolic links, junctions, and hard links; full `>260`-character path support; OneDrive online-only status badges and pin/free-up actions.
- **Properties (`Alt+Enter`)**: Size on disk, editable dates/attributes, hard links, alternate streams, and `SHA-256` / `MD5` / `BLAKE3` checksums.
- **Tools & cleanup**: Duplicate finder, folder compare mode, file tags & color labels (`Ctrl+Shift+G`, searchable with `tag:`), saved searches, Cleanup assistant, network drive mapping, and WSL distro browsing.
- **Font, table & text previews**: Font previews with install button; CSV/TSV/JSONL sortable table previews (up to `10,000` rows); text encoding/line-ending info and **Open in editor** (`Ctrl+Shift+O`).
- **Background transfer polish**: Windows notifications for long operations (`>10s`) and wake-lock while copying or moving.
- **Diagnostics log**: Logs startup times and errors with file and folder names removed (**Settings > Advanced > Open log folder**).
- **Faster startup**: The inspector and terminal load on demand the first time you open them.
- **Accessibility & contrast**: Screen readers hear the file list as a grid with selected rows and operation announcements, with Windows contrast theme support.
- **Free up space (sidebar broom button)**: Safely preview and remove caches, Windows Update leftovers, browser caches, developer caches, and Recycle Bin items.
- **Editor preferences (Settings > General > Editor)**: Pick an installed or custom editor, choose whether double-clicking text/code files opens it, and open folders in your editor or terminal from the right-click menu.
- **Icon customization (Settings > Appearance > Icons)**: Material Symbols with style (`Outlined`, `Rounded`, `Sharp`), weight, size, filled icons, presets, and interface font choice.
- **Settings search & outline**: Search across every settings tab with an outline of the current tab's sections.
- **Navigation & transfer polish**: Hide file extensions (**Settings > General**), taskbar progress for copies and moves, **Copy to… / Move to…** folder picker, and Back/Forward history lists on right-click.
- **Operations history & empty states**: Recent file operations list, friendlier empty/access-denied/missing-folder states, and a short first-run welcome.
- **Folder rules**: Tidy folders by moving old files or sending them to the Recycle Bin with live previews, undo support, filtering, on/off switches, duplicate, JSON import/export, 12 built-in presets, size and age bounds, destination placeholders (`{year}`, `{month}`, `{ext}`), **Run all enabled**, last-run tracking, and command palette integration.
- **Image tools**: Duplicate finder can search for similar pictures; resize or convert images from the right-click menu.
- **Office document previews**: Word, PowerPoint, Excel, and OpenDocument files preview as text.
- **Group by**: Group items by type, date modified, size, or first letter (remembered per folder) via the background menu or command palette.
- **Pane swapping & synchronized browsing**: Swap panes and keep navigation synchronized across two panes from the status bar.
- **Flexible pane splits**: Drag files, folders, or tabs to any pane edge to split (up to 6 panes) with animated layout transitions, or move tabs to a new pane on the right or below.
- **Folder move confirmation**: Optional confirmation before moving a folder into another folder (**Settings > General**, off by default).
- **Custom density slider**: Exact row-height slider (`18–40 px`) alongside `Compact`, `Normal`, and `Comfortable` presets.
- **Google Fonts (Settings > Appearance)**: Curated interface font list with on-demand download, offline saving, and uninstaller cleanup option.
- **Column view polish**: Smooth browsing in folders of any size, synced sort/filter, `Left`/`Right` folder navigation, keyboard shortcuts, and right-click menu.
