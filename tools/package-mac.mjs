import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFile, uncache } from '@electron/asar';
import { sign } from '@electron/osx-sign';
import { hiddenMacExecutable } from './hidden-mac.mjs';
import { packager } from '@electron/packager';
import { _electron as electron } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const electronFiles = join(root, 'node_modules/electron/dist');
const appLicense = join(root, 'LICENSE.txt');
const licenseFiles = [
  appLicense,
  join(root, 'COPYRIGHT.txt'),
  join(root, 'dist/RENDERER-LICENSES.txt'),
  join(root, 'dist/RUNTIME-LICENSES.txt'),
  ...['LICENSE', 'LICENSES.chromium.html'].map(file => join(electronFiles, file)),
];
// electron-updater reads this feed location from the app's resources; it is packaged beside the licenses.
export const updateFeedFile = join(root, 'build/app-update.yml');
// Everything outside these is left out of the app; node_modules stays so the runtime dependencies (electron-updater) ship,
// and the packager prunes the development ones.
export const packagerIgnore = [
  /^\/(?!assets(?:\/|$)|src(?:\/|$)|node_modules(?:\/|$)|package\.json$|LICENSE$)/,
  /^\/assets\/icons\/(?:ios|android|web)(?:\/|$)/,
];
export const macArchitectures = ['arm64', 'x86_64'];
export const macEntitlements = join(root, 'tools/entitlements.mac.plist');
// A slow build volume needs longer cold launches: KINO_MIND_TIMEOUT_SCALE (or INK_MIND_TIMEOUT_SCALE) multiplies every smoke and release timeout.
export const timeoutScale = Math.max(1, Number(process.env.KINO_MIND_TIMEOUT_SCALE ?? process.env.INK_MIND_TIMEOUT_SCALE) || 1);

// Only the distribution ZIP needs a readable copy beside the signed app.
export function addArchiveLicense(archive) {
  execFileSync('/usr/bin/zip', ['-qj', archive, appLicense]);
}

export async function verifyArchiveLicenses(directory) {
  const expected = await readFile(appLicense);
  for (const folder of [directory, join(directory, 'KinoMind.app', 'Contents', 'Resources')]) {
    const file = join(folder, basename(appLicense));
    if (!(await readFile(file)).equals(expected)) throw new Error(`Incorrect KinoMind license in ${file}`);
  }
}

// Check the merged app itself before signing and again after extracting the release ZIP.
export function verifyAppPayload(app) {
  const archive = join(app, 'Contents/Resources/app.asar');
  try {
    const manifest = JSON.parse(extractFile(archive, 'package.json'));
    if (manifest.main !== 'src/main/main.cjs') throw new Error('Unexpected KinoMind entry point.');
    for (const file of [manifest.main, 'src/main/preload.cjs', 'src/main/updater.cjs', 'src/renderer/index.html', 'src/renderer/bundle.js', 'node_modules/electron-updater/package.json']) {
      if (!extractFile(archive, file).length) throw new Error(`Empty app.asar entry: ${file}`);
    }
  } finally {
    uncache(archive);
  }
  if (!/^provider:\s*github\s*$/m.test(readFileSync(join(app, 'Contents/Resources/app-update.yml'), 'utf8'))) throw new Error('The app has no GitHub update feed.');
}

export function verifyUniversalApp(app) {
  verifyAppPayload(app);
  for (const binary of ['MacOS/KinoMind', 'Frameworks/Electron Framework.framework/Electron Framework']) {
    // One at a time: lipo in Xcode 27.3 takes a second architecture for another file.
    for (const architecture of macArchitectures) execFileSync('lipo', [join(app, 'Contents', binary), '-verify_arch', architecture]);
  }
}

export async function packageMac({ out = join(root, 'dist'), identity = '-', keychain } = {}) {
  const release = identity !== '-';
  const [output] = await packager({
    dir: root,
    name: 'KinoMind',
    platform: 'darwin',
    arch: 'universal',
    download: { cacheRoot: process.env.electron_config_cache },
    osxUniversal: { mergeASARs: true },
    out,
    overwrite: true,
    asar: true,
    appBundleId: 'net.mindsuite.scriptmind',
    appCategoryType: 'public.app-category.productivity',
    icon: join(root, 'assets/icons/desktop/icon.icns'),
    extraResource: [...licenseFiles, updateFeedFile],
    ignore: packagerIgnore,
  });
  const app = join(output, 'KinoMind.app');
  verifyUniversalApp(app);
  await sign({
    app, identity, keychain,
    identityValidation: release,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    optionsForFile: () => ({
      entitlements: macEntitlements,
      hardenedRuntime: release,
    }),
  });
  verifyUniversalApp(app);
  for (const file of licenseFiles) {
    const bundled = join(app, 'Contents', 'Resources', basename(file));
    if (!(await readFile(bundled)).equals(await readFile(file))) {
      throw new Error(`The packaged license differs from ${file}`);
    }
  }
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--all-architectures', app], { stdio: 'inherit' });
  return app;
}

export async function smokeMac(app) {
  for (const architecture of macArchitectures) await smokeArchitecture(app, architecture);
}

async function smokeArchitecture(app, architecture) {
  const runtime = await mkdtemp(join(tmpdir(), 'kinomind-package-'));
  const profile = await mkdtemp(join(process.env.KINO_MIND_FIXTURES || tmpdir(), 'kinomind-profile-'));
  let running;
  try {
    running = await electron.launch({
      executablePath: hiddenMacExecutable(join(app, 'Contents/MacOS/KinoMind'), runtime, architecture),
      cwd: profile,
      env: { ...process.env, KINO_MIND_TEST_ROOT: profile, KINO_MIND_TEST_HIDDEN: '1' },
      timeout: 180_000 * timeoutScale,
    });
    const window = await running.firstWindow({ timeout: 15_000 * timeoutScale });
    await window.getByRole('heading', { name: 'The Quiet Hour' }).waitFor({ timeout: 10_000 * timeoutScale });
    await window.getByRole('textbox', { name: 'Screenplay editor' }).waitFor({ timeout: 10_000 * timeoutScale });
    const arch = await running.evaluate(() => process.arch);
    if (arch !== (architecture === 'x86_64' ? 'x64' : 'arm64')) throw new Error(`Unexpected runtime architecture: ${arch}`);
    console.log(`Packaged KinoMind loaded the sample in a hidden ${arch} window.`);
  } finally {
    try { if (running) await running.close(); }
    finally {
      await rm(profile, { recursive: true, force: true });
      await rm(runtime, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await packageMac();
  await smokeMac(app);
  console.log(app);
}
