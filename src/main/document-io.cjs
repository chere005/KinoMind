'use strict';

const { BrowserWindow, dialog, session, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EXTENSION, LEGACY_EXTENSION, FOUNTAIN_EXTENSION, atomicWrite, decodeNative, readDocumentFile, readOptional, requirePlainText, safeFilename } = require('./storage.cjs');

const FORMATS = Object.freeze({
  kinomind: 'KinoMind Screenplay Pair', fountain: 'Fountain Screenplay', fdx: 'Final Draft Screenplay', pdf: 'PDF Document',
});
const PRINT_URL = 'scriptmind://print/document.html';
const PRINT_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function companionPath(file, extension) {
  return path.join(path.dirname(file), `${path.basename(file, path.extname(file))}${extension}`);
}

async function optionalText(file, regular = false) {
  try {
    if (regular && !(await fs.lstat(file)).isFile()) throw new Error('Choose a different export name. An item already uses this screenplay path.');
    return (await readDocumentFile(file)).bytes;
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function createSidecar(staged, destination) {
  try {
    await fs.link(staged, destination);
  } catch (error) {
    if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'].includes(error.code)) throw error;
    await fs.copyFile(staged, destination, fs.constants.COPYFILE_EXCL);
  }
}

async function exportPair(file, document, codec) {
  const sidecar = companionPath(file, EXTENSION);
  const previous = await optionalText(sidecar, true);
  if (previous !== undefined) {
    const source = await optionalText(file, true);
    const sameDocument = codec.inspectPairMetadata(previous)?.id === document.id;
    if (!sameDocument && (source === undefined || !codec.pairMetadataMatches(source, previous))) {
      throw new Error('Choose a different export name. An unrelated .scpm file already uses this name.');
    }
  }

  const { fountain, metadata } = codec.encodePair(document);
  const staging = await fs.mkdtemp(path.join(path.dirname(file), '.kinomind-export-'));
  const stagedFountain = path.join(staging, path.basename(file));
  const stagedMetadata = path.join(staging, 'new-metadata.scpm');
  const backedUpMetadata = path.join(staging, 'previous-metadata.scpm');
  let retainStaging = false;
  try {
    await atomicWrite(stagedFountain, fountain);
    await atomicWrite(stagedMetadata, metadata);
    if (previous !== undefined) {
      await atomicWrite(backedUpMetadata, previous);
      if (await optionalText(sidecar, true) !== previous) throw new Error('The .scpm file changed during export.');
      await fs.rename(stagedMetadata, sidecar);
    } else {
      await createSidecar(stagedMetadata, sidecar);
    }

    try {
      // Replacing the Fountain source is the final commit. A stale sidecar can never override its text.
      await fs.rename(stagedFountain, file);
    } catch (error) {
      try {
        if (await optionalText(sidecar, true) !== metadata) throw new Error('The .scpm file changed during export.');
        if (previous === undefined) await fs.unlink(sidecar);
        else await fs.rename(backedUpMetadata, sidecar);
      } catch {
        retainStaging = true;
        throw new Error(`The export could not be completed. Recovery files are available in ${staging}.`, { cause: error });
      }
      throw error;
    }
  } finally {
    if (!retainStaging) await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

function createDocumentIO({ getWindow, library, core, documentsPath, testing }) {
  let exportsQueue = Promise.resolve();
  let printSession;
  let activeHTML;
  let latestExport;

  function serializeExport(operation) {
    const result = exportsQueue.then(operation);
    exportsQueue = result.catch(() => {});
    return result;
  }

  async function destination(title, format) {
    const extension = format === 'kinomind' ? FOUNTAIN_EXTENSION.slice(1) : format;
    const fileName = `${safeFilename(title)}.${extension}`;
    if (testing) {
      const directory = process.env.KINO_MIND_TEST_EXPORT_DIR;
      if (!directory) return null;
      await fs.mkdir(directory, { recursive: true });
      return path.join(directory, fileName);
    }
    const result = await dialog.showSaveDialog(getWindow(), {
      title: `Export ${FORMATS[format]}`,
      defaultPath: path.join(documentsPath, fileName),
      filters: [{ name: FORMATS[format], extensions: [extension] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    const file = result.filePath;
    if (result.canceled || !file) return null;
    return file.toLowerCase().endsWith(`.${extension}`) ? file : `${file}.${extension}`;
  }

  async function checkDestination(file) {
    await library.ensureLibrary();
    const reserved = await Promise.all(library.reservedDirectories.map(directory => fs.stat(directory, { bigint: true })));
    let directory = await fs.realpath(path.dirname(file));
    while (true) {
      const entry = await fs.stat(directory, { bigint: true });
      if (reserved.some(item => item.dev === entry.dev && item.ino === entry.ino)) {
        throw new Error('Choose an export location outside the KinoMind library folders.');
      }
      const parent = path.dirname(directory);
      if (parent === directory) return;
      directory = parent;
    }
  }

  async function importDocument() {
    let file;
    if (testing) {
      file = process.env.KINO_MIND_TEST_IMPORT;
    } else {
      const result = await dialog.showOpenDialog(getWindow(), {
        title: 'Import Screenplay',
        properties: ['openFile'],
        filters: [{ name: 'Screenplays', extensions: ['scpm', 'scriptmind', 'fountain', 'txt'] }],
      });
      if (result.canceled) return null;
      [file] = result.filePaths;
    }
    if (!file) return null;
    const extension = path.extname(file).toLowerCase();
    if (![EXTENSION, LEGACY_EXTENSION, FOUNTAIN_EXTENSION, '.txt'].includes(extension)) throw new Error('Choose an KinoMind, Fountain, or plain text screenplay.');
    const { bytes } = requirePlainText(await readDocumentFile(file));
    const fallbackTitle = path.basename(file, path.extname(file));
    if (extension === '.txt') return core.importFountain(bytes, fallbackTitle);

    const codec = await import('../core/fountain-pair.mjs');
    const id = core.createDocument().id;
    if (extension === FOUNTAIN_EXTENSION) {
      const metadata = await optionalText(companionPath(file, EXTENSION)).catch(() => undefined)
        ?? await optionalText(companionPath(file, LEGACY_EXTENSION)).catch(() => undefined);
      return codec.decodePair(bytes, metadata, { id, fallbackTitle });
    }

    let legacyError;
    if (!codec.isPairMetadata(bytes)) {
      try {
        return { ...decodeNative(bytes, core.normalizeDocument), id };
      } catch (error) {
        legacyError = error;
      }
    }
    const source = requirePlainText(await readOptional(companionPath(file, FOUNTAIN_EXTENSION)));
    if (source) return codec.decodePair(source.bytes, bytes, { id, fallbackTitle });
    if (legacyError) throw legacyError;
    throw new Error(`KinoMind could not find ${fallbackTitle}${FOUNTAIN_EXTENSION}. Keep it beside its .scpm companion, or import the Fountain file.`);
  }

  async function writeExport(file, bytes) {
    await atomicWrite(file, bytes);
    latestExport = file;
    return { canceled: false, path: file };
  }

  function exportDocument(value, format) {
    return serializeExport(async () => {
      if (!['kinomind', 'fountain', 'fdx'].includes(format)) throw new Error('Choose an KinoMind, Fountain, or Final Draft export.');
      const document = core.normalizeDocument(value);
      const file = await destination(document.title, format);
      if (!file) return { canceled: true };
      await checkDestination(file);
      if (format === 'fdx') return writeExport(file, core.exportFDX(document));
      const codec = await import('../core/fountain-pair.mjs');
      if (format === 'fountain') return writeExport(file, codec.encodePair(document).fountain);
      await exportPair(file, document, codec);
      latestExport = file;
      return { canceled: false, path: file };
    });
  }

  function getPrintSession() {
    if (printSession) return printSession;
    printSession = session.fromPartition('kinomind-print', { cache: false });
    printSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    printSession.setPermissionCheckHandler(() => false);
    printSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: details.url !== PRINT_URL }));
    printSession.protocol.handle('scriptmind', request => {
      if (request.url !== PRINT_URL || !activeHTML) return new Response(null, { status: 404 });
      return new Response(activeHTML, { headers: {
        'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PRINT_CSP, 'Cache-Control': 'no-store',
      } });
    });
    return printSession;
  }

  async function printBytes(html) {
    activeHTML = html;
    let printWindow;
    let timeout;
    try {
      printWindow = new BrowserWindow({
        width: 816, height: 1056, show: false, focusable: false,
        webPreferences: {
          session: getPrintSession(), sandbox: true, contextIsolation: true, nodeIntegration: false,
          javascript: false, backgroundThrottling: false,
        },
      });
      const contents = printWindow.webContents;
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-frame-navigate', event => event.preventDefault());
      contents.on('will-redirect', event => event.preventDefault());
      return await Promise.race([
        (async () => {
          await printWindow.loadURL(PRINT_URL);
          return contents.printToPDF({
            pageSize: 'Letter', preferCSSPageSize: true, printBackground: true,
            margins: { top: 0, right: 0, bottom: 0, left: 0 },
          });
        })(),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('PDF export took too long.')), 40_000); }),
      ]);
    } finally {
      clearTimeout(timeout);
      if (printWindow && !printWindow.isDestroyed()) printWindow.destroy();
      activeHTML = undefined;
    }
  }

  function exportPdf(html, title) {
    return serializeExport(async () => {
      if (typeof html !== 'string' || !html.trim() || Buffer.byteLength(html) > 48 * 1024 * 1024) {
        throw new Error('The screenplay could not be prepared for PDF export.');
      }
      const file = await destination(typeof title === 'string' ? title : '', 'pdf');
      if (!file) return { canceled: true };
      await checkDestination(file);
      return writeExport(file, await printBytes(html));
    });
  }

  function revealExport(file) {
    if (!file || file !== latestExport) return false;
    if (!testing) shell.showItemInFolder(file);
    return true;
  }

  return { importDocument, exportDocument, exportPdf, revealExport };
}

module.exports = { createDocumentIO };
