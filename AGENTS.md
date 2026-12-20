# Corral — project handoff

**Corral** is a Windows desktop app (Electron) for managing a fleet of Ubuntu machines (up to ~30, e.g. NVIDIA
Jetsons) over SSH. It was called "Jetson Manager" until Dec 2026; the repo folder still has that name. The UI says
"device", never "Jetson". The owner sells devices that each run one **program** (their product software). A device's program decides which **checks** (verify files on the
device) and **actions** (deploy/maintenance scripts) are offered for it. **Custom actions** are the owner's own
JavaScript for anything the built-in types can't do: a program button, a step of an action, or a check. In code and
data they are called *functions* (`JsFunction`, `functions` in the checks file); the UI always says "custom action".

This file is the context for any AI agent or developer continuing the work. Keep it up to date when the design changes.

## How the owner works with the agent

- Requests come as short bullet lists of UI/behaviour changes. Implement them fully, then test end to end (see
  Testing) and report with screenshots.
- **Never push.** Commit only when asked, with a concise message, excluding unrelated files.
- **Never overwrite or delete the owner's data:** `corral-catalog.json` in the project root and `%APPDATA%\corral\*`,
  and the pre-rename originals `jetson-checks.json` and `%APPDATA%\jetson-manager\*` (kept as a fallback). Back up
  and hash them before any test; verify hashes after.
- UI preferences established so far:
  - Lists of items (programs, checks, actions) are read-only rows; **double-click opens an edit dialog**; a
    floating **+ button (FAB)** bottom-right opens the add dialog. No page-level Save/Revert bars; each dialog saves itself.
  - Add/edit dialogs are a fixed **960 × 720 px maximum**, centred, shrinking to keep a 24 px margin in small
    windows (`.modal` in `styles.css`). Every non-compact dialog has a **full screen** toggle (button at the right
    of the title, or double-click the title bar); the choice is remembered in `localStorage` (`jm.dialogFullScreen`).
  - **Ctrl+S** in an add/edit dialog saves without closing (the button reads "Saving…" meanwhile; an add dialog
    becomes the edit dialog of what it saved). The Save button itself still saves and closes.
  - **Mode** (Settings → Mode): Normal, Expert, or Developer. Programs, Checks and Actions pages exist only in
    expert and developer mode; normal mode just uses them. Expert and developer mode also let the device screen
    open its checks and actions for editing. Developer mode is expert mode plus mock devices. Turning expert or
    developer mode on from normal asks for the master password (`MasterPrompt` → `verifyMaster`); `config:save`
    refuses the switch unless a right password was given since (one switch per password, reset on Lock).
  - **Mock devices (127.x.x.x) are hidden everywhere while developer mode is off** (not deleted): App passes pages
    a `view` config without them, and its `save` adds them back.
  - Right-click in the terminal copies the selection (and clears it); **Shift+right-click** opens a context menu
    (Copy selected / Copy all / Find text… / Paste / Clear screen / Terminal settings…). Ctrl+Shift+C / V copy and
    paste; Ctrl+Shift+F opens Find (highlights all matches and shows a count). Ctrl+scroll zooms the terminal font
    (`jm.termFontSize`). Terminal settings can color words in new output (`jm.termHighlights`, e.g. “success” green).
  - Text is **not selectable** (`body { user-select: none }`) except inputs, textareas, code editors, the
    terminal and command output (`pre.output`, or add class `selectable`).
  - Code is edited in **Monaco** (the VS Code editor, `CodeEditor.tsx`): bash for Run command steps, JavaScript with
    completion for custom actions.
  - Responsive from the minimum window size **800 × 560** up to a maximized 1920 px screen, tested with 100
 devices / checks / actions. No fixed pixel widths for content: long names end in "…" (full text in a tooltip
 where it matters), form columns shrink, the device side bars default to `clamp(…)` widths and give way to the
 terminal (min 240 px) in a narrow window, below 960 px the
 sidebar shows icons only, the home tab only the app icon, and the counts drop their labels.
 - No Windows title bar: the app draws its own (`TitleBar.tsx`). Windows keeps its native minimize / maximize /
 close buttons (`titleBarOverlay`, so snap layouts work); the title bar reserves their width with
 `env(titlebar-area-*)`. Empty title bar space drags the window; tabs and buttons are `no-drag`. Dialogs start
 below the title bar (`--titlebar-h`, 38 px, must equal `titleBarOverlay.height` in `index.ts`).
  - **Closing the main window hides it** to the notification area (tray icon). The app, vault and web server
    keep running. Click the icon, or **Open Corral** in its menu, to show the window again; **Quit** there
    actually exits (and locks). Minimize still uses the taskbar. A second launch of Corral shows the window.
    Windows opened by dragging a tab out still close when their last tab closes.
  - **Verbose mode** (Settings) shows instructions, examples and long placeholders; when off, hide them.
    Use `<Hint>` and `usePlaceholder()` from `src/renderer/src/verbose.tsx` for any explanatory text.
  - **Web server** (Settings): "Host Corral on a port" (default 8787) listens on `0.0.0.0` and serves the same UI
    so Chrome can open it and control devices. Each browser tab must enter the master password (unlocking the
    desktop app does not log Chrome in). The connection is HTTP, not encrypted. Settings shows the local and LAN
    URLs while it is running. Locking the app (or quitting) ends every Chrome session. In Chrome the Settings
    page is hidden, Lock locks the vault the same way as the desktop app, and the browser's own context menu
    is disabled (Corral's menus still open). The Chrome tab shows the Corral icon (`src/renderer/index.html`
    links `/favicon.ico`, `/icon.svg`, `/icon.png` from `src/renderer/public`; `make-icon.cjs` copies them).
  - Empty Programs, Checks, Actions and Campaigns pages use the same centred empty state as Devices (`No … yet`, + button).
  - Devices page is status-only: device cards show name, program name, one line of check summary, a small red/green
    dot top-right for connection status, and a right-click menu (Edit / Remove). No IP on the card. The program /
    group filters are remembered (`jm.dashboardProgram`, `jm.dashboardGroup`; a deleted one falls back to "All").
 - Device tabs are the first level of the window (Termius-style): the title bar holds a pinned **home tab** (app
 icon + "Corral"), then one tab per open device (status dot, name, program, ×; middle-click closes),
 then the online / not-online counts. Tabs prefer a fixed width (~180 px) and shrink together when the bar is
 full (program name and inactive close buttons hide first; names end in "…"). Right-click a device tab for
 Duplicate (a second tab of the same device in this window, with its own terminal and file browser) or Close.
 Clicking a device card focuses an already open tab of that device. Drag a device tab out of the
 window to open it in a new window, or onto another Corral window to merge it there (the live shell, terminal
 buffer, file-browser folder and open file edits move with the tab). Only the first window has the home tab;
 windows opened by dragging a tab out or popping a file viewer are without home (closing their last tab closes
 the window). The file viewer dialog's pop-out button opens that file as a file tab in a new window (file icon).
 File tabs drag like device tabs (merge or new window) and keep their loaded content and unsaved edits. While
 dragging a device or file tab, a floating chip follows the cursor ("new window" / "merge" / "cancel") and the
 merge target's title bar is highlighted. Clicking a card opens its tab; Ctrl+Tab / Ctrl+Shift+Tab cycle through
 home, devices and file tabs. Several terminals stay open at once.
 - The menu lives in a left **sidebar shown only on the home tab**: Devices, then Programs, Checks, Actions
 (expert and developer mode) and Campaigns (with each campaign as an indented child) at the top; Settings (desktop only) and Lock at the bottom. Device tabs get the full window width. The home tab
 remembers its page (a hidden one falls back to Devices).
  - Device name is always the last byte of its IP address (`src/shared/naming.ts`).
  - Online/offline = a plain TCP connect to port 22. Never SSH-authenticate just to check status.
  - Checks run only on demand (button on the device screen), never automatically.

