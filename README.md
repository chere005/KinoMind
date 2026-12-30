# KinoMind

A screenplay writer that is basically just a Fountain file editor. Local-first, with one continuous page, a scene outline and a focus mode.

![The KinoMind editor: a screenplay page, with its scenes on the left and element types on the right](docs/screenshots/editor.webp)

KinoMind was called ScriptMind through 0.5.0.

## Quick start / Install

Download the [latest release](https://github.com/chere005/KinoMind/releases/latest): the universal ZIP for macOS, or `KinoMind-<version>-win-x64-setup.exe` for Windows. It updates itself.

The Mac app is signed and notarized. The Windows installer is not code signed; if SmartScreen blocks it, choose **More info**, then **Run anyway**.

## Platforms

- macOS (Apple silicon and Intel)
- Windows (64-bit)

## Key features

- Every screenplay element a key away: Tab cycles types, Enter moves to the next one.
- A scene and note outline beside the page, and a focus mode.
- Drafts save by themselves as plain-text `.fountain` files, with recovery copies.
- Import Fountain and plain text, with the whole title page and boneyard kept; export Fountain, PDF and Final Draft FDX.
- No account and no cloud.

## Tech stack

- Electron, with a ProseMirror editor bundled by esbuild.
- The screenplay model in `src/core` is separate from the app shell.
- electron-builder for the Windows installer, electron-updater for updates.
- Tests on Node's test runner and Playwright.

## Building

Needs Node 22.12 or later.

```sh
npm ci
npx install-electron
npm start               # run from source
npm run preflight       # all tests
npm run package:mac     # or package:win
```

Signed releases and publishing are in the [guide](docs/GUIDE.md#development).

## Documentation

- [docs/GUIDE.md](docs/GUIDE.md): writing, files and sharing, updates and releasing in detail.

## Contributing

[BSD Zero Clause License](LICENSE.txt): use, change and redistribute it for any purpose. Third-party notices are in [COPYRIGHT.txt](COPYRIGHT.txt).
