'use strict';
// Updates from KinoMind's public GitHub releases, through electron-updater on Windows and macOS.
//
// Feed: electron-updater reads resources/app-update.yml (build/app-update.yml, copied in by both packagers) and fetches
// latest.yml (Windows, NSIS installer) or latest-mac.yml (macOS, the notarized universal zip) from the latest release.
// Trust: Windows is checked against the sha512 in latest.yml (the installer is not Authenticode-signed); macOS goes through
// Squirrel.Mac, which installs only an app signed by the same Developer ID as the running one. This module adds the rules
// of NoteMind's updater: never an older or equal version, never a pre-release, quiet background checks, a rate-limit back-off.
// Never runs in a development build, a test session, a portable copy without app-update.yml, or a Mac copy that is not an
// installed, Developer ID signed app.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const FIRST_CHECK_MS = 30 * 1000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const STEP_MS = 15 * 60 * 1000; // timers stop while the computer sleeps, so the wait is taken in steps against the clock

/** "1.2.3" or "v1.2.3" as [1, 2, 3]; null for anything else (a pre-release suffix is not a version we offer). */
function parseVersion(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(text ?? '').trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Negative when a is older than b, 0 when equal, positive when newer; null when either is not a version. */
function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index++) if (left[index] !== right[index]) return left[index] - right[index];
  return 0;
}

/** Can this copy replace itself? Only a packaged, installed app that carries its feed, never a dev or test run. */
function updateEligibility({ platform, arch, packaged, testing, hasFeedFile, bundle, developerId }) {
  if (testing) return { ok: false, why: 'Updates are off while testing.' };
  if (!packaged) return { ok: false, why: 'Updates are off in development builds.' };
  if (!hasFeedFile) return { ok: false, why: 'This copy has no update feed; install KinoMind from the installer or the release zip.' };
  if (platform === 'win32') return arch === 'x64' ? { ok: true } : { ok: false, why: 'KinoMind updates itself on 64-bit Windows.' };
  if (platform !== 'darwin') return { ok: false, why: 'KinoMind updates itself on macOS and Windows.' };
  if (typeof bundle !== 'string' || !bundle.endsWith('.app') || bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) {
    return { ok: false, why: 'Move KinoMind to the Applications folder to update it.' };
  }
  if (!developerId) return { ok: false, why: 'Only the Developer ID signed build updates itself.' };
  return { ok: true };
}

function macDeveloperId(bundle) {
  try {
    const read = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=2', bundle], { encoding: 'utf8', timeout: 5000 });
    return /^Authority=Developer ID Application:/m.test(`${read.stderr ?? ''}${read.stdout ?? ''}`);
  } catch { return false; }
}

function readAutomatic(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).automatic !== false; } catch { return true; }
}

const statusOf = error => Number(error?.statusCode ?? error?.status ?? 0);
const isMissingFeed = error => error?.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' || statusOf(error) === 404;
const oneLine = error => String(error?.message ?? error).split('\n')[0].slice(0, 300);

