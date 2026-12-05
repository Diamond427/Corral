# Jetson Manager — project handoff

Windows desktop app (Electron) for managing up to 30 NVIDIA Jetson devices over SSH. The owner sells Jetsons that
each run one **program** (their product software). A device's program decides which **checks** (verify files on the
device) and **actions** (deploy/maintenance scripts) are offered for it. **Custom actions** are the owner's own
JavaScript for anything the built-in types can't do: a program button, a step of an action, or a check. In code and
data they are called *functions* (`JsFunction`, `functions` in the checks file); the UI always says "custom action".

This file is the context for any AI agent or developer continuing the work. Keep it up to date when the design changes.

## How the owner works with the agent

- Requests come as short bullet lists of UI/behaviour changes. Implement them fully, then test end to end (see
  Testing) and report with screenshots.
- **Never push.** Commit only when asked, with a concise message, excluding unrelated files.
- **Never overwrite or delete the owner's data:** `jetson-checks.json` in the project root and
  `%APPDATA%\jetson-manager\*`. Back up and hash them before any test; verify hashes after.
- UI preferences established so far:
  - Lists of items (programs, checks, actions) are read-only rows; **double-click opens an edit dialog**; a
    floating **+ button (FAB)** bottom-right opens the add dialog. No page-level Save/Revert bars; each dialog saves itself.
  - Add/edit dialogs are a fixed **960 × 720 px maximum**, centred, shrinking to keep a 24 px margin in small
    windows (`.modal` in `styles.css`). Every non-compact dialog has a **full screen** toggle (button at the right
    of the title, or double-click the title bar); the choice is remembered in `localStorage` (`jm.dialogFullScreen`).
  - Code is edited in **Monaco** (the VS Code editor, `CodeEditor.tsx`): bash for Run command steps, JavaScript with
    completion for custom actions.
  - Responsive from the minimum window size **800 × 560** up to a maximized 1920 px screen, tested with 100
 devices / checks / actions. No fixed pixel widths for content: long names end in "…" (full text in a tooltip
 where it matters), form columns shrink, the device side panel is `clamp(300px, 30vw, 480px)`, below 960 px the
 sidebar shows icons only, the home tab only the app icon, and the counts drop their labels.
 - No Windows title bar: the app draws its own (`TitleBar.tsx`). Windows keeps its native minimize / maximize /
 close buttons (`titleBarOverlay`, so snap layouts work); the title bar reserves their width with
 `env(titlebar-area-*)`. Empty title bar space drags the window; tabs and buttons are `no-drag`. Dialogs start
 below the title bar (`--titlebar-h`, 38 px, must equal `titleBarOverlay.height` in `index.ts`).
  - **Verbose mode** (Settings) shows instructions, examples and long placeholders; when off, hide them.
    Use `<Hint>` and `usePlaceholder()` from `src/renderer/src/verbose.tsx` for any explanatory text.
  - Dashboard is status-only: device cards show name, program name, one line of check summary, a small red/green
    dot top-right for connection status, and a right-click menu (Edit / Remove). No IP on the card.
 - Device tabs are the first level of the window (Termius-style): the title bar holds a pinned **home tab** (app
 icon + "Jetson Manager"), then one tab per open device (status dot, name, program, ×; middle-click closes),
 then the online / not-online counts. Clicking a card opens its tab; Ctrl+Tab / Ctrl+Shift+Tab cycle through
 home and the devices. Several terminals stay open at once.
 - The menu lives in a left **sidebar shown only on the home tab**: Dashboard, Programs, Checks, Actions at the
 top; Settings and Lock at the bottom. Device tabs get the full window width. The home tab remembers its page.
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
 `icon.svg`; green chip with a terminal prompt, a simplified variant ≤ 32 px). electron-builder uses
 `build/icon.ico`; dev runs set it on the window. Keep `AppIcon` in `icons.tsx` in step if the design changes.
- `npm run dist` — builds `release/Jetson Manager-0.1.0-setup.exe` and `...-portable.exe`. If electron-builder
  stalls after writing the setup exe, kill it and run `npx electron-builder --win`.
- `node scripts/mock-jetsons.cjs [count=5] [basePort=2201] [password=nvidia] [spread]` — fake Jetsons on 127.0.0.1 for
  testing without hardware (see Testing). With `spread`, mock N listens on `127.0.0.N:basePort` so each has its own
  device name (use this when testing many devices). The same code runs inside the app in developer mode (Settings),
  so it must stay bundleable: export `startMocks`, keep the CLI under `require.main === module`, and keep
  `scripts/mock-jetsons.d.cts` in step. Don't run the CLI and the in-app mocks on the same port at once.

## Architecture

Context isolation on. Renderer talks to main only through `window.api` (type `JetsonApi` in `src/shared/types.ts`),
implemented in `src/preload/index.ts` with `ipcRenderer.invoke` / event subscriptions, handled by `ipcMain.handle`
in `src/main/index.ts`.

