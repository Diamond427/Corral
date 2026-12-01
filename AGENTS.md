# Jetson Manager — project handoff

Windows desktop app (Electron) for managing up to 30 NVIDIA Jetson devices over SSH. The owner sells Jetsons that
each run one **program** (their product software). A device's program decides which **checks** (verify files on the
device) and **actions** (deploy/maintenance scripts) are offered for it.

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
  - Add/edit dialogs are **full-screen with a 24 px margin** (`.modal` in `styles.css`).
  - **Verbose mode** (Settings) shows instructions, examples and long placeholders; when off, hide them.
    Use `<Hint>` and `usePlaceholder()` from `src/renderer/src/verbose.tsx` for any explanatory text.
  - Dashboard is status-only: device cards show name, program name, one line of check summary, a small red/green
    dot top-right for connection status, and a right-click menu (Edit / Remove). No IP on the card.
  - Device name is always the last byte of its IP address (`src/shared/naming.ts`).
  - Online/offline = a plain TCP connect to port 22. Never SSH-authenticate just to check status.
  - Checks run only on demand (button on the device screen), never automatically.

## Stack and commands

- Electron 45, electron-vite 6 (Vite 8), React 19, TypeScript, `ssh2` (exec, shell, SFTP), xterm.js,
  electron-builder (NSIS setup + portable).
- `npm install` — dependencies (`node_modules/`, `out/`, `release/` are git-ignored).
- `npm run dev` — run with hot reload.
- `npx tsc --noEmit` — type-check (run after every change; must be clean).
- `npm run dist` — builds `release/Jetson Manager-0.1.0-setup.exe` and `...-portable.exe`. If electron-builder
  stalls after writing the setup exe, kill it and run `npx electron-builder --win`.
- `node scripts/mock-jetsons.cjs [count=5] [basePort=2201] [password=nvidia]` — fake Jetsons on 127.0.0.1 for
  testing without hardware (see Testing).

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
  `withoutDangling`, `DEFAULT_COMMAND_TIMEOUT_SEC = 600`.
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
- `knownHosts.ts` — host key pinning (`known_hosts.json`); UI offers "Forget host key" on mismatch.
- `shell.ts` — `shellQuote`, `quotePath` (handles `~`).
- `checks.ts` — builds the shell command for each core check, parses output, judges pass/fail. `runCore` is reused
  by actions.
- `transfer.ts` — SFTP `upload` (file or folder from PC into a remote folder, mkdir -p) and `download` (file or
  folder from device into a local folder), with progress. `sftpPath` turns `~/x` into `x`.
- `actions.ts` — `ActionRunner`: one run per device at a time, steps executed in order, first failure stops the
  chain and marks the rest skipped; Stop takes effect after the current step. Emits `ActionRun` updates
  (`actions:update`). Root uploads/downloads go through `/tmp/jm-upload-*` / `/tmp/jm-download-*` with `cp -a`
  (and `chown -R "$SUDO_USER"` for downloads), cleaned up afterwards.

### `src/renderer/src/`
- `App.tsx` — tabs: Dashboard, Programs, Checks, Actions, Settings; device screen; holds statuses, check results and
  latest action run per device.
- `LockScreen.tsx` — create/unlock vault.
- `Dashboard.tsx` — device cards + FAB + right-click menu. `DeviceDialog.tsx` — add/edit device (IP, program,
  ▸ Advanced: port, username, auth, password/key).
- `DeviceView.tsx` — device screen: terminal (`Terminal.tsx`, xterm) on the left; side panel with Checks
  (Run checks, `CheckList.tsx`), Actions (the program's action buttons + live run panel with step states, output,
  Stop), Commands (custom buttons from Settings + ad-hoc command), Output log.
- `ProgramsPage.tsx` — program list + dialog (name, devices using it, ordered checks list, ordered actions list).
- `ChecksPage.tsx` — check list + `CheckDialog` (type: Checksum / File count / File size / Group of checks;
  "capture expected value" from an online device).