function createUpdater({
  app,
  dialog,
  getWindow = () => null,
  eligibility,
  loadAutoUpdater = () => require('electron-updater').autoUpdater,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  prefsFile = path.join(app.getPath('userData'), 'updates.json'),
  log = () => {},
}) {
  const supported = !!eligibility?.ok;
  const offReason = eligibility?.why || 'Updates are not available.';
  let automatic = readAutomatic(prefsFile);
  let autoUpdater = null;
  let running = null;
  let ready = null;
  let declined = null;
  let timer = null;
  let started = false;
  let disposed = false;
  let backoffUntil = 0;

  const say = options => {
    const window = getWindow();
    return window && !window.isDestroyed() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
  };
  const note = (message, detail) => say({ type: 'info', buttons: ['OK'], defaultId: 0, message, detail });

  function engine() {
    if (autoUpdater) return autoUpdater;
    autoUpdater = loadAutoUpdater();
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true; // "Later" installs when KinoMind next quits
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.logger = { info: text => log(`info ${text}`), warn: text => log(`warn ${text}`), error: text => log(`error ${text}`), debug: () => {} };
    autoUpdater.on?.('error', error => log(`error ${oneLine(error)}`));
    return autoUpdater;
  }

  function install() {
    try {
      engine().quitAndInstall(false, true); // KinoMind's own quit handling saves the open screenplay first
      return true;
    } catch (error) {
      log(`install failed: ${oneLine(error)}`);
      void say({ type: 'warning', buttons: ['OK'], defaultId: 0, message: 'KinoMind could not install the update.', detail: oneLine(error) });
      return false;
    }
  }

  async function offerRestart() {
    if (!ready) return;
    declined = ready.version;
    const answer = await say({
      type: 'info',
      buttons: ['Restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
      message: `Update ready: KinoMind ${ready.version}`,
      detail: 'Restart to finish updating. Your screenplay is saved first. Choose Later and it installs when you next quit KinoMind.',
    });
    if (answer.response === 0) install();
  }

  function limited(error, manual) {
    backoffUntil = now() + 60 * 60 * 1000;
    log(`rate limited (${statusOf(error)}); not asking again until ${new Date(backoffUntil).toISOString()}`);
    const result = { status: 'rate-limited', retryAt: backoffUntil };
    return manual
      ? note('GitHub is limiting update checks right now.', `KinoMind will ask again after ${new Date(backoffUntil).toLocaleTimeString()}.`).then(() => result)
      : result;
  }

  async function run(manual) {
    if (ready) {
      if (manual || declined !== ready.version) await offerRestart();
      return { status: 'ready', version: ready.version };
    }
    if (now() < backoffUntil) {
      if (manual) await note('GitHub is limiting update checks right now.', `KinoMind will not ask again until ${new Date(backoffUntil).toLocaleTimeString()}.`);
      return { status: 'rate-limited', retryAt: backoffUntil };
    }
    let result;
    try {
      result = await engine().checkForUpdates();
    } catch (error) {
      if (statusOf(error) === 403 || statusOf(error) === 429) return limited(error, manual);
      if (isMissingFeed(error)) result = null; // a release without files for this platform is simply not an update for us
      else {
        log(`check failed: ${oneLine(error)}`);
        if (manual) await note('KinoMind could not check for updates.', oneLine(error));
        return { status: 'error', message: oneLine(error) };
      }
    }
    const offered = result?.updateInfo?.version;
    const newer = parseVersion(offered) ? compareVersions(offered, app.getVersion()) : null;
    if (!(newer > 0)) {
      if (manual) await note('KinoMind is up to date.', `Version ${app.getVersion()}`);
      return { status: 'current' };
    }
    log(`downloading ${offered}`);
    if (manual) void note(`KinoMind ${offered} is available.`, 'It downloads in the background and you are asked to restart when it is ready.');
    try {
      await engine().downloadUpdate();
      ready = { version: offered };
      log(`downloaded ${offered}`);
      if (!disposed) await offerRestart();
      return { status: 'ready', version: offered };
    } catch (error) {
      if (statusOf(error) === 403 || statusOf(error) === 429) return limited(error, manual);
      log(`download failed: ${oneLine(error)}`);
      if (manual) await note('KinoMind could not download the update.', oneLine(error));
      return { status: 'error', message: oneLine(error) };
    }
  }

  /** One check at a time; a second request while one runs gets the same answer. */
  function check({ manual = false } = {}) {
    if (!supported) {
      if (manual) void note('Updates are off for this copy.', offReason);
      return Promise.resolve({ status: 'unsupported' });
    }
    if (running) return running;
    running = run(manual).finally(() => { running = null; });
    return running;
  }

  function schedule(delay) {
    clearTimer(timer);
    timer = null;
    if (disposed || !automatic || !supported) return;
    const due = now() + Math.max(delay, backoffUntil - now());
    const wait = () => {
      timer = setTimer(() => {
        timer = null;
        if (now() < due) wait();
        else void check().finally(() => schedule(CHECK_EVERY_MS));
      }, Math.min(due - now(), STEP_MS));
      timer.unref?.();
    };
    wait();
  }

  function start() {
    if (started) return;
    started = true;
    schedule(FIRST_CHECK_MS);
  }

  function setAutomatic(value) {
    automatic = !!value;
    try {
      fs.mkdirSync(path.dirname(prefsFile), { recursive: true });
      const temp = `${prefsFile}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ automatic }) + '\n');
      fs.renameSync(temp, prefsFile);
    } catch (error) {
      log(`could not save the update setting: ${oneLine(error)}`);
    }
    if (started) schedule(FIRST_CHECK_MS);
  }

  function dispose() {
    disposed = true;
    clearTimer(timer);
    timer = null;
  }

  return { check, start, setAutomatic, dispose, isAutomatic: () => automatic, isSupported: () => supported };
}

module.exports = { createUpdater, updateEligibility, macDeveloperId, parseVersion, compareVersions, FIRST_CHECK_MS, CHECK_EVERY_MS };