### `src/shared/` (used by main and renderer)
- `types.ts` — all data types and the `JetsonApi` interface.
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
- `naming.ts` — device name from IP.

### `src/main/`
- `index.ts` — window, IPC handlers, lock/unlock, wiring of `DeviceManager` and `ActionRunner`.
- `vault.ts` — master-password vault: scrypt + AES-256-GCM. Stores device/default passwords. Portable between PCs
  (no DPAPI); the master password is the only key.
- `config.ts` — load/save. Device list and settings go to `%APPDATA%\jetson-manager\config.json`; checks, actions and
  programs go to `jetson-checks.json` (see Data files). `consistent()` drops dangling references.
- `paths.ts` — where `jetson-checks.json` lives: next to the exe (portable: `PORTABLE_EXECUTABLE_DIR`), project root in dev.
- `devices.ts` — `DeviceManager`: TCP status polling of port 22; lazy SSH connections closed after 60 s idle;
  `exec(deviceId, cmd, sudo, timeoutMs)`; interactive shell for the terminal; `withSftp(deviceId, fn)`.
- `history.ts` — `History`: last 10 runs per check and per action plus the latest run per device, saved to
  `history.json` (debounced 1 s, flushed on quit). Recorded by `CheckRunner` when Run checks finishes on an online
  device (every check whose core checks were all measured, so checks inside groups get entries too), and by
  `ActionRunner` when an action ends (pass / fail with "Step N, label: message" / stopped) and for check steps
  (`via` = action name). Actions called inside another action are not recorded separately. Removed checks/actions
  are pruned; removed devices lose their per-Jetson row but stay in recent runs under their old name.
- `knownHosts.ts` — host key pinning (`known_hosts.json`); UI offers "Forget host key" on mismatch.
- `shell.ts` — `shellQuote`, `quotePath` (handles `~`).
- `checks.ts` — builds the shell command for each core check, parses output, judges pass/fail. `runCore(runner,
  deviceId, check)` (runner = `{exec, functions}`) is reused by actions; function checks go to `FunctionRunner`.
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
  folder from device into a local folder), with progress. `sftpPath` turns `~/x` into `x`.
- `actions.ts` — `ActionRunner`: one run per device at a time, steps executed in order, first failure stops the
  chain and marks the rest skipped; Stop takes effect after the current step, except a running function step,
  which is ended at once (run state `stopped`). Function step args get `fillParams`; the step's message is the
  returned value (else "Done in Xs") and its output is the function's log. Emits `ActionRun` updates
  (`actions:update`). Root uploads/downloads go through `/tmp/jm-upload-*` / `/tmp/jm-download-*` with `cp -a`
  (and `chown -R "$SUDO_USER"` for downloads), cleaned up afterwards.

### `src/renderer/src/`
- `App.tsx` — `TitleBar` + the home tab (`.home`: sidebar `NAV` + the current `page`) + `.devices`; `tabs` = open
 device ids, `activeTab` = shown device or null for home; holds statuses, check results and latest action run per
 device. Every open device's `DeviceView` stays mounted (inactive ones `hidden`) so its terminal session keeps
 running; tabs close when the device is removed or on Lock. The title bar also shows on the lock screen.
- `TitleBar.tsx` — home tab, device tabs, drag area, counts. `icons.tsx` — the app icon (`AppIcon`, small variant)
 and the sidebar's stroke icons.
- `LockScreen.tsx` — create/unlock vault.
- `Dashboard.tsx` — device cards + FAB + right-click menu. `DeviceDialog.tsx` — add/edit device (IP, program,
  ▸ Advanced: port, username, auth, password/key).
- `DeviceView.tsx` — device screen: terminal (`Terminal.tsx`, xterm) on the left; side panel with Checks
  (Run checks, `CheckList.tsx`), Actions (the program's action buttons + live run panel with step states, output,
  Stop), Commands (custom buttons from Settings + ad-hoc command), Output log. `Terminal` skips fitting while its
  tab is hidden (zero size would shrink the remote shell) and refocuses when the tab becomes active.
- `ProgramsPage.tsx` — program list + dialog (name, devices using it, ordered checks list, ordered actions list).
- `ChecksPage.tsx` — check list + `CheckDialog` (type: Checksum / File count / File size / Custom check /
  Custom action / Group of checks; "capture expected value" from an online device; a custom action check fills
  its name from the custom action when empty). A custom check gets General (name, type, parameters) / Code /
  Test / History tabs; as a group part it gets parameters, a 180 px editor and its own Test row (`ScriptFields`).
  `JsCodeFrame` and `TryIt` (with `strict`) come from `CustomActionDialog.tsx`.