## Stack and commands

- Electron 45, electron-vite 6 (Vite 8), React 19, TypeScript, `ssh2` (exec, shell, SFTP), xterm.js,
  electron-builder (NSIS setup + portable).
- `npm install` — dependencies (`node_modules/`, `out/`, `release/` are git-ignored).
- `npm run dev` — run with hot reload.
- `npx tsc --noEmit` — type-check (run after every change; must be clean).
- `npx electron scripts/make-icon.cjs` — regenerates the app icon (`build/icon.ico` 16–256 px, `icon.png`,
 `icon.svg`; green chip with a terminal prompt, a simplified variant ≤ 32 px) and copies them to
 `src/renderer/public` (`favicon.ico`, `icon.png`, `icon.svg`) for the Chrome tab. electron-builder uses
 `build/icon.ico`; dev runs set it on the window. Keep `AppIcon` in `icons.tsx` in step if the design changes.
- `npm run dist` — builds `release/Corral-0.1.0-setup.exe` and `...-portable.exe`. If electron-builder
  stalls after writing the setup exe, kill it and run `npx electron-builder --win`. Offline: `electronDist`
  in `electron-builder.yml` reuses `node_modules/electron/dist`; also copy
  `%LOCALAPPDATA%\electron-builder\Cache` from a PC that already packaged once (NSIS tools). See README.
- `node scripts/mock-jetsons.cjs [count=5] [basePort=2201] [password=nvidia] [spread]` — fake devices (they pretend to be Jetsons running Ubuntu) on 127.0.0.1 for
  testing without hardware (see Testing). With `spread`, mock N listens on `127.0.0.N:basePort` so each has its own
  device name (use this when testing many devices). The same code runs inside the app in developer mode (Settings),
  so it must stay bundleable: export `startMocks`, keep the CLI under `require.main === module`, and keep
  `scripts/mock-jetsons.d.cts` in step. Don't run the CLI and the in-app mocks on the same port at once.
  Each mock's files live in `%TEMP%\mock-jetson-N`; sample files (`README.txt`, `config.json`, `models/`, `logs/`,
  `pictures/dot.png`, `.bashrc`) are written only when that folder has no home yet, so renames persist. Port 2201
  may be taken by WPS Office on the owner's PC; tests use 2301.

## Architecture

Context isolation on. Renderer talks to main only through `window.api` (type `AppApi` in `src/shared/types.ts`),
implemented in `src/preload/index.ts` with `ipcRenderer.invoke` / event subscriptions, handled by `ipcMain.handle`
in `src/main/index.ts`. The same handlers also serve Chrome: `src/main/web.ts` hosts HTTP + WebSocket `/api/ws`,
and `src/renderer/src/webApi.ts` installs `window.api` when the page is opened over http(s) without the preload.

### `src/shared/` (used by main and renderer)
- `types.ts` — all data types and the `AppApi` interface.
- `checkTree.ts` — check helpers: `leaves`/`uniqueLeaves` (flatten a check to its core checks), `deviceCores`,
  `verdictOf`, `reaches` (loop detection), `usersOf` (who references a check), `withoutCheck`, labels/formatting
  (`coreLabel`, `formatBytes`, `SIZE_UNITS`), and normalization/migration of stored data (`normalizeChecks`,
  `normalizePrograms`, `migrateLegacy`).
- `actionTree.ts` — action helpers: `flattenAction` (expands nested action calls into a flat step list with
  "Name › " label prefixes, loop-safe), `reachesAction`, `actionUsers`, `withoutAction`, `normalizeActions`,
  `withoutDangling`, `DEFAULT_COMMAND_TIMEOUT_SEC = 600`, `functionStepLabel`, `paramProblem` / `normalizeParams`
  (shared by action and function parameters, with a list of reserved names).
- `functionTree.ts` — function helpers: `FUNCTION_TIMEOUT_SEC = 120`, `FUNCTION_GLOBALS` and
  `RESERVED_FUNCTION_PARAMS` (globals + JS reserved words), `signature` ("name(a, b)"), `callText`
  ('name(a="x")'), `resolveArgs` (argument else default; throws on a missing required one), `missingArg`,
  `functionUsers` (checks, actions, programs), `withoutFunction` (drops its action steps, group parts, program
  buttons, and top-level function checks via `withoutCheck`), `normalizeFunctions`, `asAction` (a custom action
  as a one-step action whose args are `{param}` of its own params, so the run dialog asks for them) and
  `programActions` (actions + custom actions: everything a program can show as a button; used by config
  validation, `ActionRunner.run`, the device screen and the Programs page).
- `catalogIo.ts` — catalog JSON for Settings export/import: `parseCatalogText`, `catalogExportJson`,
  `withDependencies` (a selected program also brings its checks, actions and custom actions), `mergeImport`
  (adds into the existing catalog; same id is left alone; a taken name gets " (2)").
- `naming.ts` — device name from IP.
- `rpcJson.ts` — `encodeRpc` / `decodeRpc`: JSON stand-in for `Uint8Array` (base64 `__u8`) so the WebSocket
  bridge can carry the same payloads as Electron IPC. No Node `Buffer`, so the renderer can share it.

### `src/main/`
- `index.ts` — windows (several; drag a device tab out/in), IPC handlers, lock/unlock, wiring of
  `DeviceManager` and `ActionRunner`. Live updates, config and vault lock/unlock are broadcast to every window
  and to Chrome tabs; file dialogs open on the asking window; closing a window only ends that window's shells.
  Closing the home window hides it and leaves a tray icon (Open / Quit); Quit locks and exits. `RpcClient` is
  one Electron window or one Chrome tab. `config:save` starts or stops the web server.
