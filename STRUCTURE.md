# Project structure

A map of the repository: what each folder and file is for, and how the parts talk to each other. For the design
rules, the data model and the testing method see [AGENTS.md](AGENTS.md); for using and building the app see
[README.md](README.md).

## Top level

```
jetson-manager/                 (repo folder keeps the app's old name)
├── src/
│   ├── main/                   Electron main process: SSH, vault, files on disk, all runners
│   ├── preload/                the bridge: exposes window.api to the renderer
│   ├── renderer/               the UI (React)
│   └── shared/                 types and pure helpers used by both sides
├── scripts/                    icon generator and the mock devices
├── build/                      app icon (used by electron-builder and the dev window)
├── AGENTS.md                   handoff notes for developers and AI agents
├── README.md                   what the app is, install, develop
├── STRUCTURE.md                this file
├── package.json                scripts and dependencies
├── electron.vite.config.ts     build config (main / preload / renderer, React plugin)
├── electron-builder.yml        Windows installers: NSIS setup + portable exe
└── tsconfig.json               TypeScript settings (type-check only; Vite does the build)
```

Not in git: `node_modules/`, `out/` (build output), `release/` (installers), and the owner's data:
`corral-catalog.json`, `jetson-checks.json`, `creds-for-test.txt`.

## How the parts connect

```
 renderer (React UI)                 preload                    main process
 ───────────────────                 ───────                    ────────────
 App.tsx, pages, dialogs   ──►  window.api.*()  ──invoke──►  ipcMain.handle('…')  in index.ts
                           ◄──  api.on*(cb)     ◄──send────  webContents.send('…:update')
                                                                  │
                                                                  ├─ DeviceManager (devices.ts) ── ssh2 ──► devices
                                                                  ├─ CheckRunner / ActionRunner / CampaignRunner
                                                                  ├─ FunctionRunner (worker thread, custom actions)
                                                                  └─ config / vault / history / known hosts (JSON files)
```

- The renderer has no Node access (context isolation). Everything goes through `window.api`, whose type is
  `AppApi` in `src/shared/types.ts`. Adding a feature that needs the main process means touching four places:
  `AppApi` (types.ts), the preload mapping, an `ipcMain.handle` in `main/index.ts`, and the code doing the work.
  Chrome uses the same handlers: `web.ts` serves the UI and `/api/ws`, and `webApi.ts` implements `window.api`.
- Live updates (device status, check results, action runs, campaign cells, history, shell output) are events
  the renderer subscribes to with `api.on…`.
- `src/shared` has no Electron or Node imports, so both sides can use it.

## `src/main/` — main process

| File | Role |
|---|---|
| `index.ts` | Creates windows (own title bar, `titleBarOverlay`; several windows via dragged device tabs), registers every IPC handler, lock / unlock, expert-mode password gate, wires the runners together; broadcasts live updates to every window and Chrome tab. Closing the home window hides it to the tray. |
| `paths.ts` | App name, data folder `%APPDATA%\corral` (with a one-time copy from the old `jetson-manager` folder), location of `corral-catalog.json`. |
| `config.ts` | Loads and saves `config.json` (devices, settings) and the catalog (programs, checks, actions, custom actions); drops dangling references. |
| `vault.ts` | Master-password vault (scrypt + AES-256-GCM) holding the device and default passwords. |
| `knownHosts.ts` | SSH host-key pinning (`known_hosts.json`). |
| `devices.ts` | `DeviceManager`: port-22 status polling, lazy SSH connections, `exec`, interactive shells, SFTP sessions. |
| `shell.ts` | Shell quoting helpers (`shellQuote`, `quotePath` with `~`). |
| `checks.ts` | Builds the shell command for each core check, parses the output, judges pass / fail; `CheckRunner`. |
| `functions.ts` | `FunctionRunner`: runs custom-action JavaScript in a worker thread with `device.run / readFile / writeFile / exists` relayed to SSH. |
| `actions.ts` | `ActionRunner`: runs an action's steps in order (upload, command, download, check, nested action, custom action), with Stop and live updates. |
| `campaigns.ts` | `CampaignRunner`: campaign tables, per-device cell queues, fix-then-recheck, `campaigns.json`. |
| `history.ts` | Last runs per check, action and device (`history.json`). |
| `transfer.ts` | SFTP upload / download with progress, folder listing, file preview reads, writes for the text editor, rename. |
| `web.ts` | Settings web server: same UI in Chrome, master-password cookie, WebSocket RPC, browser upload / download. |
| `ws.ts` | Minimal WebSocket handshake and text frames for the web server. |

## `src/preload/`

| File | Role |
|---|---|
| `index.ts` | Implements `AppApi` with `ipcRenderer.invoke` and event subscriptions; exposed as `window.api`. |

## `src/shared/` — used by both sides

| File | Role |
|---|---|
| `types.ts` | Every data type (devices, checks, actions, custom actions, programs, campaigns, runs, history) and the `AppApi` interface. Start here. |
| `checkTree.ts` | Check helpers: flatten groups to core checks, verdicts, loop detection, who uses a check, labels, normalizing stored data. |
| `actionTree.ts` | Action helpers: flatten nested actions, parameters (`{name}` filling, validation), who uses an action, fix-action cleanup. |
| `functionTree.ts` | Custom-action helpers: signatures, arguments, who uses one, `programActions` (actions + custom actions a program can offer). |
| `naming.ts` | Device name = last byte of the IP; `isMockHost` (127.x.x.x). |
| `rpcJson.ts` | Encode / decode `Uint8Array` for the Chrome WebSocket bridge. |

## `src/renderer/` — the UI

