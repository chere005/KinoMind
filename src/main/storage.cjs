'use strict';

const { isUtf8 } = require('node:buffer');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const EXTENSION = '.scpm';
// The companion's name before 0.4.0. Still read; a library draft is renamed to .scpm when it is next saved.
const LEGACY_EXTENSION = '.scriptmind';
const FOUNTAIN_EXTENSION = '.fountain';
const METADATA_FORMATS = new Set(['kinomind-metadata', 'scriptmind-metadata']);
const METADATA_VERSION = 2;
const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

class InvalidDocumentError extends Error {}
class NewerDocumentError extends Error {}
class EncodingError extends Error {}

function validId(id) {
  if (typeof id !== 'string' || !DOCUMENT_ID.test(id)) throw new TypeError('Invalid screenplay ID.');
  return id;
}

function safeFilename(title) {
  const normalized = String(title ?? '').normalize('NFKC').replace(/[<>:"/\\|?*\p{Cc}]/gu, '-');
  let filename = '';
  for (const character of normalized) {
    if (Buffer.byteLength(filename) + Buffer.byteLength(character) > 176) break;
    filename += character;
  }
  return filename.trim().replace(/^[. ]+|[. ]+$/g, '')
    .replace(/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?=\.|$)/i, '$&-') || 'Untitled Screenplay';
}

async function syncDirectory(directory) {
  if (process.platform === 'win32') return;
  const handle = await fs.open(directory, 'r');
  try {
    await handle.sync();
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP'].includes(error.code)) throw error;
  } finally {
    await handle.close();
  }
}

async function replaceFile(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 6) throw error;
      await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
}

