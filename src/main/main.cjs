'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, session, shell } = require('electron');
const { existsSync, mkdirSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createDocumentIO } = require('./document-io.cjs');
const { createStore } = require('./storage.cjs');
const { createUpdater, updateEligibility, macDeveloperId } = require('./updater.cjs');

const APP_ROOT = path.resolve(__dirname, '../..');
// Keep the existing origin so upgraded profiles retain localStorage preferences.
const EDITOR_URL = 'scriptmind://app/src/renderer/index.html';
const EDITOR_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const ASSETS = [path.join(APP_ROOT, 'src/renderer'), path.join(APP_ROOT, 'src/core'), path.join(APP_ROOT, 'assets')];
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};
const MAC = process.platform === 'darwin';
const TEST_ROOT = process.env.KINO_MIND_TEST_ROOT;
const HIDDEN = process.env.KINO_MIND_TEST_HIDDEN === '1';

if (HIDDEN && !TEST_ROOT) throw new Error('Hidden KinoMind sessions require a disposable test directory.');
if (TEST_ROOT && !path.isAbsolute(TEST_ROOT)) throw new Error('The KinoMind test directory must be absolute.');

app.setName('KinoMind');
// Keep using the existing profile on upgraded installations (named ScriptMind before).
const oldProfile = [path.join(app.getPath('appData'), 'ScriptMind')].find(existsSync);
if (!TEST_ROOT && oldProfile) {
  app.setPath('userData', oldProfile);
  app.setPath('sessionData', oldProfile);
}
protocol.registerSchemesAsPrivileged([{ scheme: 'scriptmind', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }]);

if (TEST_ROOT) {
  const userData = path.join(TEST_ROOT, 'App State');
  mkdirSync(userData, { recursive: true });
  app.setPath('userData', userData);
  app.setPath('sessionData', userData);
}

let mainWindow;
let updater;
let quitting = false;
let closeApproved = false;
let rendererListensForClose = false;
let closeRequest;
let nextCloseId = 0;

function editorFrame(event) {
  return mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame && event.senderFrame?.url === EDITOR_URL;
}

function registerEditorSession() {
  const editor = session.defaultSession;
  editor.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  editor.setPermissionCheckHandler(() => false);
  editor.on('will-download', event => event.preventDefault());
  editor.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !url.startsWith('scriptmind://app/') }));
  editor.protocol.handle('scriptmind', async request => {
    const url = new URL(request.url);
    const relative = decodeURIComponent(url.pathname).slice(1);
    const file = path.resolve(APP_ROOT, relative);
    const type = CONTENT_TYPES[path.extname(file)];
    if (url.host !== 'app' || request.method !== 'GET' || !type || !ASSETS.some(directory => file.startsWith(`${directory}${path.sep}`))) {
      return new Response(null, { status: 404 });
    }
    let content;
    try {
      content = await fs.readFile(file);
    } catch {
      return new Response(null, { status: 404 });
    }
    return new Response(content, { headers: {
      'Content-Type': type, 'Content-Security-Policy': EDITOR_CSP, 'X-Content-Type-Options': 'nosniff',
    } });
  });
}

function setupMenu() {
  function command(label, accelerator, value) {
    return { label, accelerator, click: () => mainWindow?.webContents.send('kinomind:command', value) };
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(MAC ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [
      command('New Screenplay', 'CmdOrCtrl+N', 'new'),
      command('Import Screenplay…', 'CmdOrCtrl+O', 'open'),
      command('Save', 'CmdOrCtrl+S', 'save'),
      { type: 'separator' }, command('Export…', 'CmdOrCtrl+Shift+E', 'export'),
      { type: 'separator' }, { role: MAC ? 'close' : 'quit' },
    ] },
    { label: 'Edit', submenu: [
      command('Undo', 'CmdOrCtrl+Z', 'undo'),
      command('Redo', MAC ? 'CmdOrCtrl+Shift+Z' : 'Ctrl+Y', 'redo'),
      { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
    ] },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }] },
    ...(MAC ? [{ role: 'windowMenu' }] : []),
    { role: 'help', submenu: [
      command('Keyboard Shortcuts', 'CmdOrCtrl+/', 'shortcuts'),
      { type: 'separator' },
      { label: 'Check for Updates…', click: () => { void updater?.check({ manual: true }); } },
      { label: 'Check for Updates Automatically', type: 'checkbox', checked: updater?.isAutomatic() ?? true, enabled: Boolean(updater?.isSupported()), click: item => updater?.setAutomatic(item.checked) },
    ] },
  ]));
}

function finishClose(approved) {
  clearTimeout(closeRequest?.timer);
  closeRequest = undefined;
  if (!approved) {
    quitting = false;
    return;
  }
  closeApproved = true;
  if (quitting) app.quit();
  else mainWindow?.close();
}

