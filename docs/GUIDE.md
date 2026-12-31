# KinoMind guide

The long version of the [README](../README.md): everything it used to say.

A screenplay writer that is basically just a Fountain file editor. KinoMind is a local-first screenplay editor for Apple silicon and Intel Macs and for 64-bit Windows. Its continuous writing surface has a scene and note outline, an element panel, and a focus mode.

KinoMind was called ScriptMind through 0.5.0.

## Download

- **macOS:** download the signed, notarized universal ZIP, unzip it and move KinoMind to Applications.
- **Windows (64-bit):** run `KinoMind-<version>-win-x64-setup.exe`. It installs for your user only (no administrator), adds a Start menu entry and an uninstall entry in Settings > Apps, and keeps your screenplays when you uninstall. The installer is not code-signed, so Windows SmartScreen may say "Windows protected your PC" on the first run: choose More info, then Run anyway.

[KinoMind releases](https://github.com/chere005/KinoMind/releases/latest)

Installed copies keep themselves current. KinoMind looks for a newer release shortly after it starts and every six hours, downloads it quietly and shows "Update ready: restart". Choose Restart to save and update now, or Later to update the next time you quit. Help > Check for Updates… asks right away, and Help > Check for Updates Automatically turns the background checks off. Development builds, an unzipped copy that is not in Applications, and ad-hoc signed builds never update themselves.

## Writing

Open a screenplay from the project name in the title bar. A first-run sample shows the core element types and how they read in a draft.

- Select an element type in the right panel or the toolbar. Within the editor, Tab and Shift-Tab cycle types. Option-1 through Option-9 and Option-0 select the first ten directly. The last type, Boneyard, is for text you want to keep out of the script.
- Enter advances to the next element. A character cue or parenthetical leads into dialogue. Shift-Enter inserts a line break inside the current element.
- Build a scene from a setting, location, and time of day. The insert panel also adds timestamps and writer’s notes. Edit the title and byline by clicking the paper heading.
- Use Command-F to find text and Command-Shift-F to enter focus mode. Escape closes search or leaves focus mode.

## Files and sharing

Existing ScriptMind installations keep their original library and profile. New Fountain markers and metadata use KinoMind. Existing ScriptMind markers, sidecars and single-file drafts still open. On new installations drafts autosave in `~/Documents/KinoMind/Screenplays`. Each draft has a plain-text `.fountain` file containing the screenplay and its Fountain notes. The matching `.scpm` file contains editor metadata such as element IDs and formatting details. The footer shows when a save has finished and lets you retry it. Workspace preferences live in Application Support.

When an open Fountain file changes in another editor, KinoMind pauses autosave and offers **Reload saved screenplay**. Export a copy first to keep any unsaved edits you made in KinoMind.

Choose **Fountain** to export a standalone screenplay or **KinoMind pair** to export both files together. Keep the pair together and import either file for a complete copy in KinoMind. You can also import standalone Fountain, plain text, and older `.scriptmind` files (the companion's name before 0.4.0, and the earlier single-file drafts). KinoMind converts older library drafts to `.scpm` pairs when you open them and keeps a legacy copy of single-file drafts for recovery.

PDF and Final Draft FDX exports are available in the same dialog. PDF can include a title page, scene numbers, and writer’s notes. When a PDF or Final Draft file cannot hold something, the dialog names it before you export.

The library keeps the previous saved version in `~/Documents/KinoMind/Recovery`. Deleted drafts move to `~/Documents/KinoMind/Recently Deleted` with their files together. Import a deleted draft’s Fountain file to recover it as a new draft.

Importing a Fountain file keeps its whole title page, with every field in its order, and its boneyard (text between `/*` and `*/`). Both are written back when KinoMind saves or exports Fountain. A boneyard never appears in a PDF, a Final Draft file or the counts. A boneyard inside a line moves to the end of that line. Sections, synopses and page breaks appear as notes and stay plain Fountain lines in the file; a page break also starts a new page in the PDF. A file must be UTF-8 text; KinoMind refuses anything else instead of changing its letters.

The `.scpm` file of a screenplay with extra title page fields or a boneyard needs KinoMind newer than 0.10.0; older versions refuse it instead of dropping them.

Inline rich styling, dual dialogue layout, lyrics and page breaks do not have dedicated editing controls. Page counts in the editor are estimates.

## Development

Use Node 22.12 or later. Run `npm ci` and `npx install-electron` once, then `npm start`. Run `npm run preflight` before merging or releasing. Desktop tests open hidden windows and use temporary libraries.

On macOS, `npm run package:mac` creates an ad-hoc-signed universal development app in `dist/KinoMind-darwin-universal`. The packaging checks run on Apple silicon with Rosetta so both architectures can load a sample screenplay.

For a public build, run the preflight and then `npm run release:mac` from a clean committed tree on an Apple Silicon Mac. It runs `npm test` before it builds. Set `KINO_MIND_SIGN_IDENTITY` to select a Developer ID Application certificate and `KINO_MIND_NOTARY_PROFILE` to select a notarytool keychain profile; `ASC_KEY_ID` and `ASC_ISSUER_ID` instead use that App Store Connect key, which also works while the screen is locked. Use `npm run release:mac -- --verify` to check the notarized ZIP and its SHA-256 checksum before publishing them with the matching Git tag.

### Windows installer and updates

On Windows, run `npm ci`, then `npm run package:win` to build `dist/installer/KinoMind-<version>-win-x64-setup.exe`, its `.blockmap`, `.sha256` and `latest.yml` (electron-builder, NSIS, per user). `npm run release:win` runs the configuration check and the unit tests first. `node tools/release-win.mjs --test-name KinoMindInstallTest` builds a throwaway installer with its own product name, app ID and install folder, so it can be installed and uninstalled silently (`/S`) without touching a real KinoMind. The installer puts the shortcut in the Start menu's MindSuite folder and removes an older top-level `KinoMind.lnk`. No GitHub Actions workflow builds or publishes KinoMind; the Windows PC builds the installer.

Updates use electron-updater against this repository's GitHub releases (`build/app-update.yml` is packaged into both apps; `src/main/updater.cjs` is the shared logic). Windows reads `latest.yml` and checks the installer's SHA-512; macOS reads `latest-mac.yml` and the notarized ZIP, which Squirrel.Mac installs only if it is signed by the same Developer ID.

### Publishing a release

1. On the Mac, `npm run release:mac` (see above) leaves `dist/KinoMind-<version>-universal.zip`, its `.sha256` and `dist/latest-mac.yml`. `npm run release:mac -- --verify` checks all three.
2. On the Windows PC, from the same commit, `npm run release:win` builds and checks the installer.
3. Create the draft release for the tag, upload the ZIP, `.sha256` and `latest-mac.yml`, then run `npm run publish:win -- vX.Y.Z` to attach the installer, its `.blockmap`, `.sha256` and `latest.yml` (`latest.yml` goes last). Publish the draft as Latest only when both platforms' files are attached. A release without `latest.yml` or `latest-mac.yml` is simply not offered to that platform.

## Licensing

KinoMind's original code uses the [BSD Zero Clause License](../LICENSE.txt). You can use, change, and redistribute it for any purpose. The ZIP includes the license beside the app. A copy stays in `KinoMind.app/Contents/Resources` with the [copyright notice](../COPYRIGHT.txt) and separate licenses for Electron, Chromium, and the dependencies bundled in the editor and the app (`RENDERER-LICENSES.txt`, `RUNTIME-LICENSES.txt`).