`index.html` loads `src/main.tsx`, which mounts `App`.

### Shell of the app

| File | Role |
|---|---|
| `App.tsx` | Top-level state (config, statuses, check results, action runs, campaigns), home tab with the sidebar, one `DeviceView` per open tab, hides mock devices outside developer mode. |
| `TitleBar.tsx` | Home tab, device tabs (fixed width, shrink when crowded; drag out/in between windows; right-click Duplicate / Close), online / not-online counts; empty space drags the window. |
| `LockScreen.tsx` | Create or unlock the vault. |
| `api.ts` | `api` (= `window.api`), `errorText` for IPC errors, status labels. |
| `webApi.ts` | Chrome `window.api`: login cookie, WebSocket RPC, browser file upload / download; Settings hidden; default context menu off. |
| `styles.css` | All styling; design tokens are CSS variables at the top (`:root`). |
| `icons.tsx` | App icon and the stroke icons (sidebar, files, fix, redo, …). |
| `verbose.tsx` | `<Hint>` and `usePlaceholder()`: help text shown only in verbose mode. |

### Home pages

| File | Role |
|---|---|
| `Dashboard.tsx` | Devices page: device cards with status and check summary, filters, right-click menu, + button. |
| `CampaignsPage.tsx` | A campaign's tables of devices × checks / actions / text, with run, redo and fix buttons. |
| `campaignState.ts` | Campaign list and selection hooks and summaries, shared by `App` (sidebar) and the page. |
| `ProgramsPage.tsx` | Programs list and dialog (checks and actions offered per program). Expert mode. |
| `ChecksPage.tsx` | Checks list and `CheckDialog` (all check types, fix action, Test and History tabs). Expert mode. |
| `ActionsPage.tsx` | Actions and custom actions list, `ActionDialog` (steps, parameters, Test and History tabs). Expert mode. |
| `CustomActionDialog.tsx` | Custom action dialog: General / Code / Test / History tabs, code reference. |
| `Settings.tsx` | Defaults, poll interval, normal / expert / developer mode (asks for the master password), verbose, web server, mock devices, custom buttons. |

### Device tab

| File | Role |
|---|---|
| `DeviceView.tsx` | Device screen: file browser, terminal, side panel (checks, actions, commands, output), resizable side bars. |
| `Terminal.tsx` | xterm.js terminal over the SSH shell; right-click copies. |
| `FileBrowser.tsx` | SFTP browser: multi-select, rename, upload, download, drag to Explorer, type-to-select. |
| `FilePreview.tsx` | File viewer and text editor (Monaco), image preview, large-file warnings. |
| `CheckList.tsx` | The device's checks as a tree with results, edit and fix buttons. |
| `RunView.tsx` | Live view of an action run: steps, output, Stop. |
| `DeviceDialog.tsx` | Add / edit a device. |

### Shared UI pieces

| File | Role |
|---|---|
| `Modal.tsx` | Dialog shell: Escape, full-screen toggle, Ctrl+S, progress line. |
| `Fab.tsx` | The round + button. |
| `CodeEditor.tsx`, `monaco.ts` | Monaco editor, loaded lazily; bash and JavaScript with completion for custom actions. |
| `ParamsEditor.tsx` | Parameter table for actions and custom actions. |
| `FunctionArgs.tsx` | Pick a custom action and fill its arguments. |
| `RunParamsDialog.tsx` | Asks for action parameter values before a run. |
| `TestPanels.tsx` | Test tabs of the check and action dialogs (run an unsaved draft on a device). |
| `UsageHistory.tsx` | History tab (last run per device, recent runs) and `DialogTabs`. |

## `scripts/`

| File | Role |
|---|---|
| `mock-jetsons.cjs` | Fake SSH devices on 127.0.0.x (status, check output, shell, SFTP sandbox in `%TEMP%\mock-jetson-N`); runs from the command line or inside the app in developer mode. |
| `mock-jetsons.d.cts` | Types for importing it from the main process. |
| `make-icon.cjs` | Draws the app icon into `build/icon.ico`, `.png` and `.svg` (run with `npx electron scripts/make-icon.cjs`). |

## Data at runtime (not in the repo)

| File | Where | Contents |
|---|---|---|
| `corral-catalog.json` | next to the exe (project root in dev) | programs, checks, actions, custom actions |
| `config.json` | `%APPDATA%\corral\` | devices and settings |
| `vault.json` | `%APPDATA%\corral\` | encrypted passwords |
| `known_hosts.json` | `%APPDATA%\corral\` | pinned SSH host keys |
| `history.json` | `%APPDATA%\corral\` | run history |
| `campaigns.json` | `%APPDATA%\corral\` | campaigns, tables and results |

## Where to start for common changes

| Change | Files |
|---|---|
| A new check type | `types.ts` (`CoreType`), `checks.ts` (command + judging), `checkTree.ts` (labels, normalizing), `ChecksPage.tsx` (dialog fields) |
| A new action step type | `types.ts` (`ActionStep`), `actions.ts` (running it), `actionTree.ts`, `ActionsPage.tsx` (step editor) |
| Something custom-action code can call | `functions.ts` (worker globals + RPC), `monaco.ts` (completion declarations), the reference in `CustomActionDialog.tsx` |
| A new home page | `App.tsx` (`Page`, `NAV`), `icons.tsx`, a new `…Page.tsx` |
| A new setting | `types.ts` (`AppConfig`), `config.ts` (default, load and save), `Settings.tsx` |
| Anything on the device screen | `DeviceView.tsx` and the component it shows |
| Look and feel | `styles.css` (tokens in `:root`) |
