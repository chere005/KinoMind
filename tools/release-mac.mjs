import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { writeFeed, verifyFeed } from './update-feed.mjs';
import { addArchiveLicense, macArchitectures, macEntitlements, packageMac, smokeMac, timeoutScale, verifyArchiveLicenses, verifyUniversalApp } from './package-mac.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const releaseDirectory = join(dist, 'release');
const architecture = 'universal';
const app = join(releaseDirectory, `KinoMind-darwin-${architecture}`, 'KinoMind.app');
const { version } = JSON.parse(await fs.readFile(join(root, 'package.json'), 'utf8'));
const asset = join(dist, `KinoMind-${version}-${architecture}`);
const upload = `${asset}-signed.zip`;
const archive = `${asset}.zip`;
const record = `${asset}-notarization.json`;
// electron-updater's macOS feed, published beside the ZIP as latest-mac.yml.
const feed = join(dist, 'latest-mac.yml');
const defaultTeam = '2LGYTL3FSJ';
const exec = promisify(execFile);

async function command(binary, args, { timeout = 60_000 * timeoutScale, stream = false } = {}) {
  const running = exec(binary, args, { cwd: root, env: { ...process.env, LC_ALL: 'C' }, timeout, maxBuffer: 4 * 1024 * 1024 });
  if (stream) {
    running.child.stdout.pipe(process.stdout, { end: false });
    running.child.stderr.pipe(process.stderr, { end: false });
  }
  try {
    return await running;
  } catch (error) {
    const reason = error.killed ? 'timed out' : `failed (${error.code ?? 'unknown error'})`;
    throw new Error(`${binary} ${reason}${error.stderr?.trim() ? `\n${error.stderr.trim()}` : ''}`);
  }
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function publishLocalFile(file, write) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await write(tmp);
    const handle = await fs.open(tmp, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

function saveRecord(state) {
  return publishLocalFile(record, file => fs.writeFile(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 }));
}

async function readRecord() {
  try {
    return JSON.parse(await fs.readFile(record, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function sourceState() {
  const git = async (...args) => (await command('git', args)).stdout.trim();
  if (await git('status', '--porcelain', '--untracked-files=no')) throw new Error('A macOS release requires a clean committed tree.');
  const commit = await git('rev-parse', 'HEAD');
  return { commit, tree: await git('rev-parse', `${commit}^{tree}`) };
}

function sameSource(state, source) {
  return state?.version === version && state.commit === source.commit && state.tree === source.tree;
}

async function signingIdentity() {
  const keychain = (process.env.KINO_MIND_SIGN_KEYCHAIN ?? process.env.INK_MIND_SIGN_KEYCHAIN ?? process.env.SCRIPT_MIND_SIGN_KEYCHAIN);
  const selected = (process.env.KINO_MIND_SIGN_IDENTITY ?? process.env.INK_MIND_SIGN_IDENTITY ?? process.env.SCRIPT_MIND_SIGN_IDENTITY)?.trim();
  const { stdout } = await command('security', ['find-identity', '-v', '-p', 'codesigning', ...(keychain ? [keychain] : [])]);
  const matches = [...stdout.matchAll(/^\s*\d+\)\s+([A-F0-9]{40})\s+"(Developer ID Application: .* \(([A-Z0-9]{10})\))"/gm)];
  const identities = new Map();
  for (const [, fingerprint, name, team] of matches) {
    if (selected ? selected === name || selected.toUpperCase() === fingerprint : team === defaultTeam) {
      identities.set(fingerprint, { identity: fingerprint, team, keychain });
    }
  }
  if (identities.size !== 1) throw new Error('A unique Developer ID Application signing identity is required. Set KINO_MIND_SIGN_IDENTITY to its full certificate name or fingerprint.');
  await command('plutil', ['-lint', macEntitlements]);
  return identities.values().next().value;
}

function notarizationArguments() {
  const { ASC_KEY_ID: id, ASC_ISSUER_ID: issuer } = process.env;
  // A locked screen hides the keychain profile; the App Store Connect key still works.
  if (id && issuer) return ['--key', join(homedir(), '.appstoreconnect', 'private_keys', `AuthKey_${id}.p8`), '--key-id', id, '--issuer', issuer];
  const profile = (process.env.KINO_MIND_NOTARY_PROFILE ?? process.env.INK_MIND_NOTARY_PROFILE ?? process.env.SCRIPT_MIND_NOTARY_PROFILE) || process.env.APPLE_KEYCHAIN_PROFILE || 'DisplayMind';
  const keychain = (process.env.KINO_MIND_NOTARY_KEYCHAIN ?? process.env.INK_MIND_NOTARY_KEYCHAIN ?? process.env.SCRIPT_MIND_NOTARY_KEYCHAIN) || process.env.APPLE_KEYCHAIN;
  return ['--keychain-profile', profile, ...(keychain ? ['--keychain', keychain] : [])];
}

async function verifySignedApp(bundle, team) {
  verifyUniversalApp(bundle);
  await command('codesign', ['--verify', '--deep', '--strict', '--all-architectures', bundle]);
  const info = join(bundle, 'Contents', 'Info.plist');
  const field = async name => (await command('plutil', ['-extract', name, 'raw', info])).stdout.trim();
  if (await field('CFBundleShortVersionString') !== version || await field('CFBundleIdentifier') !== 'net.mindsuite.scriptmind') {
    throw new Error('The packaged version or bundle identifier differs from this release.');
  }
  const hashes = [];
  for (const arch of macArchitectures) hashes.push(await verifySignature(bundle, team, arch));
  return hashes.join(':');
}

async function verifySignature(bundle, team, arch) {
  const { stderr: details } = await command('codesign', ['--display', '--architecture', arch, '--verbose=4', bundle]);
  const codeHash = details.match(/^CDHash=([a-f0-9]+)$/m)?.[1];
  if (!codeHash || !details.includes('Authority=Developer ID Application:') ||
      !details.includes(`TeamIdentifier=${team}\n`) || !/flags=\S*\([^\n]*\bruntime\b/.test(details) ||
      !details.includes('\nTimestamp=')) {
    throw new Error('The package lacks the expected timestamped Developer ID signature and Hardened Runtime.');
  }

  const { stdout: entitlement } = await command('codesign', ['--display', '--architecture', arch, '--entitlements', ':-', bundle]);
  const keys = [...entitlement.matchAll(/<key>([^<]+)<\/key>/g)].map(match => match[1]);
  if (keys.length !== 1 || keys[0] !== 'com.apple.security.cs.allow-jit' || !/<true\s*\/>/.test(entitlement)) {
    throw new Error('The package does not have the expected JIT-only entitlements.');
  }

  return codeHash;
}

async function verifyNotarizedApp(bundle, state) {
  if (await verifySignedApp(bundle, state.team) !== state.codeHash) throw new Error('The package is no longer the one submitted to Apple.');
  await command('xcrun', ['stapler', 'validate', bundle]);
  const { stdout, stderr } = await command('spctl', ['--assess', '--type', 'execute', '--verbose=4', bundle]);
  if (!/\baccepted\b/.test(stdout + stderr) || !/Notarized Developer ID/.test(stdout + stderr)) {
    throw new Error('Gatekeeper did not accept the package as a notarized Developer ID app.');
  }
}

async function zipApp(file, verify) {
  await publishLocalFile(file, async tmp => {
    await command('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, tmp], { timeout: 180_000 * timeoutScale });
    if (file === archive) addArchiveLicense(tmp);
    await command('unzip', ['-tq', tmp], { timeout: 180_000 * timeoutScale });
    if (verify) await verify(tmp);
  });
}

async function verifyArchive(file, state) {
  const scratch = await fs.mkdtemp(join(tmpdir(), 'kinomind-release-'));
  try {
    await command('ditto', ['-x', '-k', file, scratch], { timeout: 180_000 * timeoutScale });
    await verifyArchiveLicenses(scratch);
    await verifyNotarizedApp(join(scratch, 'KinoMind.app'), state);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

async function prepare(source, previous) {
  if (sameSource(previous, source) && previous.id && previous.status !== 'Invalid' && previous.status !== 'Rejected') {
    throw new Error('This commit already has an Apple submission. Resume the existing notarization.');
  }
  const { identity, team, keychain } = await signingIdentity();
  console.log(`Building KinoMind ${version} for Apple silicon and Intel with Developer ID.`);
  await command('npm', ['test'], { stream: true });
  await command('npm', ['run', 'build'], { stream: true });
  const signedApp = await packageMac({ out: releaseDirectory, identity, keychain });
  const codeHash = await verifySignedApp(signedApp, team);
  await smokeMac(signedApp);
  if (!sameSource({ version, ...await sourceState() }, source)) throw new Error('The source changed during packaging.');
  await zipApp(upload);
  await saveRecord({ ...source, version, team, codeHash, uploadSha256: await sha256(upload), status: 'Prepared' });
  console.log(`Signed, tested upload ready at ${upload}`);
}

async function notarize(state) {
  const auth = notarizationArguments();
  const notary = async (operation, args) => JSON.parse((await command('xcrun', ['notarytool', operation, ...args, ...auth, '--output-format', 'json'], {
    timeout: operation === 'submit' ? 10 * 60_000 : 60_000 * timeoutScale,
  })).stdout);
  if (!state.id) {
    const result = await notary('submit', [upload]);
    if (!/^[a-f0-9-]{36}$/i.test(result.id)) throw new Error('Apple did not return a notarization submission ID.');
    state.id = result.id;
    state.status = 'In Progress';
    await saveRecord(state);
    console.log(`Submitted to Apple for notarization (${state.id}).`);
  }

  const deadline = Date.now() + 30 * 60_000;
  for (;;) {
    const result = await notary('info', [state.id]);
    if (state.status !== result.status) {
      state.status = result.status;
      await saveRecord(state);
      console.log(`Apple notarization status is ${state.status}.`);
    }
    if (state.status === 'Accepted') return;
    if (state.status === 'Invalid' || state.status === 'Rejected') {
      const log = await command('xcrun', ['notarytool', 'log', state.id, ...auth]);
      await fs.writeFile(`${asset}-notarization-log.json`, log.stdout, { mode: 0o600 });
      throw new Error('Apple rejected the upload. The notarization log is in dist.');
    }
    if (Date.now() >= deadline) throw new Error('Apple is still processing the saved submission. Continue with --resume.');
    await delay(15_000);
  }
}

async function finish(state) {
  if (await sha256(upload) !== state.uploadSha256 || await verifySignedApp(app, state.team) !== state.codeHash) {
    throw new Error('The saved submission does not match the signed app and upload archive.');
  }
  await notarize(state);
  if (!sameSource(state, await sourceState())) throw new Error('The source changed after submission.');
  await command('xcrun', ['stapler', 'staple', app]);
  await verifyNotarizedApp(app, state);
  await zipApp(archive, file => verifyArchive(file, state));
  const digest = await sha256(archive);
  await publishLocalFile(`${archive}.sha256`, file => fs.writeFile(file, `${digest}  ${basename(archive)}\n`));
  await writeFeed(feed, { version, file: archive });
  await saveRecord({ ...state, stapled: true, gatekeeperAccepted: true, sha256: digest });
  console.log(`Signed and notarized release verified at ${archive}; upload it with ${basename(archive)}.sha256 and latest-mac.yml.`);
}

async function main() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Run the release on an Apple silicon Mac with arm64 Node.js.');
  const [mode, ...extra] = process.argv.slice(2);
  if (extra.length || mode && !['--prepare', '--resume', '--verify', '--check'].includes(mode)) throw new Error('Use --prepare, --resume, --verify, --check, or no option.');
  if (mode === '--check') {
    await signingIdentity();
    await command('xcrun', ['notarytool', 'history', ...notarizationArguments(), '--output-format', 'json']);
    console.log('Developer ID signing and Apple notarization credentials verified.');
    return;
  }
  const source = await sourceState();
  let state = await readRecord();
  if (mode === '--prepare') return prepare(source, state);
  if (!mode && !sameSource(state, source)) {
    await command('sh', ['tools/heavy-run.sh', process.execPath, 'tools/release-mac.mjs', '--prepare'], { stream: true, timeout: 60 * 60_000 });
    state = await readRecord();
  }
  if (!sameSource(state, source)) throw new Error('The local release record does not match this commit and tree.');
  if (mode === '--verify') {
    if (state.status !== 'Accepted' || !state.stapled || !state.gatekeeperAccepted || await sha256(archive) !== state.sha256 ||
        await fs.readFile(`${archive}.sha256`, 'utf8') !== `${state.sha256}  ${basename(archive)}\n`) {
      throw new Error('The notarized release archive or its checksum does not match the local release record.');
    }
    await verifyNotarizedApp(app, state);
    await verifyArchive(archive, state);
    await verifyFeed(await fs.readFile(feed, 'utf8'), { version, file: archive });
    console.log('Signed app, staple, Gatekeeper, release ZIP, checksum, and latest-mac.yml verified.');
    return;
  }
  await finish(state);
}

await main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
