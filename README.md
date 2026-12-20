<p align="center"><img src="build/icon.png" width="96" alt="Corral icon"></p>

# Corral

A Windows desktop app for managing a fleet of Ubuntu machines (up to about 30, for example NVIDIA Jetsons) over
SSH. Each device runs one **program**, and the program decides which **checks** (verify files on the device) and
**actions** (deploy and maintenance steps) are offered for it.

## Features

- **Devices** page of device cards with live online / offline status (a plain TCP probe of port 22), filtered by
  program or group.
- **Device tabs** in the title bar, several open at once, each with:
  - an SSH terminal (xterm.js; right-click copies the selection),
  - a file browser (SFTP: upload, download, drag out to Explorer, rename, view and edit text files, preview
    images),
  - the program's checks, actions and custom command buttons, with a live run view.
- **Checks**: checksum (cksum / md5 / sha256, on a file or a whole folder), file count, file size, custom checks
  in JavaScript, and groups of checks. A check can have a **fix action** that is offered when it fails.
- **Actions**: ordered steps (upload, run command, download, run a check, call another action, custom action),
  with parameters, "ask first", time limits and Stop.
- **Custom actions**: your own JavaScript, run on the PC with `device.run`, `readFile`, `writeFile` and more.
- **Campaigns**: tables of devices × checks / actions / text notes, run per cell, row, column or all at once,
  with the results kept.
- **History** of the last runs per check, action and device.
- Passwords are kept in a vault encrypted with a master password (scrypt + AES-256-GCM); SSH host keys are pinned.
- **Normal / expert / developer mode**: normal mode only uses programs, checks and actions; expert mode (master
  password required) edits them; developer mode is expert mode plus mock devices.
- **Web server** (Settings): host Corral on a port so Chrome can open the same UI and control devices. Each
  browser asks for the master password. The connection is HTTP (not encrypted); use it on a trusted network.
  The browser copy has no Settings page.
- Closing the window hides Corral to the notification area. Open it again from the tray icon; Quit there exits.

## Install

Run `Corral-<version>-setup.exe`, or start `Corral-<version>-portable.exe` without installing. Nothing else is
needed on the PC. On first start, create a master password; it unlocks the stored device passwords on any PC.

## Develop

Requires [Node.js](https://nodejs.org) (LTS) on Windows.

```powershell
npm install          # dependencies
npm run dev          # run with hot reload
npm run typecheck    # TypeScript check
npm run dist         # build release\Corral-<version>-setup.exe and -portable.exe
```

If electron-builder stalls after writing the setup exe, stop it and run `npx electron-builder --win`.

### Test devices without hardware

```powershell
node scripts/mock-jetsons.cjs 2 2301 nvidia spread
```

starts two fake devices on `127.0.0.1:2301` and `127.0.0.2:2301` (user `nvidia`, password `nvidia`) that answer
the status probe, the checks, a shell and SFTP. The same mocks can be started inside the app: set Mode to Developer
in Settings. Devices on 127.x.x.x are hidden while developer mode is off.

## Data

| File | Where | Contents |
|---|---|---|
| `corral-catalog.json` | next to the exe (project root in dev) | programs, checks, actions, custom actions |
| `config.json` | `%APPDATA%\corral\` | devices and settings |
| `vault.json` | `%APPDATA%\corral\` | encrypted passwords |
| `known_hosts.json` | `%APPDATA%\corral\` | pinned SSH host keys |
| `history.json` | `%APPDATA%\corral\` | run history |
| `campaigns.json` | `%APPDATA%\corral\` | campaigns and their results |

None of these are in git. To move to another PC, copy `corral-catalog.json` next to the exe and the whole
`%APPDATA%\corral` folder to the same place; the vault opens with the same master password. Data from the app's
earlier name (`jetson-checks.json`, `%APPDATA%\jetson-manager`) is copied over automatically on first start.

## Stack

Electron, electron-vite, React, TypeScript, [ssh2](https://github.com/mscdex/ssh2), xterm.js, Monaco,
electron-builder. The main process (`src/main`) owns SSH, the vault and all runners; the renderer (`src/renderer`)
talks to it only through `window.api` (`src/preload`, or `webApi.ts` when the page is opened in Chrome). Types
shared by both are in `src/shared`.

[AGENTS.md](AGENTS.md) has the full design notes, the data model and the testing method.
