<!-- AgentSuite:reference:begin -->
Read and follow the shared baseline at `~/GIT/AgentSuite/AGENTS.md` before working here.
If the checkout is elsewhere, locate `AgentSuite/AGENTS.md` beside this repository's main checkout.
The shared `dtp` and `tdtp` definitions, authorization, and installed result apply in every project and worktree; local lane details do not redefine them.
@~/GIT/AgentSuite/AGENTS.md
<!-- AgentSuite:reference:end -->

- Keep screenplay conversion in `src/core`, file operations in `src/main`, and the writing surface in `src/renderer`.
- Use disposable libraries and hidden Electron windows for desktop checks.
- Run `npm run preflight` before merging or releasing. `tests/round-trip.test.mjs` compares everything the app stores after import, save, reopen and export; add every new kind of content to it.
- Regenerate all icon variants from `assets/logo.svg` with MindSuite's `tools/make-app-icons.mjs`. The Windows icon, `assets/icons/windows/icon.ico`, holds every size Windows asks for; draw it with the same tool's `--ico`.
- Updates: `src/main/updater.cjs` (electron-updater, Windows and macOS, never in development or test sessions) reads `build/app-update.yml` from the app's resources. The Mac packager (`tools/package-mac.mjs`) and electron-builder (`build` in `package.json`) both ship it, with `electron-updater` as a runtime dependency; keep it out of `devDependencies`.
- Windows: `npm run package:win` / `npm run release:win` build the unsigned per-user NSIS installer `KinoMind-<version>-win-x64-setup.exe` and `latest.yml` on the Windows PC; `tools/release-win.mjs --upload vX.Y.Z` attaches them to the tag's release. Mac: `release:mac` also writes `dist/latest-mac.yml`. Do not add a GitHub Actions workflow. Uninstalling must keep user data (`deleteAppDataOnUninstall: false`). Test installs use `--test-name <Name>` and a disposable `KINO_MIND_TEST_ROOT`.