- `vault.ts` — master-password vault: scrypt + AES-256-GCM. Stores device/default passwords. Portable between PCs
  (no DPAPI); the master password is the only key.
- `config.ts` — load/save. Device list and settings go to `%APPDATA%\corral\config.json`; checks, actions and
  programs go to `corral-catalog.json` (see Data files). `consistent()` drops dangling references.
- `paths.ts` — `APP_NAME`; `useDataDir()` (called before the single-instance lock) sets userData to
  `%APPDATA%\corral`, first copying the `*.json` files and `Local Storage` of the old `%APPDATA%\jetson-manager`
  through `corral.copying` (old folder untouched). `checksFilePath()`: `corral-catalog.json` next to the exe
  (portable: `PORTABLE_EXECUTABLE_DIR`), project root in dev; a `jetson-checks.json` there is copied to it once
  when it's missing.
- `web.ts` — Settings web server on `0.0.0.0`: static UI (or Vite proxy in dev), `/api/login` with a
  `corral_web` HttpOnly cookie, `/api/ws` RPC, download / upload / local-file. `/api/download` takes one or more
  `path` values; a folder (or several items) is returned as a zip. `/api/upload` keeps relative multipart names
  so a dropped folder is recreated. Login is rate-limited. `clearWebSessions()` on Lock. `ws.ts` — minimal
  WebSocket handshake and text frames.
- `devices.ts` — `DeviceManager`: TCP status polling of port 22; lazy SSH connections closed after 60 s idle;
  `exec(deviceId, cmd, sudo, timeoutMs)`; interactive shell for the terminal; `withSftp(deviceId, fn)` (reuses one
  SFTP channel per SSH session until idle close).
- `history.ts` — `History`: last 10 runs per check and per action plus the latest run per device, saved to
  `history.json` (debounced 1 s, flushed on quit). Recorded by `CheckRunner` when Run checks finishes on an online
  device (every check whose core checks were all measured, so checks inside groups get entries too), and by
  `ActionRunner` when an action ends (pass / fail with "Step N, label: message" / stopped) and for check steps
  (`via` = action name). Actions called inside another action are not recorded separately. Removed checks/actions
  are pruned; removed devices lose their per-device row but stay in recent runs under their old name.
- `knownHosts.ts` — host key pinning (`known_hosts.json`); UI offers "Forget host key" on mismatch.
- `shell.ts` — `shellQuote`, `quotePath` (handles `~`).
- `checks.ts` — builds the shell command for each core check, parses output, judges pass/fail. `runCore(runner,
 deviceId, check)` (runner = `{exec, functions}`) is reused by actions; function checks go to `FunctionRunner`.
 `CheckRunner.test` (IPC `checks:test`) runs one unsaved core check without recording it.
- `functions.ts` — `FunctionRunner`: runs a function in a `worker_threads` Worker (`eval: true`, 256 MB heap)
  so an endless loop can be killed. The code becomes the body of an AsyncFunction whose arguments are the
  parameters plus the globals `args, device, log, sleep, quote, console`. `device.run/exec/readFile/writeFile/
  exists` are relayed to the main process by postMessage RPC (`readFile` = `cat`, `writeFile` = base64 through
  `printf | base64 -d`, max 64 KiB, `exists` = `test -e`; all take `{sudo, timeout}`; `~/` = login home). The
  return value crosses as JSON. `judge`: throw, `false` or `{pass:false, message}` = fail; syntax error, time
  limit, Stop, crash, missing function or missing required argument = error ("broken"); anything else passes,
  and a returned string/number or `{pass:true, value}` is shown as the actual value. `test()` backs the dialog's
  "Try it" (IPC `functions:test`, runs the unsaved draft). The code runs on the PC with full Node rights (not a
  sandbox; it's the owner's code).
- `transfer.ts` — SFTP `upload` (file or folder from PC into a remote folder, mkdir -p) and `download` (file or
  folder from device into a local folder), with progress; both copy several files at once (concurrency 8) and
  remember already-created remote parents so mkdir isn't re-stated per file. `sftpPath` turns `~/x` into `x`.
  Also `listDir` (symlink targets resolved with bounded concurrency), `readHead` (first N bytes + size + mtime,
  for the preview), `writeRemote` (replaces a file's content for the text editor, IPC `files:write`; passes the
  file's current mode because ssh2's write stream chmods to 0666 otherwise; with `expectMtime` it refuses with
  "changed on the device" if the file was modified since it was read) and `renameRemote` (refuses an existing
  target).
- `actions.ts` — `ActionRunner`: one run per device at a time, steps executed in order, first failure stops the
  chain and marks the rest skipped; Stop takes effect after the current step, except a running function step,
  which is ended at once (run state `stopped`). Function step args get `fillParams`; the step's message is the
  returned value (else "Done in Xs") and its output is the function's log. Emits `ActionRun` updates
  (`actions:update`). Root uploads/downloads go through `/tmp/jm-upload-*` / `/tmp/jm-download-*` with `cp -a`
  (and `chown -R "$SUDO_USER"` for downloads), cleaned up afterwards. `test(deviceId, draft, params)` (IPC
 `actions:test`) runs an unsaved action from its dialog: same path, but the run has `test: true`, isn't the
 device's latest run (App ignores it) and records nothing in history (nor its check steps). It still takes the
 device's one-run slot. `run()` returns the run id; `finished(runId)` resolves with the final `ActionRun`.
- `campaigns.ts` — `CampaignRunner`: the campaigns (`Campaign { id, name, tables }`, `CampaignTable { id, name,
 deviceIds, columns, cells, values }`; a column is a check, an action / custom action with fixed parameter values,
 or a text column (`kind: 'input'`, `name`) whose typed values are in `values`; `cells` and `values` keyed by
 `cellKey(deviceId, columnId)`) saved to `campaigns.json` (version 2; debounced 500 ms, flushed on quit; a bad file
 is renamed `.bad-*`; cells left queued/running by a crash load as stopped "Interrupted"; a version 1 campaign
 loads as one table "Table 1"). `run({campaignId, tableId, cells})` queues cells per device (text columns are
 skipped): devices run in parallel, each device's cells one at a time in order; a failing cell skips the rest of
 that device's cells in the same request. An offline device gives "Device not connected". Check cells run the
 check's core checks through `runCore` and are recorded in history with `via` "campaign <name>"; action cells go
 through `ActionRunner.run` + `finished` (so they show on the device screen and in history, and wait if the
 device is busy). `fix(target, params)` runs a check cell's `fixActionId` action, then the check again ("Fixed by
 X" / "Still failing after X: …" / "X: Step N…"). `stop(campaignId, tableId)` restores queued cells to their
 previous result and stops running actions; `stopAll` on Lock. `save` takes names, tables, rows, columns and
 values from the renderer and keeps its own cells for rows/columns that still exist; rows/columns whose device /
 check / action was deleted stay stored but are hidden. IPC `campaigns:*`, updates on `campaigns:update`.