async function atomicWrite(destination, content) {
  const directory = path.dirname(destination);
  const temp = path.join(directory, `.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fs.open(temp, 'wx', 0o600);
    await handle.writeFile(content);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await replaceFile(temp, destination);
    await syncDirectory(directory);
  } finally {
    await handle?.close().catch(() => {});
    await fs.unlink(temp).catch(() => {});
  }
}

async function readDocumentFile(file) {
  const handle = await fs.open(file, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAX_DOCUMENT_BYTES) {
      throw new Error('Choose a screenplay file smaller than 32 MB.');
    }
    const raw = await handle.readFile();
    // Decoding anything else would replace or drop letters, and the next save would keep the damage.
    const plain = isUtf8(raw) && !raw.includes(0);
    return { bytes: raw.toString('utf8'), modifiedAt: stats.mtime.toISOString(), ...(!plain && { raw }) };
  } finally {
    await handle.close();
  }
}

function requirePlainText(file) {
  if (file?.raw) throw new EncodingError('This file is not plain UTF-8 text. Save it as UTF-8 in another editor, then open it again.');
  return file;
}

function decodeNative(bytes, normalizeDocument, expectedId) {
  let value;
  try {
    value = JSON.parse(bytes.replace(/^\uFEFF/, ''));
  } catch {
    throw new InvalidDocumentError('KinoMind could not read this screenplay file.');
  }
  if (Number.isInteger(value?.version) && value.version > 1) {
    throw new NewerDocumentError('This screenplay needs a newer version of KinoMind.');
  }
  try {
    const document = normalizeDocument(value);
    if (expectedId && document.id !== expectedId) throw new Error('Mismatched screenplay ID.');
    return document;
  } catch {
    throw new InvalidDocumentError('KinoMind could not read this screenplay file.');
  }
}

function summary(document, modifiedAt, recovered = false) {
  const { id, title, author } = document;
  return { id, title, author, modifiedAt, ...(recovered && { recovered: true }) };
}

function companionKind(file) {
  if (!file) return null;
  let value;
  try {
    value = JSON.parse(file.bytes.replace(/^\uFEFF/, ''));
  } catch {
    return 'unreadable';
  }
  const metadata = METADATA_FORMATS.has(value?.format);
  if (Number.isInteger(value?.version) && value.version > (metadata ? METADATA_VERSION : 1)) {
    throw new NewerDocumentError('This screenplay needs a newer version of KinoMind.');
  }
  if (metadata) return 'metadata';
  return value?.version === 1 && Array.isArray(value.blocks) ? 'legacy' : 'unreadable';
}

async function readOptional(file) {
  try {
    return await readDocumentFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function removeOptional(file) {
  try {
    await fs.unlink(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function readCompanion(stem) {
  const current = await readOptional(stem + EXTENSION);
  if (current) return current;
  const legacy = await readOptional(stem + LEGACY_EXTENSION);
  return legacy && { ...legacy, legacyName: true };
}

async function removeCompanion(stem) {
  await removeOptional(stem + EXTENSION);
  await removeOptional(stem + LEGACY_EXTENSION);
}

async function readPair(stem) {
  const [fountain, companion] = await Promise.all([readOptional(stem + FOUNTAIN_EXTENSION), readCompanion(stem)]);
  return { fountain, companion };
}

function sourceRevision({ fountain, companion }) {
  const source = fountain ?? companion;
  return source && createHash('sha256').update(source.bytes).digest('hex');
}

function assertPairSize({ fountain, metadata }) {
  if ([fountain, metadata].some(bytes => Buffer.byteLength(bytes) > MAX_DOCUMENT_BYTES)) {
    throw new Error('This screenplay is larger than 32 MB.');
  }
}

function createStore(root, { normalizeDocument, encodePair, decodePair, pairMetadataMatches, matchesMigration }) {
  const scripts = path.join(root, 'Screenplays');
  const recovery = path.join(root, 'Recovery');
  const recentlyDeleted = path.join(root, 'Recently Deleted');
  const primaryStem = id => path.join(scripts, validId(id));
  const recoveryStem = id => path.join(recovery, validId(id));
  const damagedPath = id => path.join(recovery, `${id}.damaged-${randomUUID()}${EXTENSION}`);
  const removedIds = new Set();
  const sourceRevisions = new Map();
  let queue = Promise.resolve();
  let init;

  function serialize(operation) {
    const result = queue.then(async () => {
      init ??= Promise.all([scripts, recovery, recentlyDeleted].map(directory => fs.mkdir(directory, { recursive: true, mode: 0o700 })));
      try {
        await init;
      } catch (error) {
        init = undefined;
        throw error;
      }
      return operation();
    });
    queue = result.catch(() => {});
    return result;
  }

  async function decodeVersion(id, files, allowRecoveryMetadata = false) {
    const { fountain, companion } = files;
    const kind = companionKind(companion);
    requirePlainText(fountain);
    if (!fountain && (!companion || kind === 'metadata')) {
      throw Object.assign(new Error('This screenplay is missing from the library.'), { code: 'ENOENT' });
    }
    if (!fountain || kind === 'legacy') {
      let document;
      try {
        if (companion.raw) throw new InvalidDocumentError('KinoMind could not read this screenplay file.');
        document = decodeNative(companion.bytes, normalizeDocument, id);
      } catch (error) {
        if (!fountain || !(error instanceof InvalidDocumentError)) throw error;
      }
      // If a migration stopped after publishing Fountain, the original JSON still supplies its IDs.
      if (document && (!fountain || matchesMigration(document, fountain.bytes))) {
        return { document, modifiedAt: fountain?.modifiedAt ?? companion.modifiedAt, legacy: true, files };
      }
    }

    let metadata = companion?.bytes;
    if (allowRecoveryMetadata && !pairMetadataMatches(fountain.bytes, metadata)) {
      const backup = await readCompanion(recoveryStem(id)).catch(() => null);
      if (pairMetadataMatches(fountain.bytes, backup?.bytes)) metadata = backup.bytes;
    }
    return { document: decodePair(fountain.bytes, metadata, { id }), modifiedAt: fountain.modifiedAt, metadata, files };
  }

  async function readActive(id, files) {
    const active = files ?? await readPair(primaryStem(id));
    try {
      return await decodeVersion(id, active, true);
    } catch (error) {
      if (!(error instanceof InvalidDocumentError)) throw error;
      try {
        const backup = await decodeVersion(id, await readPair(recoveryStem(id)));
        return { ...backup, recovered: true };
      } catch (backupError) {
        if (backupError.code === 'ENOENT') throw error;
        throw backupError;
      }
    }
  }

  async function preserveLegacy(id, bytes) {
    const archive = recoveryStem(id) + '.legacy' + LEGACY_EXTENSION;
    if (!await readOptional(archive)) await atomicWrite(archive, bytes);
  }

  async function preservePrevious(id, files, active) {
    const stem = recoveryStem(id);
    if (companionKind(files.companion) === 'legacy') {
      await preserveLegacy(id, files.companion.bytes);
    }
    if (files.fountain) {
      const metadata = active?.metadata ?? files.companion?.bytes;
      if (metadata !== undefined) await atomicWrite(stem + EXTENSION, metadata);
      else await removeOptional(stem + EXTENSION);
      await removeOptional(stem + LEGACY_EXTENSION);
      await atomicWrite(stem + FOUNTAIN_EXTENSION, files.fountain.bytes);
    } else if (files.companion && (!active || active.recovered)) {
      await atomicWrite(damagedPath(id), files.companion.raw ?? files.companion.bytes);
    }
  }

  async function saveDocument(document, files, active) {
    const { id } = document;
    const stem = primaryStem(id);
    const pair = encodePair(document);
    assertPairSize(pair);
    if (files.fountain?.bytes === pair.fountain && files.companion?.bytes === pair.metadata && !files.companion.legacyName) {
      sourceRevisions.set(id, sourceRevision(files));
      return summary(document, files.fountain.modifiedAt);
    }
    await preservePrevious(id, files, active);

    // For an existing pair, publish the authoritative Fountain file last. Until then the
    // previous version can use its matching Recovery metadata. Publish Fountain first when
    // migrating so an interrupted write leaves the original standalone document intact.
    try {
      if (files.fountain) await atomicWrite(stem + EXTENSION, pair.metadata);
      await atomicWrite(stem + FOUNTAIN_EXTENSION, pair.fountain);
      if (!files.fountain) await atomicWrite(stem + EXTENSION, pair.metadata);
    } catch (error) {
      const written = await readOptional(stem + FOUNTAIN_EXTENSION).catch(() => null);
      if (written?.bytes === pair.fountain) sourceRevisions.set(id, sourceRevision({ fountain: written }));
      throw error;
    }
    sourceRevisions.set(id, sourceRevision({ fountain: { bytes: pair.fountain } }));
    // The .scpm and the Fountain file are published, so the pre-0.4.0 companion is no longer needed.
    if (files.companion?.legacyName) await removeOptional(stem + LEGACY_EXTENSION);
    return summary(document, (await fs.stat(stem + FOUNTAIN_EXTENSION)).mtime.toISOString());
  }

  function list() {
    return serialize(async () => {
      const entries = await fs.readdir(scripts, { withFileTypes: true });
      const documents = [];
      const ids = new Set();
      for (const entry of entries) {
        const extension = path.extname(entry.name);
        if (!entry.isFile() || ![FOUNTAIN_EXTENSION, EXTENSION, LEGACY_EXTENSION].includes(extension)) continue;
        const id = entry.name.slice(0, -extension.length);
        if (DOCUMENT_ID.test(id)) ids.add(id);
      }
      for (const id of ids) {
        try {
          const { document, modifiedAt, recovered } = await readActive(id);
          documents.push(summary(document, modifiedAt, recovered));
        } catch (error) {
          if (error.code === 'ENOENT') continue;
          const stem = primaryStem(id);
          const info = await fs.stat(stem + FOUNTAIN_EXTENSION).catch(() => null) ?? await fs.stat(stem + EXTENSION).catch(() => null) ?? await fs.stat(stem + LEGACY_EXTENSION).catch(() => null);
          if (info) documents.push({ id, title: 'Unreadable screenplay', author: '', modifiedAt: info.mtime.toISOString(), unreadable: true, ...(error instanceof EncodingError && { problem: error.message }) });
        }
      }
      return documents.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    });
  }

  function load(id) {
    return serialize(async () => {
      const files = await readPair(primaryStem(id));
      const active = await readActive(id, files);
      sourceRevisions.set(id, sourceRevision(files));
      if ((active.legacy || files.companion?.legacyName) && !active.recovered) await saveDocument(active.document, files, active);
      return active.document;
    });
  }

  function save(value) {
    return serialize(async () => {
      const document = normalizeDocument(value);
      if (removedIds.has(document.id)) throw new Error('This screenplay was moved to Recently Deleted.');
      const files = await readPair(primaryStem(document.id));
      if (sourceRevisions.has(document.id) && sourceRevision(files) !== sourceRevisions.get(document.id)) {
        throw new Error('The Fountain file changed outside KinoMind. Export your current draft to keep these edits, then reopen the saved screenplay.');
      }
      let active;
      try {
        active = await readActive(document.id, files);
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof InvalidDocumentError)) throw error;
      }
      return saveDocument(document, files, active);
    });
  }

  function remove(id) {
    return serialize(async () => {
      const stem = primaryStem(id);
      const files = await readPair(stem);
      let active;
      try {
        active = await readActive(id, files);
      } catch (error) {
        if (error.code === 'ENOENT') return { removed: false };
        if (![InvalidDocumentError, NewerDocumentError, EncodingError].some(type => error instanceof type)) throw error;
      }
      const date = new Date().toISOString().slice(0, 10);
      const title = active?.document.title ?? 'Screenplay';
      const destination = path.join(recentlyDeleted, `${safeFilename(title)} — ${date} — ${randomUUID()}`);
      const pair = active && (!files.fountain || active.legacy)
        ? encodePair(active.document)
        : { fountain: files.fountain?.raw ?? files.fountain?.bytes, metadata: active?.metadata ?? files.companion?.bytes };

      let keepDeletedCopy = false;
      try {
        if (active?.recovered && files.companion) await atomicWrite(damagedPath(id), files.companion.raw ?? files.companion.bytes);
        if (pair.metadata !== undefined) await atomicWrite(destination + EXTENSION, pair.metadata);
        if (pair.fountain !== undefined) await atomicWrite(destination + FOUNTAIN_EXTENSION, pair.fountain);
        await removeCompanion(stem);
        try {
          await removeOptional(stem + FOUNTAIN_EXTENSION);
        } catch (error) {
          keepDeletedCopy = true;
          if (files.companion) await atomicWrite(stem + (files.companion.legacyName ? LEGACY_EXTENSION : EXTENSION), files.companion.bytes);
          keepDeletedCopy = false;
          throw error;
        }
      } catch (error) {
        if (!keepDeletedCopy) {
          await Promise.allSettled([removeOptional(destination + EXTENSION), removeOptional(destination + FOUNTAIN_EXTENSION)]);
        }
        throw error;
      }
      removedIds.add(id);
      sourceRevisions.delete(id);
      await syncDirectory(scripts);
      return { removed: true, path: destination + (pair.fountain === undefined ? EXTENSION : FOUNTAIN_EXTENSION) };
    });
  }

  function ensureLibrary() {
    return serialize(() => root);
  }

  return { list, load, save, remove, ensureLibrary, reservedDirectories: [scripts, recovery, recentlyDeleted] };
}

module.exports = { EXTENSION, LEGACY_EXTENSION, FOUNTAIN_EXTENSION, atomicWrite, createStore, decodeNative, readDocumentFile, readOptional, requirePlainText, safeFilename };