- `ActionsPage.tsx` — action list + `ActionDialog` (name, "Ask first" confirm, ordered steps; add step menu:
  Upload, Run command, Download, Existing check ▸, Existing action ▸).
- `Settings.tsx` — default username/password, poll interval, verbose mode, custom buttons.
- `Modal.tsx` — shared dialog shell (Escape / backdrop click to close). Outside-click handlers inside modals must
  listen in the **capture phase** because Modal stops mousedown propagation.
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
  - `CheckGroup { kind:'group', items: (CoreCheck | {kind:'ref', checkId})[] }` — passes only if all pass.
- `Action { id, name, confirm?, steps: ActionStep[] }`; `ActionStep` =
  - `{kind:'do', type:'upload'|'command'|'download', localPath?, remotePath?, command?, sudo?, timeoutSec?}`
    (command passes only on exit code 0; local paths must be absolute Windows paths; `{device}` and `{date}`
    placeholders in local paths),
  - `{kind:'check', checkId}`,
  - `{kind:'call', actionId}` (nested action, loops prevented).

## Data files (important when moving PCs)

| File | Location | In git? | Contents |
|---|---|---|---|
| `jetson-checks.json` | project root (dev) / next to the exe | **No (git-ignored)** | `{format:'jetson-manager/checks', version:2, programs, checks, actions}` |
| `config.json` | `%APPDATA%\jetson-manager\` | No | devices, settings, custom buttons |
| `vault.json` | `%APPDATA%\jetson-manager\` | No | encrypted passwords (master password needed) |
| `known_hosts.json` | `%APPDATA%\jetson-manager\` | No | pinned SSH host keys |

To keep everything on a new PC, copy `jetson-checks.json` into the project root and the whole
`%APPDATA%\jetson-manager` folder to the same place on the new PC. The vault works on any PC with the same master
password.

## Testing method (used for every feature)

1. Back up `jetson-checks.json` to `%TEMP%\jm-backup\`, save SHA-256 hashes of it and of
   `%APPDATA%\jetson-manager\*.json`, then move `jetson-checks.json` aside.
2. Start mocks: `node scripts/mock-jetsons.cjs 2 2201 nvidia`. They accept password `nvidia`, fake status/check
   output (mock #2 has 9 instead of 12 `.bin` files and one 1000-byte file; mock #3 has modified checksums; paths
   containing `missing` don't exist), serve SFTP sandboxed in `%TEMP%\mock-jetson-N`, and any exec command
   containing `mock-fail` exits 1.
3. Write a temporary `src/main/selftest.ts` that drives the UI with `webContents.executeJavaScript` (set input
   values via the native value setter + `input` event, click buttons by text) and saves screenshots with
   `capturePage()` to `%TEMP%\jm-*.png`. Temporarily add to `src/main/index.ts`:
   - after the `preload-error` line:
     `if (process.env.JM_SELFTEST) contents.once('did-finish-load', () => void import('./selftest').then((m) => m.runSelfTest(contents)))`
   - before `requestSingleInstanceLock`:
     `if (process.env.JM_SELFTEST_DIR) app.setPath('userData', process.env.JM_SELFTEST_DIR)`
4. Run: `$env:JM_SELFTEST='1'; $env:JM_SELFTEST_DIR="$env:TEMP\jm-selftest-data"; npm run dev`.
5. Afterwards: kill the processes, restore `jetson-checks.json`, delete `selftest.ts` and the two hook lines, delete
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

## Open items / ideas not done yet

- "Run as root" upload/download not yet tested against a real Jetson (mock doesn't copy as root).
- Stop cannot interrupt a running command; it ends at its time limit.
- Custom buttons from Settings still exist alongside actions (shown as "Commands"); owner may want them removed.
- sshd on devices may log the TCP status probes.
- NSIS uninstall might delete `jetson-checks.json` next to the installed exe — owner was asked about a backup
  strategy, no answer yet.
- Duplicate button and reordering of checks in the list were dropped earlier; could return if asked.