### `src/renderer/src/`
- `App.tsx` — `TitleBar` + the home tab (`.home`: sidebar `NAV` + the current `page`) + `.devices`; `tabs` = open
 device ids, `activeTab` = shown device or null for home; holds statuses, check results and latest action run per
 device. Every open device's `DeviceView` stays mounted (inactive ones `hidden`) so its terminal session keeps
 running; tabs close when the device is removed or on Lock. The title bar also shows on the lock screen.
- `main.tsx` — mounts `App`; on http(s) without preload, `installWebApi()` from `webApi.ts`.
- `webApi.ts` — Chrome `AppApi` over `fetch` + WebSocket. Uploads use a file picker / drop (folders keep their
  relative paths); downloads go to the browser, and a folder is saved as `name.zip`. Tab drag, pop-out, reset vault,
  and opening folders on the PC are no-ops or refused. Chrome's default context menu is disabled.
- `api.ts` — `api` looks up `window.api` on each call so the Chrome bridge can be installed first.
- `TitleBar.tsx` — home tab, device tabs (shrink to fit; drag out/in via `dropDeviceTab` / `onAcceptDeviceTab`;
 right-click Duplicate / Close), drag area, counts. `icons.tsx` — the app icon (`AppIcon`, small variant) and the sidebar's stroke icons.
- `LockScreen.tsx` — create/unlock vault. Reset is hidden in Chrome (reset from the desktop app).
- `Dashboard.tsx` — Devices page: device cards + FAB + right-click menu. `DeviceDialog.tsx` — add/edit device (IP, program,
  ▸ Advanced: port, username, group, auth, password/key), on the shared `Modal` (its form is `#device-form`).
- `DeviceView.tsx` — device screen: file browser (left, shown by default), terminal (`Terminal.tsx`, xterm; Shift+
 right-click menu, Find with all-match highlights + count, word color rules / Ctrl+scroll zoom in Terminal
 settings, OSC 7 cwd → file browser follow) in the middle, side panel (right, hidden by default)
 with Checks (Run checks, `CheckList.tsx`), Actions (the program's actions as one-line rows `.run-list` /
 `.run-item`: green play icon, name with "…", muted detail "N steps" / "Custom action" / "Running…"; + live run
 panel `RunView.tsx` with step states, output, Stop), Commands (custom buttons from Settings in the same rows,
 detail background / as root / terminal, amber icon when they ask first; + ad-hoc command), Output log. Two toggles at the right of the device header show/hide the side bars; the choice
 is shared by all tabs and remembered (`jm.deviceFiles`, `jm.devicePanel` in localStorage). Both stay mounted
 (`hidden`), so the browser keeps its folder. While the panel is hidden its toggle shows a yellow dot during a
 running action/check and a red one after a failure. A `Splitter` between each side bar and the terminal resizes
 it (pointer capture; min 180 / 260 px, the terminal keeps 240 px; double-click = default width); widths are
 CSS variables `--files-w` / `--side-w` on `.device-body`, remembered for all tabs (`jm.filesWidth`,
 `jm.panelWidth`, synced with the `jm-flag` event); the terminal refits through its ResizeObserver. In expert
 mode `CheckList` rows get an edit button and open on double-click (a group's own parts open the group, a
 referenced check opens itself) and each action row gets a pencil button shown on hover; both open `InspectDialog`,
 which shows the exported `CheckDialog` / `ActionDialog` / `CustomActionDialog` and saves through App's `save`.
- `FileBrowser.tsx` — SFTP browser (IPC `files:list` → `listDir` in `transfer.ts`: realpath, folders first,
  links show their target's kind). Up / Home / Refresh / Upload / Download (the selected items) buttons; uploads/
  downloads show “N of M files” plus a thin progress bar, editable path. In Chrome, Upload and file/folder drops use
  the browser file picker and `uploadBrowserFiles` (a drop walks `webkitGetAsEntry` so a folder keeps its tree);
  Download saves through the browser (a folder as `name.zip`). Dragging a row out sets Chrome's `DownloadURL` so
  the file or folder zip can be dropped where the user wants it.
  **follow terminal directory** toggle (`jm.followTerminalDir`; when on, the list tracks the shell cwd from OSC 7 —
  browsing manually turns it off), show-hidden toggle (`jm.showHiddenFiles`; eye / crossed eye icon). Multi-select
  like Explorer: Ctrl+click toggles, Shift+click selects a range, Ctrl+A, arrows (Shift extends), Escape clears;
  Enter opens, Backspace goes up, F2 renames.
 A ".." row heads every folder except `/` (double-click goes up; not selectable). Typing selects like Explorer
 (`typeToSelect`): first name starting with the typed text from the current row, the same letter again cycles,
 else a name containing it; a pause over 1 s (`TYPE_RESET_MS`) starts a new search; Backspace while typing edits
 the text; the typed text shows in a small box at the bottom (red border = no match).
 Double-click opens a folder; any file opens `FilePreview.tsx`.
 Right-click: Open, Download… (`files:download`, several paths, asks for a PC folder, then "Open folder"), Open
 in terminal (types `cd '<path>'`), Rename (F2; inline box, base name preselected, `files:rename`), Upload files
 here… (`files:upload`), Copy path(s). Files dropped from Explorer upload into the shown folder
 (`webUtils.getPathForFile` in the preload). Dragging rows out to Explorer (`files:drag`, max 200 MB) first
 downloads them into `%TEMP%\corral-drag\<uuid>`, then calls `webContents.startDrag` (so the mouse must
 stay down until the download is done; the status line says so); those folders are removed after an hour (at
 the next drag) and on quit. Delete (menu or Delete key) removes files/folders on the device after confirm
 (folders recursively).
- `FilePreview.tsx` — file viewer dialog (`files:read` → `readHead`); a pop-out button (top right, next to
  full screen) opens the file as a tab in a new window (no home tab; closing the last tab closes the window;
  `files:popOut`; drag the tab onto another window to merge, `tabs:dropFile` / `tabs:acceptFile`; the loaded
  content and edits travel with the tab so it isn't re-fetched; a new window gets its file tabs via
  `files:takeSeed` / `tabs:seedFiles`, kept until the window closes so React Strict Mode remounts still see them). Text/code in Monaco (language by))
 extension, `LANGUAGE_EXTENSIONS`: yaml, xml incl. ROS `.launch`/`.urdf`/`.xacro`, cpp incl. `.cu`, ini incl.
 systemd units, shell, powershell, go, rust, …; CSS/HTML language ids are avoided because their workers aren't
 bundled; JSON has its own worker), images as a blob URL (CSP `img-src blob:`) with W × H. An unknown type opens
 the dialog asking "View as text / View as image / Download…", optionally remembered per extension
 (`jm.viewerByExtension`, consulted by `previewKind`). Text is **editable** when fully loaded and valid UTF-8:
 Save / Ctrl+S writes it back (`writeRemoteFile` with the mtime read, so a file changed on the device meanwhile
 asks before replacing it), keeps CRLF line ends and a BOM if the file had them (the editor works in LF), the
 title gets "•" while unsaved, and closing with changes asks first; after a save the folder list refreshes.
 Text over 1 MiB / images over 10 MiB ask first; text is cut at 5 MiB (shown with a note), images over 50 MiB
 aren't previewed; content with NUL bytes is shown as "not text". While loading, a 2 px progress line runs
 along the dialog's top edge (`Modal` prop `progress`, 0–1); `readRemoteFile(..., onProgress)` gets
 `files:readProgress` events (per-call token, throttled to 50 ms) from `readHead`'s progress callback. Footer: path (or the save error), Download…, Close, Save (editable text). `Terminal` skips fitting while its
  tab is hidden (zero size would shrink the remote shell) and refocuses when the tab becomes active.