- `ActionsPage.tsx` — list of actions then custom actions (badge "Custom action"); the FAB opens a new
  `ActionDialog` with a **Type** select (Steps / Custom action) that swaps to `CustomActionDialog` keeping the
  name. `ActionDialog`: name, type (new only), "Ask first", parameters, ordered steps; add step menu: Upload, Run
  command (Monaco bash editor), Download, Custom action ▸, Existing check ▸, Existing action ▸. Names are unique
  across actions and custom actions (`nameTaken`).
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
- `Settings.tsx` — default username/password, poll interval, verbose mode, **developer mode**, custom buttons.
  With developer mode saved on, a **Mock Jetsons** section starts/stops mock Jetsons inside the app (IPC
  `mocks:*`, `startMocks` imported from `scripts/mock-jetsons.cjs`, always spread on 127.0.0.N, 1–30), adds the
  running ones as devices (user `nvidia`, own password, optional program) and removes devices on 127.x.x.x.
  Turning developer mode off or quitting stops them.
- `UsageHistory.tsx` — History tab of the check and action dialogs ("Last used on each Jetson", including
  "Never" rows for Jetsons whose program has it, and the last 10 runs; refreshes live) + `DialogTabs` (Edit / History).
- `RunParamsDialog.tsx` — compact (`.modal.compact`, 560 px) dialog asking for action parameter values before a run.
- `Fab.tsx` — the round + button (SVG icon, centred with grid; a text "+" sat off-centre).
- `Modal.tsx` — shared dialog shell (Escape closes the topmost dialog only, so dialogs can nest; backdrop click
  closes; optional `head` at the right of the title).
  Outside-click handlers inside modals must listen in the **capture phase** because Modal stops mousedown propagation.
- `styles.css` — all styling (dark theme, CSS variables at the top).

## Data model (summary; see `types.ts`)

- `Program { id, name, checkIds[], actionIds[] }` — order of `actionIds` is the button order.
- `Check = CoreCheck | CheckGroup`.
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
| `jetson-checks.json` | project root (dev) / next to the exe | **No (git-ignored)** | `{format:'jetson-manager/checks', version:2, programs, checks, actions, functions}` |
| `config.json` | `%APPDATA%\jetson-manager\` | No | devices, settings, custom buttons |
| `vault.json` | `%APPDATA%\jetson-manager\` | No | encrypted passwords (master password needed) |
| `known_hosts.json` | `%APPDATA%\jetson-manager\` | No | pinned SSH host keys |
| `history.json` | `%APPDATA%\jetson-manager\` | No | check/action run history (an unreadable file is renamed `.bad-*`) |

To keep everything on a new PC, copy `jetson-checks.json` into the project root and the whole
`%APPDATA%\jetson-manager` folder to the same place on the new PC. The vault works on any PC with the same master
password.

## Testing method (used for every feature)

1. Back up `jetson-checks.json` to `%TEMP%\jm-backup\`, save SHA-256 hashes of it and of
   `%APPDATA%\jetson-manager\*.json`, then move `jetson-checks.json` aside.
2. Start mocks: `node scripts/mock-jetsons.cjs 2 2201 nvidia`. They accept password `nvidia`, fake status/check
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
   - before `requestSingleInstanceLock`:
     `if (process.env.JM_SELFTEST_DIR) app.setPath('userData', process.env.JM_SELFTEST_DIR)`
   `capturePage()` can return blank or stale frames when the window is covered: call `win.setAlwaysOnTop(true)`
   at the start and nudge the content size by 1 px before each capture (and retry on `UnknownVizError`).
   When the PC is locked the window produces no frames, so xterm never redraws its DOM: before reading terminal
   text, nudge the size and call `capturePage()` to force a frame. Synthetic keystrokes don't reach xterm; type
   into the shell with a terminal custom button (e.g. "Open jtop") instead.
   To type into Monaco use `contents.sendInputEvent` (a real mouseDown/mouseUp on `.view-lines` to focus, then
   `char` events; keyDown/keyUp for Enter, End, Escape); read its text from `.view-lines`.
4. Run: `$env:JM_SELFTEST='1'; $env:JM_SELFTEST_DIR="$env:TEMP\jm-selftest-data"; npm run dev`, or
   `npx electron-vite preview` to test the production build loaded from `file://` (needed for anything with workers).
5. Afterwards: kill the processes, restore `jetson-checks.json` from the hashed backup copy (dev runs write their
 own `jetson-checks.json` into the project root), delete `selftest.ts` and the two hook lines, delete
   temp data, verify hashes match. Keep the screenshots (reports embed them).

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
 selftest on the production build passed).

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
- NSIS uninstall might delete `jetson-checks.json` next to the installed exe — owner was asked about a backup
  strategy, no answer yet.
- Duplicate button and reordering of checks in the list were dropped earlier; could return if asked.
