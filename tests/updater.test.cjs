'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createUpdater, updateEligibility, parseVersion, compareVersions } = require('../src/main/updater.cjs');

const ok = { ok: true };
function setup({ eligibility = ok, version = '0.6.0', checkResult = { updateInfo: { version: '0.7.0' } }, checkError, downloadError, answer = 0 } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kinomind-updater-'));
  const calls = { check: 0, download: 0, install: [], dialogs: [] };
  const engine = {
    on() {},
    checkForUpdates: async () => { calls.check++; if (checkError) throw checkError; return checkResult; },
    downloadUpdate: async () => { calls.download++; if (downloadError) throw downloadError; },
    quitAndInstall: (...args) => calls.install.push(args),
  };
  const timers = [], clock = { time: Date.now() };
  const updater = createUpdater({
    app: { getVersion: () => version, getPath: () => directory },
    dialog: { showMessageBox: async options => { calls.dialogs.push(options); return { response: answer }; } },
    eligibility, loadAutoUpdater: () => engine,
    setTimer: (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; },
    clearTimer: timer => { if (timer) timer.cleared = true; },
    prefsFile: path.join(directory, 'updates.json'), now: () => clock.time,
  });
  return { updater, calls, engine, timers, clock, directory, done: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

test('versions compare numerically and pre-releases are not versions', () => {
  assert.deepEqual(parseVersion('v1.2.3'), [1, 2, 3]);
  assert.equal(parseVersion('1.2.3-beta.1'), null);
  assert.ok(compareVersions('0.10.0', '0.9.0') > 0);
  assert.equal(compareVersions('0.6.0', '0.6.0'), 0);
  assert.equal(compareVersions('x', '0.6.0'), null);
});

test('only a packaged, installed copy that carries its feed may update', () => {
  const base = { platform: 'win32', arch: 'x64', packaged: true, testing: false, hasFeedFile: true };
  assert.equal(updateEligibility(base).ok, true);
  assert.equal(updateEligibility({ ...base, packaged: false }).ok, false);
  assert.equal(updateEligibility({ ...base, testing: true }).ok, false);
  assert.equal(updateEligibility({ ...base, hasFeedFile: false }).ok, false);
  assert.equal(updateEligibility({ ...base, arch: 'arm64' }).ok, false);
  assert.equal(updateEligibility({ ...base, platform: 'linux' }).ok, false);
  const mac = { ...base, platform: 'darwin', arch: 'arm64', bundle: '/Applications/KinoMind.app', developerId: true };
  assert.equal(updateEligibility(mac).ok, true);
  assert.equal(updateEligibility({ ...mac, bundle: '/Volumes/KinoMind/KinoMind.app' }).ok, false);
  assert.equal(updateEligibility({ ...mac, bundle: '/private/var/AppTranslocation/x/d/KinoMind.app' }).ok, false);
  assert.equal(updateEligibility({ ...mac, developerId: false }).ok, false);
});

test('an unsupported copy never touches the network and says why when asked by hand', async t => {
  const s = setup({ eligibility: { ok: false, why: 'Updates are off in development builds.' } });
  t.after(s.done);
  s.updater.start();
  assert.equal(s.timers.length, 0);
  assert.deepEqual(await s.updater.check(), { status: 'unsupported' });
  assert.equal(s.calls.dialogs.length, 0);
  await s.updater.check({ manual: true });
  assert.equal(s.calls.check, 0);
  assert.match(s.calls.dialogs[0].detail, /development builds/);
});

test('a newer release downloads quietly, then asks to restart, and Restart installs', async t => {
  const s = setup();
  t.after(s.done);
  assert.deepEqual(await s.updater.check(), { status: 'ready', version: '0.7.0' });
  assert.equal(s.calls.download, 1);
  assert.equal(s.calls.dialogs.length, 1);
  assert.match(s.calls.dialogs[0].message, /Update ready: KinoMind 0\.7\.0/);
  assert.deepEqual(s.calls.dialogs[0].buttons, ['Restart', 'Later']);
  assert.deepEqual(s.calls.install, [[false, true]]);
});

test('Later keeps the update for the next quit and does not ask again on the schedule', async t => {
  const s = setup({ answer: 1 });
  t.after(s.done);
  await s.updater.check();
  assert.equal(s.calls.install.length, 0);
  await s.updater.check();
  assert.equal(s.calls.dialogs.length, 1);
  assert.equal(s.calls.download, 1);
  await s.updater.check({ manual: true });
  assert.equal(s.calls.dialogs.length, 2);
});

test('the same, an older or a pre-release version is not an update', async t => {
  for (const offered of ['0.6.0', '0.5.0', '0.7.0-beta.1', undefined]) {
    const s = setup({ checkResult: { updateInfo: { version: offered } } });
    t.after(s.done);
    assert.deepEqual(await s.updater.check(), { status: 'current' });
    assert.equal(s.calls.download, 0);
  }
});

test('a release without Windows files is quietly not an update; other failures are reported only when asked', async t => {
  const missing = setup({ checkError: Object.assign(Error('latest.yml not found'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }) });
  t.after(missing.done);
  assert.deepEqual(await missing.updater.check(), { status: 'current' });
  const broken = setup({ checkError: Error('offline') });
  t.after(broken.done);
  assert.equal((await broken.updater.check()).status, 'error');
  assert.equal(broken.calls.dialogs.length, 0);
  await broken.updater.check({ manual: true });
  assert.match(broken.calls.dialogs[0].message, /could not check/);
});

test('GitHub rate limiting backs off for an hour', async t => {
  const s = setup({ checkError: Object.assign(Error('rate limit'), { statusCode: 403 }) });
  t.after(s.done);
  assert.equal((await s.updater.check()).status, 'rate-limited');
  assert.equal((await s.updater.check()).status, 'rate-limited');
  assert.equal(s.calls.check, 1);
});

test('the next automatic check is six hours away by the clock, even if the computer slept', async t => {
  const s = setup({ checkResult: { updateInfo: { version: '0.6.0' } } });
  t.after(s.done);
  const step = async (index, ms) => { s.clock.time += ms; s.timers[index].fn(); for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  s.updater.start();
  await step(0, 30_000);
  assert.equal(s.calls.check, 1);
  assert.equal(s.timers[1].ms, 15 * 60 * 1000);
  await step(1, 6 * 60 * 60 * 1000 - 1);
  assert.equal(s.calls.check, 1, 'not due yet');
  await step(2, 1);
  assert.equal(s.calls.check, 2);
});

test('the first automatic check is delayed, can be turned off, and the choice is remembered', async t => {
  const s = setup();
  t.after(s.done);
  s.updater.start();
  assert.equal(s.timers.length, 1);
  assert.equal(s.timers[0].ms, 30_000);
  s.updater.setAutomatic(false);
  assert.equal(s.timers[0].cleared, true);
  assert.equal(s.timers.length, 1);
  assert.equal(s.updater.isAutomatic(), false);
  const again = createUpdater({
    app: { getVersion: () => '0.6.0', getPath: () => s.directory }, dialog: {}, eligibility: ok, prefsFile: path.join(s.directory, 'updates.json'),
  });
  assert.equal(again.isAutomatic(), false);
});