- `CampaignsPage.tsx` — both modes. The campaigns are listed in the main sidebar under "Campaigns"
 (`.nav-children`, always shown, hidden in the icon-only sidebar below 960 px, where the page header gets a
 "Switch…" menu instead): name with "…", a yellow dot while running, a red one after a failure, "N tables ·
 passed/total · K failed" as tooltip. App owns the list and the selection (`campaignState.ts`: `useCampaigns`,
 `useSelectedCampaign` remembered in `jm.campaign`, `campaignSummary`, `visible`; kept out of the page file so
 it hot-reloads). FAB = new campaign (`NameDialog`, names unique ignoring case; starts with "Table 1"). The page:
 campaign name, + Table, Rename, Delete, then one panel per table (`TableView`: name (double-click renames), Rename, Remove table; toolbar Run all, Stop (while
 busy), Clear results, "N of M passed · K failed"). The table (`.campaign-scroll`, sticky header row and device
 column): a row per device (status dot, name, program, ▶ run row, × remove) and a column per check / action
 (name, ▶ run column, × remove, kind badge, parameter values) or text column (badge "Text", double-click the name
 to rename; cells are inputs saved on blur / Enter, Escape reverts). "+ Device" menu: All / Online / Devices with
 <program> / Group <g> / each device; "+ Column" menu: Text column…, checks, then actions (one already in the
 table is disabled, except actions that ask for values: those open `RunParamsDialog` "Add column" and can appear
 several times with different values). An empty cell is a "Run" button; a cell with a result is not clickable
 (so a finished deploy isn't re-run by accident) and gets a ↻ icon button (`RedoIcon`, "Check again" / "Run
 again") next to it. Actions marked "Ask first" confirm before running. A failed check cell whose check has a fix
 action gets a wrench icon button (`FixIcon`; asks first, or `RunParamsDialog` "Run fix" for parameters). Menus are `position: fixed` (`MenuButton`) so the scroll box doesn't clip them; they close
 on scroll / resize.
- `ProgramsPage.tsx` — program list + dialog (name, devices using it, ordered checks list, ordered actions list).
- `ChecksPage.tsx` — check list + `CheckDialog` (type: Checksum / File count / File size / Custom check /
  Custom action / Group of checks; "capture expected value" from an online device; a custom action check fills
 its name from the custom action when empty). A custom check gets General (name, type, parameters) / Code /
 Test / History tabs; as a group part it gets parameters, a 180 px editor and its own Test row (`ScriptFields`).
 Every other check gets Edit / Test / History: the Test tab (`CheckTest` in `TestPanels.tsx`) runs the unsaved
 check's core checks one by one on an online device (`testCheck`, Stop after the current one) and shows them as a
 tree (`CheckTree` from `CheckList.tsx`) with "Found: <value>" under each; an invalid draft shows the problem and
 disables Run.
  `JsCodeFrame` and `TryIt` (with `strict`) come from `CustomActionDialog.tsx`.
- `ActionsPage.tsx` — list of actions then custom actions (badge "Custom action"); the FAB opens a new
  `ActionDialog` with a **Type** select (Steps / Custom action) that swaps to `CustomActionDialog` keeping the
  name. `ActionDialog`: name, type (new only), "Ask first", parameters, ordered steps; add step menu: Upload, Run
 command (Monaco bash editor), Download, Custom action ▸, Existing check ▸, Existing action ▸. Names are unique
 across actions and custom actions (`nameTaken`). Tabs Edit / Test / History (panels stay mounted); the Test tab
 (`ActionTest` in `TestPanels.tsx`) asks for the parameters inline (no "Ask first" confirm), runs the draft with
 `testAction` and follows it live in a `RunView` (Stop there); closing the dialog stops a running test.
- `CustomActionDialog.tsx` — tabs in the header (`DialogTabs` with a custom list), so nothing scrolls:
  **General** (name, type (new only), description, time limit (button / step default; a check always allows
  120 s), parameters (`ParamsEditor`)); **Code** (Monaco JavaScript editor filling the tab, framed as
  `async function (params) {…}`, with a ? icon opening the "What the code can use" reference dialog);
  **Test** (run the unsaved draft on an online device: verdict, returned JSON, log); **History** (edit only,
  kind `action`). Panels stay mounted (`hidden`) so editor undo and test results survive tab switches; a
  validation error switches to the tab that has the problem. Removing a used one asks first and removes its
  steps, check parts and program buttons.
- `CodeEditor.tsx` + `monaco.ts` — Monaco, loaded lazily (a ~20 MB chunk) the first time an editor shows; a
  plain `<pre>` stands in while it loads and a textarea if it fails. Workers are `?worker&inline` (blob URLs)
  because the packaged app loads from `file://`, where file workers are refused; the CSP allows
  `worker-src 'self' blob:`. Models are forced to LF (scripts run on Linux). JavaScript gets `globals.d.ts`
  declarations for `device`, `log`, `sleep`, `quote`, `args`, `console` (lib es2022, no DOM) and the
  parameters (`setJsParams`); diagnostics 1108/1375/1378 (top-level return/await) are ignored. The wrapper
  ignores late echoes of its own values, so a slow re-render can't reset the text while typing. Escape inside
  an editor doesn't close the dialog.
- `ParamsEditor.tsx` — parameter table shared by actions and custom actions. `FunctionArgs.tsx` — custom action
  select + one input per parameter (red * = required, default as placeholder), used by checks, action steps and
  Try it.
- `Settings.tsx` — default username/password, poll interval, **mode** (Normal / Expert / Developer; developer is
  expert mode plus mock devices; `AppConfig.expertMode` and `AppConfig.developerMode`; a new install starts in
  normal mode, a config.json saved before the setting existed loads as expert), verbose
  mode, **fast SSH ciphers** (`AppConfig.fastSshCiphers`, default on: prefer AES-GCM then AES-CTR for shells and
  transfers; still encrypted), **web server** (`AppConfig.webServer` / `webPort`, default off / 8787) with the
  running URLs, custom buttons. **Programs, checks and actions**: Export… writes
  the catalog JSON (`catalog:export`, same shape as `corral-catalog.json`); Import… opens a JSON file (`catalog:read`)
  and `ImportCatalogDialog` lets you tick all or some programs, checks and actions (custom actions listed with
  actions). Selecting a program also selects the checks and actions it needs. Items already stored (same id) stay
  as they are; a new item whose name is taken is renamed. Merge is `mergeImport` in `catalogIo.ts`, then `saveConfig`.
  With developer mode saved on, a **Mock devices** section starts/stops mock devices inside the app (IPC
  `mocks:*`, `startMocks` imported from `scripts/mock-jetsons.cjs`, always spread on 127.0.0.N, 1–30), adds the
 running ones as devices (user `nvidia`, own password, optional program) and removes devices on 127.x.x.x.
 Turning developer mode off or quitting stops them; while it is off the devices on 127.x.x.x (`isMockHost` in
 `naming.ts`) stay in config.json but are hidden (see App). A busy port gives "Port N
 is in use by another program" (on the owner's PC a WPS Office service holds 2201, so use another port there).
 Each mock's home has sample files (`models/`, `logs/`, `README.txt`, `.bashrc`) for the file browser.
- `UsageHistory.tsx` — History tab of the check and action dialogs ("Last used on each device", including
  "Never" rows for devices whose program has it, and the last 10 runs; refreshes live) + `DialogTabs` (Edit / History).
- `RunParamsDialog.tsx` — compact (`.modal.compact`, 560 px) dialog asking for action parameter values before a run.
- `Fab.tsx` — the round + button (SVG icon, centred with grid; a text "+" sat off-centre).
- `Modal.tsx` — shared dialog shell (Escape closes the topmost visible dialog only, so dialogs can nest and a
  dialog left open in a hidden device tab doesn't react; backdrop click closes; optional `head` at the right of
  the title; `onSave` = Ctrl+S). The check, action, custom action, program and device dialogs implement it as
  `save(keepOpen)`: `original` / `initial` are state, so after a kept-open save they point at the saved item.
  Outside-click handlers inside modals must listen in the **capture phase** because Modal stops mousedown propagation.
- `styles.css` — all styling (dark theme). Design tokens are CSS variables in `:root`; use them rather than raw
 values: surfaces `--bg` < `--panel` < `--panel-2` < `--hover`, `--border` / `--border-strong`, text `--text` /
 `--muted` / `--faint`, `--accent` (NVIDIA green; primary buttons are green with dark `--on-accent` text, disabled
 ones turn neutral grey), states `--ok` / `--warn` / `--crit`, fonts `--font` (Segoe UI Variable Text, falls back
 to Segoe UI), `--font-display` (titles), `--font-mono` (Cascadia Mono, also in Monaco and the terminal), sizes
 `--fs-xs` 11 / `--fs-sm` 12 / `--fs` 14 / `--fs-lg` 16 / `--fs-xl` 20, `--page-pad` 24 px, `--control-h` 32 px
 (buttons, inputs, selects), `--radius` / `--radius-lg`. `color-scheme: dark` + `accent-color` give dark native
 scrollbars, selects and green checkboxes. Every home page starts with a sticky `.settings-bar` title row (h2);
 section headings inside dialogs and the device side panel are small uppercase muted labels. Danger buttons
 are outlined grey with red text, red only on hover. The terminal has its own ANSI palette in `Terminal.tsx`.

## Data model (summary; see `types.ts`)

- `Program { id, name, checkIds[], actionIds[] }` — order of `actionIds` is the button order.
- `Check = CoreCheck | CheckGroup`. A check of its own may have `fixActionId` (an action or custom action, "Fix
 with" in its dialog): a failed check shows a Fix (wrench icon) button on the device screen (`CheckList` `fixFor`, runs it like
 an action button) and in campaign cells. `withoutAction` / `withoutFunction` (`withoutFix`) and `consistent()`
 drop it when the action goes; `actionUsers().fixes` / `functionUsers().checks` list such checks. Checks, actions
 and custom actions may be marked `common`: they appear on every device's sidebar (`deviceChecks` /
 `deviceActions`), even with no program. A device with no program gets a "Select a program…" control in its side
 panel.
  - `CoreCheck { kind:'core', type:'checksum'|'fileCount'|'fileSize', path, sudo?, ... }`
    - checksum: `algorithm` cksum (default, one CRC number) | md5 | sha256, `expectedHash`. Works on a file or a
      directory (directory = combined hash over sorted file list).
    - fileCount: `pattern`, `recursive`, `operator` eq|gte|lte, `expectedCount`.
    - fileSize: `expectedSize` + `sizeUnit`, `operator`; on a file checks its size, on a directory checks that
      every matching file satisfies it (fails on empty dir; names an offending file).
    - function: `functionId`, `args: Record<string,string>` (empty = parameter default); `path` is `''`.
  - script ("Custom check"): `code`, an async function body; `params?: ActionParam[]` are variables whose value is
    their `default` (set in the check: Name / Value table, `CheckParams`; the Test tab can try other values);
    `path` is `''`. Judged strictly
    (`judgeStrict` in `functions.ts`): `true` / `{pass:true}` pass, `false` / `{pass:false, message}` / a throw
    fail, anything else (text, nothing) is an error "Return true or false". Runs through
    `FunctionRunner.runCode` with the 120 s limit; tested with `testFunction(..., strict=true)`.
  - `CheckGroup { kind:'group', items: (CoreCheck | {kind:'ref', checkId})[] }` — passes only if all pass.