function interceptClose(event) {
  if (closeApproved || !rendererListensForClose || mainWindow.webContents.isDestroyed() || mainWindow.webContents.isCrashed()) return;
  event.preventDefault();
  if (closeRequest) return;
  const id = ++nextCloseId;
  const timer = setTimeout(async () => {
    if (closeRequest?.id !== id) return;
    try {
      if (TEST_ROOT) { finishClose(true); return; }
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning', message: 'KinoMind is still waiting for the last save.',
        detail: 'Keep the editor open to give the save more time. Closing now may lose your latest changes.',
        buttons: ['Keep Open', 'Close KinoMind'], defaultId: 0, cancelId: 0,
      });
      if (closeRequest?.id === id) finishClose(response === 1);
    } catch {
      if (closeRequest?.id === id) finishClose(false);
    }
  }, 10_000);
  closeRequest = { id, timer };
  mainWindow.webContents.send('kinomind:before-close', id);
}

function openWindow() {
  if (mainWindow) return mainWindow;
  // Windows takes the picture of the size it needs from the .ico; from the .png it shrinks 1024 px and blurs the letters.
  const icon = path.join(APP_ROOT, process.platform === 'win32' ? 'assets/icons/windows/icon.ico' : 'assets/icons/desktop/icon.png');
  const window = new BrowserWindow({
    title: 'KinoMind', width: 1420, height: 920, minWidth: 830, minHeight: 580,
    show: false, autoHideMenuBar: !MAC,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#27242b' : '#eae5e5',
    ...(existsSync(icon) && { icon }),
    ...(MAC && { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 17, y: 19 } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: !HIDDEN, spellcheck: true,
    },
  });
  mainWindow = window;
  closeApproved = false;
  rendererListensForClose = false;
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-frame-navigate', event => event.preventDefault());
  window.webContents.on('will-redirect', event => event.preventDefault());
  window.on('close', interceptClose);
  window.once('closed', () => {
    clearTimeout(closeRequest?.timer);
    closeRequest = undefined;
    mainWindow = undefined;
  });
  window.once('ready-to-show', () => { if (!HIDDEN) window.show(); });
  window.loadURL(EDITOR_URL).catch(error => {
    if (!window.isDestroyed()) {
      if (!TEST_ROOT) dialog.showErrorBox('KinoMind could not start', error.message);
      app.exit(1);
    }
  });
  if (MAC && !HIDDEN && !app.isPackaged && existsSync(icon)) app.dock.setIcon(icon);
  return window;
}

function startUpdates() {
  const bundle = MAC ? path.resolve(process.execPath, '../../..') : '';
  const eligibility = updateEligibility({
    platform: process.platform, arch: process.arch, packaged: app.isPackaged, testing: Boolean(TEST_ROOT),
    hasFeedFile: app.isPackaged && existsSync(path.join(process.resourcesPath, 'app-update.yml')),
    bundle, developerId: MAC && app.isPackaged ? macDeveloperId(bundle) : false,
  });
  updater = createUpdater({
    app, dialog, getWindow: () => mainWindow, eligibility,
    log: message => { void fs.appendFile(path.join(app.getPath('userData'), 'updates.log'), `${new Date().toISOString()} ${message}\n`).catch(() => {}); },
  });
  updater.start();
}

async function start() {
  const core = await import('../core/screenplay.mjs');
  const pair = await import('../core/fountain-pair.mjs');
  if (HIDDEN && MAC) app.dock.hide();
  const documentsPath = app.getPath('documents');
  const oldLibrary = [path.join(documentsPath, 'ScriptMind')].find(existsSync);
  const libraryPath = TEST_ROOT ? path.join(TEST_ROOT, 'Library') : oldLibrary || path.join(documentsPath, 'KinoMind');
  const library = createStore(libraryPath, { ...core, ...pair });
  const io = createDocumentIO({ getWindow: () => mainWindow, library, core, documentsPath, testing: Boolean(TEST_ROOT) });
  const handlers = {
    list: library.list, load: library.load, save: library.save, remove: library.remove,
    import: io.importDocument, export: io.exportDocument, 'export-pdf': io.exportPdf, 'reveal-export': io.revealExport,
    'reveal-library': async () => {
      const folder = await library.ensureLibrary();
      if (!TEST_ROOT) {
        const error = await shell.openPath(folder);
        if (error) throw new Error(error);
      }
      return folder;
    },
  };
  for (const [command, run] of Object.entries(handlers)) {
    ipcMain.handle(`kinomind:${command}`, (event, ...args) => {
      if (!editorFrame(event)) throw new Error('The KinoMind editor is required.');
      return run(...args);
    });
  }
  ipcMain.on('kinomind:listening-for-close', event => {
    if (editorFrame(event)) rendererListensForClose = true;
  });
  ipcMain.on('kinomind:ready-to-close', (event, id, ok) => {
    if (editorFrame(event) && closeRequest?.id === id) finishClose(ok === true);
  });
  registerEditorSession();
  startUpdates();
  setupMenu();
  openWindow();
  app.on('activate', () => { if (!mainWindow) openWindow(); });
}

if (TEST_ROOT || app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => updater?.dispose());
  app.on('window-all-closed', () => { if (!MAC || TEST_ROOT) app.quit(); });
  app.whenReady().then(start).catch(error => {
    if (!TEST_ROOT) dialog.showErrorBox('KinoMind could not start', error.message);
    else console.error(error);
    app.exit(1);
  });
} else {
  app.quit();
}