- `JsFunction { id, name, description?, params?: ActionParam[], code, timeoutSec? }` (a custom action) — `code` is
  an async function body; parameters are local variables holding text. Parameter names must be identifiers, not
  globals or JS reserved words. Its id can be in `Program.actionIds` (a button).
- `Action { id, name, confirm?, params?, steps: ActionStep[] }`.
  - `ActionParam { id, name, label, default?, required? }`. Pressing the action button opens `RunParamsDialog` when
    the action (or an action it calls) has params; that dialog replaces the "Ask first" confirm. `{name}` in
    command, localPath, remotePath and step names is replaced (`fillParams`, only declared names, so shell
    `${VAR}` / awk `{print}` stay). Values are inserted raw into commands (quote them yourself). Names: identifiers,
    not `device`/`date` (those are built in for local paths). A local path starting with `{` skips the absolute-path
    check at save time. The values are kept on `ActionRun.params` and in history. The dialog remembers the last
    values per action for the session.
- `ActionStep` =
  - `{kind:'do', type:'upload'|'command'|'download', localPath?, remotePath?, command?, sudo?, timeoutSec?}`
    (command passes only on exit code 0; local paths must be absolute Windows paths; `{device}` and `{date}`
    placeholders in local paths),
  - `{kind:'check', checkId}`,
  - `{kind:'call', actionId}` (nested action, loops prevented),
  - `{kind:'fn', name, functionId, args, timeoutSec?}` (limit: step's, else the custom action's, else 120 s;
    `{actionParam}` works in args; label = step name, else the custom action's name).

## Data files (important when moving PCs)

| File | Location | In git? | Contents |
|---|---|---|---|
| `corral-catalog.json` | project root (dev) / next to the exe | **No (git-ignored)** | `{format:'corral/catalog', version:2, programs, checks, actions, functions}` (older files say `jetson-manager/checks`; the format isn't checked on read) |
| `config.json` | `%APPDATA%\corral\` | No | devices, settings, custom buttons |
| `vault.json` | `%APPDATA%\corral\` | No | encrypted passwords (master password needed) |
| `known_hosts.json` | `%APPDATA%\corral\` | No | pinned SSH host keys |
| `history.json` | `%APPDATA%\corral\` | No | check/action run history (an unreadable file is renamed `.bad-*`) |
| `campaigns.json` | `%APPDATA%\corral\` | No | campaigns and their tables (rows, columns, typed text, last result per cell) |

To keep everything on a new PC, copy `corral-catalog.json` into the project root and the whole
`%APPDATA%\corral` folder to the same place on the new PC (old `jetson-checks.json` / `%APPDATA%\jetson-manager`
are migrated automatically on first start). The vault works on any PC with the same master
password.

## Testing method (used for every feature)

1. First make sure the owner isn't running Corral (`npm run dev` in an IDE terminal, or the installed app): an
 instance started while the catalog is moved aside sees no checks or actions and prunes the real `history.json`
 to empty (happened once, Dec 2026). Never kill all `electron` processes blindly; stop only the test's own.
 **Copy** (not just hash) `corral-catalog.json`, `jetson-checks.json` and `%APPDATA%\corral\*.json` to
 `%TEMP%\jm-backup\`, save SHA-256 hashes of them and of `%APPDATA%\jetson-manager\*.json`. Don't move the
 catalogs: the test hooks below point the catalog at the test folder too.
2. Start mocks: `node scripts/mock-jetsons.cjs 2 2301 nvidia spread` (127.0.0.1 and .2, port 2301; seed devices
 with `auth: 'custom'` and their own password). They accept password `nvidia`, fake status/check
   output (mock #2 has 9 instead of 12 `.bin` files and one 1000-byte file; mock #3 has modified checksums; paths
   containing `missing` don't exist), serve SFTP sandboxed in `%TEMP%\mock-jetson-N`, and any exec command
   containing `mock-fail` exits 1. The exact commands behind a function's `device.readFile` / `writeFile` /
   `exists` work on the same sandbox (`~` = `/home/nvidia`), also under sudo.
   With the vault created by the test, call `contents.once('did-finish-load', …)` again before `reload()`: the
   hook in `index.ts` fires once only. `executeJavaScript` must not return a function (end such code with `; 0`),
   and a wait helper must await promises (`Promise.resolve(cond).then(Boolean)`).
3. Write a temporary `src/main/selftest.ts` that drives the UI with `webContents.executeJavaScript` (set input
   values via the native value setter + `input` event, click buttons by text) and saves screenshots with
   `capturePage()` to `%TEMP%\jm-*.png`. Temporarily add to `src/main/index.ts`:
   - after the `preload-error` line:
     `if (process.env.JM_SELFTEST) contents.once('did-finish-load', () => void import('./selftest').then((m) => m.runSelfTest(contents)))`
   - instead of the `useDataDir()` line (so the test never touches `%APPDATA%`):
     `if (process.env.JM_SELFTEST_DIR) app.setPath('userData', process.env.JM_SELFTEST_DIR); else useDataDir()`
   - and as the first line of `checksFilePath()` in `paths.ts`:
     `if (process.env.JM_SELFTEST_DIR) return path.join(process.env.JM_SELFTEST_DIR, CATALOG_FILE)`
   A screenshot's 1 px nudge is a resize, which closes open menus: capture menus without it.
   To find the open dialog use `getClientRects().length`, not `offsetParent` (null for the fixed `.modal`), or
   inputs get typed into the page behind it. `clipboard.readText()` is async in this Electron. Files a test
   writes into the mocks' homes (`%TEMP%\mock-jetson-N`) show up in the owner's in-app mocks: delete them after.
   `capturePage()` can return blank or stale frames when the window is covered: call `win.setAlwaysOnTop(true)`
   at the start and nudge the content size by 1 px before each capture (and retry on `UnknownVizError`).
   When the PC is locked the window produces no frames, so xterm never redraws its DOM: before reading terminal
   text, nudge the size and call `capturePage()` to force a frame. Synthetic keystrokes don't reach xterm; type
   into the shell with a terminal custom button (e.g. "Open jtop") instead.
   To type into Monaco use `contents.sendInputEvent` (a real mouseDown/mouseUp on `.view-lines` to focus, then
   `char` events; keyDown/keyUp for Enter, End, Escape); read its text from `.view-lines`.
4. Run: `$env:JM_SELFTEST='1'; $env:JM_SELFTEST_DIR="$env:TEMP\jm-selftest-data"; npm run dev`, or
   `npx electron-vite preview` to test the production build loaded from `file://` (needed for anything with workers).
   Build first (`npx electron-vite build`), then `npx electron-vite preview --skipBuild`.
5. Afterwards: kill the test's processes (electron whose command line contains the project path, and the mocks),
 delete `selftest.ts` and undo the three hook lines, delete temp data, verify hashes match. Keep the screenshots (reports embed them).

## History

- `4412612` Initial Electron app (vault, devices, terminal, status).
- `6766e7b` Programs and composable checks.
- `caee153` Device dialog, dialog-based checks/programs, port-only status, verbose mode, dashboard cards.
- Uncommitted at the time of writing (all tested, type-check clean, installers built):
  - Single-number cksum; checksum on directories; new **fileSize** core check.
  - **Actions** feature (Actions page, program actions, action buttons + live run panel on the device screen,
    SFTP upload/download, mock SFTP).
  - Full-screen add/edit dialogs.
  - History, action parameters, device tabs, **Functions** (Dec 2026; 47-point selftest with mocks passed).
  - Functions tab removed: they are **custom actions** on the Actions page and can be program buttons; Monaco
    editors; dialog full-screen toggle (Dec 2026; 36-point selftest on the production build passed).
  - Custom action dialog split into General / Code / Test / History tabs; reference moved to a help dialog
    (Dec 2026; 28-point selftest on the production build passed).
  - **Custom checks**: a check type with its own JavaScript returning true / false (Dec 2026; 28-point selftest
    on the production build passed).
  - Custom check parameters; developer mode with in-app mock Jetsons (Dec 2026; 31-point selftest passed).
 - Own title bar with device tabs as the first level, sidebar menu on the home tab, app icon (Dec 2026; 27-point
 selftest on the production build passed). Committed as `a6fe596`.
 - Device screen file browser + side bar toggles; leaving developer mode removes mock devices (Dec 2026;
 39-point selftest, the 2 misses were test expectations of "KB" instead of "KiB").
 - File browser: multi-select (Ctrl / Shift), rename (F2 / menu), drag out to Explorer, preview dialog for text
 and images with large-file warnings, hidden-files icon that changes (Dec 2026; 38-point selftest on the
 production build passed; the real OS drag was simulated by recording `startDrag`).
 - Dashboard filter remembered, files toolbar Download, unknown-type viewer choice, text editing with save,
 more text extensions, non-selectable text, Ctrl+S save-and-stay in dialogs, expert / normal mode with
 inspect-to-edit on the device screen, resizable device side bars (Dec 2026; 46-point selftest on the
 production build passed). Committed as `9ef2ed2`.
 - Renamed to **Corral** (targets Ubuntu machines in general): app/installer names, appId `com.corral.app`, UI
 says "device", data moved to `%APPDATA%\corral` + `corral-catalog.json` with a one-time copy from the old names
 (verified on the owner's real data: originals unchanged, copies identical).
 - Device screen action / command buttons redesigned as rows; Test tab for actions and for checks of every type
 (Dec 2026; 34-point selftest on the production build passed).
 - **Campaigns** page (normal mode only): a table of devices × checks / actions, run per cell, row, column or all
 (Dec 2026; 37-point selftest on the production build passed).
 - Campaigns in both modes with a campaign list instead of a select, several tables per campaign, text columns;
 check fix actions (device screen + campaign cells); master password for expert mode; mock devices hidden
 outside developer mode; right-click copy in the terminal (Dec 2026; 43-point selftest on the production build
 passed).
 - Campaigns listed in the main sidebar; wrench icon for Fix; ↻ redo button on finished campaign cells (finished
 cells no longer run on click); table head button padding (Dec 2026; 28-point selftest on the production build
 passed).
 - Device tabs shrink to fit the title bar; drag a tab out to a new window or onto another Corral window to merge
 (Dec 2026).
 - Common checks/actions (every device); select program from the device side panel when none is set (Dec 2026).
 - Faster file browser (reused SFTP channel) and parallel drag upload/download; terminal Shift+right-click menu
   (copy / find); follow-terminal-directory toggle on the file browser (Dec 2026).
 - Terminal find highlights all matches with a count; word color rules + Ctrl+scroll font zoom; file browser
   delete (Dec 2026).
 - File viewer pop-out: open as a tab in a new window (Dec 2026).
 - Dragging a device or file tab to another window keeps edits: live shell + terminal buffer, file-browser
   folder, open preview drafts, and file-tab snapshots move with the tab (Dec 2026).
 - Detached device-tab shell typing: park/adopt uses an epoch so a Strict Mode remount cannot leave the
   sink as a no-op; OSC7 cwd setup finishes before the session is marked open so its `clear` cannot wipe
   early input or a parked buffer (Dec 2026; selftest on 192.168.130.230 passed).
 - Settings export/import of programs, checks and actions as catalog JSON, with a pick-some import dialog
   (Dec 2026; selftest passed).
 - Devices page rename; empty Checks, Actions and Campaigns pages match the Devices empty state (Dec 2026).
 - Settings Mode is Normal / Expert / Developer; Developer is expert mode plus mock devices, and the separate
   developer-mode checkbox is gone (Dec 2026; 45-point selftest passed).
 - Settings web server: host the same Corral UI on a custom port so Chrome can unlock with the master password
   and control devices (Dec 2026; desktop selftest + Chrome device control on a mock passed).
 - Closing the main window hides Corral to the tray; Quit in the tray menu exits (Dec 2026).
 - Chrome Lock works; Settings is hidden in the browser; Chrome's context menu is disabled; a device tab can be
   duplicated in the same window from its right-click menu (Dec 2026).
 - Chrome file browser: folder download as zip, drag a file or folder to a chosen place, drop a folder with its
   contents (Dec 2026; Chrome on a mock passed).
 - Chrome tab icon (favicon) for the hosted UI (Dec 2026).
 - Empty Programs page matches the Devices / Checks / Actions empty state (Dec 2026).

## Open items / ideas not done yet

- "Run as root" upload/download tested on a real Ubuntu device (Dec 2026, 110-point full test): works. Owner chose
 to leave as is: files uploaded as root keep the login user's owner (`cp -a` preserves it), and a file the login
 user can't reach reports "Path not found" rather than a permission hint.
- `~/` in check paths and upload/download device paths always means the login user's home, also with "Run as root"
 (`execAsRoot` passes it as `JM_HOME`; `quotePath` uses `${JM_HOME:-$HOME}`). The user's own "Run command" text
 is untouched, so `~` there is still root's home under sudo.
- Stop cannot interrupt a running command; it ends at its time limit. (A running function is ended at once, but a
  command it started keeps running on the device until its own limit.)
- Custom buttons from Settings still exist alongside actions (shown as "Commands"); owner may want them removed.
- sshd on devices may log the TCP status probes.
- NSIS uninstall might delete `corral-catalog.json` next to the installed exe — owner was asked about a backup
  strategy, no answer yet.
- Duplicate button and reordering of checks in the list were dropped earlier; could return if asked.
