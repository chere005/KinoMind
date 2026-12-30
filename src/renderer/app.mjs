import { BLOCK_TYPES, coverPage, createBlock, createDocument, getStats, leftOut, normalizeDocument, splitSceneHeading, TYPE_ORDER } from '../core/screenplay.mjs';
import { createEditor } from './editor.mjs';
import { fillIcons, icon } from './icons.mjs';
import { buildPrintHtml } from './print.mjs';
import { createSample } from './sample.mjs';

const api = window.kinoMind;
const mac = api.platform === 'darwin';
const mod = mac ? '⌘' : 'Ctrl+';
const alt = mac ? '⌥' : 'Alt+';
const get = id => document.getElementById(id);
const workspace = get('workspace');
const paper = get('paper');
const dialog = get('dialog');
const dialogBody = get('dialog-body');
const findInput = get('find-input');
const outline = get('outline-list');
const toast = get('toast');
const prefs = localStorage;

let editor;
let current;
let isSaved = false;
let revision = 0;
let savedRevision = 0;
let saving;
let saveConflict;
let saveTimer;
let derivedTimer;
let toastTimer;
let exclusiveBusy = false;
let focusMode = false;
let outlineTab = 'scenes';
let outlineHidden = prefs.getItem('outline-hidden') === 'true';
let inspectorHidden = prefs.getItem('inspector-hidden') === 'true';
let outlineRows = [];
let sceneIds = [];
let dialogSource;
let dialogVersion = 0;
let focusAfterDialog = false;
let outlineKey;
let findPosition = { index: -1, total: 0 };
let appliedType;

document.body.classList.toggle('platform-mac', mac);
fillIcons(document);
applyTheme(prefs.getItem('theme') === 'light' ? 'light' : 'dark');
renderPanels();

function makeButton(text, className, glyph) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  if (glyph) button.innerHTML = icon(glyph);
  button.append(text);
  return button;
}

function makeElementButton(type, index) {
  const button = makeButton('', 'element-button');
  button.dataset.element = type;
  // Ten digits, so an eleventh type has no shortcut.
  const shortcut = index < 10 ? `${alt}${(index + 1) % 10}` : '';
  button.title = `Change to ${displayType(type)}${shortcut && ` · ${shortcut}`}`;
  button.innerHTML = `<span>${icon(type)}</span><span>${displayType(type)}</span>${shortcut && `<kbd>${shortcut}</kbd>`}`;
  return button;
}

function displayType(type) {
  return { scene: 'Scene heading', title: 'Title card' }[type] ?? BLOCK_TYPES[type].label;
}

get('element-buttons').replaceChildren(...TYPE_ORDER.map(makeElementButton));

function notify(message, error = false, exportedPath) {
  clearTimeout(toastTimer);
  const copy = Object.assign(document.createElement('span'), { textContent: message });
  toast.replaceChildren(copy);
  if (exportedPath) {
    const reveal = makeButton(mac ? 'Show in Finder' : 'Show file', 'toast-action');
    reveal.addEventListener('click', () => run(async () => {
      if (!await api.revealExport(exportedPath)) notify('This export is no longer available to reveal.', true);
    }));
    toast.append(reveal);
  }
  toast.dataset.state = error ? 'error' : 'success';
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, error || exportedPath ? 7500 : 3500);
}

function messageFor(error) {
  return (error?.message ?? String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

function saveStatus(state, label) {
  const button = get('save-status');
  const conflict = state === 'conflict';
  button.dataset.state = conflict ? 'error' : state;
  button.dataset.command = conflict ? 'reload-saved' : 'save';
  button.title = conflict ? 'Reload saved screenplay' : 'Save now';
  get('save-label').textContent = label;
}

function updateDocumentTitle() {
  for (const id of ['window-title', 'project-name', 'paper-title']) get(id).textContent = current.title;
  get('paper-author').textContent = current.author || 'Add a byline';
  document.title = `${current.title} · KinoMind`;
}

function changed() {
  revision++;
  if (saveConflict) return;
  saveStatus('saving', 'Saving…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { void flush(); }, 400);
}

async function flush(force = false) {
  clearTimeout(saveTimer);
  if (!current) return true;
  if (saving) return saving;
  if (saveConflict) {
    if (force) notify(saveConflict, true);
    return false;
  }
  if (savedRevision === revision && (isSaved || !force)) return true;
  saveStatus('saving', 'Saving…');
  saving = (async () => {
    try {
      do {
        const snapshot = current;
        const target = revision;
        await api.saveDocument(snapshot);
        savedRevision = target;
        isSaved = true;
      } while (savedRevision !== revision);
      saveStatus('saved', 'Saved locally');
      return true;
    } catch (error) {
      const message = messageFor(error);
      saveConflict = message.startsWith('The Fountain file changed outside KinoMind.') ? message : undefined;
      if (saveConflict) saveStatus('conflict', 'Reload saved screenplay');
      else saveStatus('error', 'Save failed · Retry');
      notify(message, true);
      return false;
    } finally {
      saving = undefined;
    }
  })();
  return saving;
}

function activate(documentData, saved, focus = false) {
  clearTimeout(saveTimer);
  clearTimeout(derivedTimer);
  current = normalizeDocument(documentData);
  revision = 0;
  savedRevision = 0;
  isSaved = saved;
  saveConflict = undefined;
  outlineKey = undefined;
  closeFind(false);
  if (editor) editor.setBlocks(current.blocks);
  else editor = createEditor(get('editor'), current.blocks, onEditorChange);
  prefs.setItem('last-document', current.id);
  updateDocumentTitle();
  saveStatus(saved ? 'saved' : 'new', saved ? 'Saved locally' : 'New draft');
  get('loading-state').hidden = true;
  paper.hidden = false;
  get('writing-scroll').scrollTop = 0;
  renderDerived();
  if (focus) editor.focus();
}

function onEditorChange(edited) {
  if (edited) {
    current = { ...current, blocks: editor.blocks };
    changed();
    clearTimeout(derivedTimer);
    derivedTimer = setTimeout(renderDerived, 75);
  } else {
    renderCurrent();
  }
}

function renderDerived() {
  if (!current) return;
  const { words, scenes, pages } = getStats(current);
  const number = new Intl.NumberFormat();
  const noteCount = current.blocks.filter(block => block.type === 'note').length;
  get('scene-count').textContent = scenes;
  get('note-count').textContent = noteCount;
  get('stats').replaceChildren(...[
    `${number.format(words)} ${words === 1 ? 'word' : 'words'}`,
    `${number.format(scenes)} ${scenes === 1 ? 'scene' : 'scenes'}`,
    `~${number.format(pages)} ${pages === 1 ? 'page' : 'pages'}`,
  ].map(text => Object.assign(document.createElement('span'), { textContent: text })));

  let scene = null;
  let sceneIndex = 0;
  sceneIds = [];
  const entries = [];
  for (const block of current.blocks) {
    if (block.type === 'scene' && block.text.trim()) {
      scene = block.id;
      sceneIndex++;
      const heading = splitSceneHeading(block.text);
      if (outlineTab === 'scenes') entries.push({ id: block.id, text: heading.text, marker: heading.number || String(sceneIndex).padStart(2, '0') });
    }
    if (block.type === 'note' && outlineTab === 'notes') entries.push({ id: block.id, text: block.text.trim() || 'Empty note' });
    sceneIds.push(scene);
  }
  const key = JSON.stringify([outlineTab, entries]);
  if (key !== outlineKey) {
    const focused = outline.contains(document.activeElement) ? document.activeElement.dataset.block : null;
    outlineKey = key;
    outlineRows = entries.map(entry => {
      const button = makeButton('', 'outline-item');
      button.dataset.block = entry.id;
      button.title = entry.text;
      const marker = document.createElement('span');
      marker.className = 'outline-index';
      if (entry.marker) marker.textContent = entry.marker;
      else marker.innerHTML = icon('note');
      const copy = Object.assign(document.createElement('span'), { className: 'outline-copy', textContent: entry.text });
      button.append(marker, copy);
      return button;
    });
    if (outlineRows.length) outline.replaceChildren(...outlineRows);
    else {
      const copy = outlineTab === 'scenes' ? 'Scene headings appear here as you write.' : 'Writer’s notes appear here as you add them.';
      outline.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty-copy', textContent: copy }));
    }
    if (focused) outlineRows.find(row => row.dataset.block === focused)?.focus();
  }
  renderCurrent();
  if (!get('find-bar').hidden && findInput.value) renderFind(editor.searchStatus());
}

function renderCurrent() {
  if (!editor) return;
  const active = editor.active;
  if (appliedType !== active.type) {
    appliedType = active.type;
    get('current-type').textContent = displayType(active.type);
    get('current-type-icon').innerHTML = icon(active.type);
    for (const button of document.querySelectorAll('[data-element]')) button.setAttribute('aria-pressed', String(button.dataset.element === active.type));
  }
  const target = outlineTab === 'scenes' ? sceneIds[active.index] : active.id;
  for (const row of outlineRows) row.setAttribute('aria-current', String(row.dataset.block === target));
  document.querySelector('[data-command="undo"]').disabled = !editor.canUndo;
  document.querySelector('[data-command="redo"]').disabled = !editor.canRedo;
}

function setOutlineTab(tab, focus = false) {
  outlineTab = tab;
  for (const button of document.querySelectorAll('[data-outline-tab]')) {
    const active = button.dataset.outlineTab === tab;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    if (active && focus) button.focus();
  }
  outline.setAttribute('aria-labelledby', tab === 'scenes' ? 'scenes-tab' : 'notes-tab');
  renderDerived();
}

function renderPanels() {
  workspace.classList.toggle('hide-outline', outlineHidden || focusMode);
  workspace.classList.toggle('hide-inspector', inspectorHidden || focusMode);
  document.body.classList.toggle('focus-mode', focusMode);
  for (const [command, pressed] of [['outline', !outlineHidden], ['inspector', !inspectorHidden], ['focus', focusMode]]) {
    document.querySelector(`[data-command="${command}"]`).setAttribute('aria-pressed', String(pressed));
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  prefs.setItem('theme', theme);
  const button = document.querySelector('[data-command="theme"]');
  const label = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon');
}

function openDialog(title, html, wide = false) {
  if (!dialog.open) {
    dialogSource = document.activeElement;
    focusAfterDialog = false;
  }
  const token = ++dialogVersion;
  get('dialog-title').textContent = title;
  dialogBody.innerHTML = html;
  dialog.classList.toggle('wide-dialog', wide);
  fillIcons(dialogBody);
  if (!dialog.open) dialog.showModal();
  dialogBody.querySelector('[autofocus]')?.focus();
  return token;
}

function closeDialog(focusWriting = false) {
  if (!dialog.open) return;
  focusAfterDialog = focusWriting;
  dialog.close();
  restoreDialogFocus();
}

function restoreDialogFocus() {
  if (dialog.open || !dialogSource) return;
  const source = dialogSource;
  dialogSource = undefined;
  if (focusAfterDialog) editor?.focus();
  else if (source.isConnected) source.focus();
}

dialog.addEventListener('close', restoreDialogFocus);
dialog.addEventListener('cancel', event => {
  if (exclusiveBusy) event.preventDefault();
});

function formHandler(callback) {
  const form = dialogBody.querySelector('form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await callback(new FormData(form), form);
    } catch (error) {
      const status = form.querySelector('.dialog-status');
      if (status && form.isConnected) {
        status.dataset.state = 'error';
        status.textContent = messageFor(error);
      } else notify(messageFor(error), true);
    } finally {
      if (submit.isConnected) submit.disabled = false;
    }
  });
  return form;
}

const cancelButton = '<button type="button" class="subtle-button" data-command="dialog-close">Cancel</button>';
const formStatus = '<p class="dialog-status" role="status"></p>';

function showTitle(newScript = false) {
  if (!current && !newScript) return;
  openDialog(newScript ? 'New screenplay' : 'Title page', `
    <form>
      <div class="form-fields">
        <label class="field"><span>Screenplay title</span><input name="title" placeholder="Untitled Screenplay" maxlength="180" autofocus></label>
        <label class="field"><span>Written by</span><input name="author" placeholder="Name or pen name" maxlength="140"></label>
      </div>
      <p class="dialog-hint" id="title-page-fields" hidden></p>${formStatus}
      <div class="dialog-actions">${cancelButton}<button class="primary-button" type="submit">${newScript ? 'Create screenplay' : 'Apply'}</button></div>
    </form>`);
  const form = formHandler(async data => {
    const title = String(data.get('title'));
    const author = String(data.get('author'));
    if (newScript) {
      const draft = createDocument({ title, author, blocks: [createBlock('scene')] });
      if (!await installDraft(draft)) return;
    } else {
      current = normalizeDocument({ ...current, title, author });
      updateDocumentTitle();
      changed();
    }
    closeDialog(true);
  });
  if (!newScript) {
    form.elements.title.value = current.title;
    form.elements.author.value = current.author;
    form.elements.title.select();
    const kept = coverPage(current).omitted;
    get('title-page-fields').hidden = !kept.length;
    get('title-page-fields').textContent = `Kept in the Fountain file: ${kept.join(', ')}.`;
  }
}

async function inExclusive(callback) {
  if (exclusiveBusy) return false;
  exclusiveBusy = true;
  try {
    return await callback();
  } finally {
    exclusiveBusy = false;
  }
}

async function installDraft(draft) {
  return inExclusive(async () => {
    if (!await flush()) return false;
    await api.saveDocument(draft);
    if (!await flush()) return false;
    activate(draft, true);
    return true;
  });
}

async function importScript() {
  const imported = await inExclusive(async () => {
    const draft = await api.importDocument();
    if (!draft || !await flush()) return false;
    await api.saveDocument(draft);
    if (!await flush()) return false;
    activate(draft, true);
    return true;
  });
  if (imported) {
    closeDialog(true);
    editor.focus();
    notify('Screenplay imported');
  }
}

function formatModified(row) {
  if (row.unreadable) return row.problem ?? 'File needs recovery';
  if (row.recovered) return 'Previous saved version';
  if (row.id === current?.id) return 'Open screenplay';
  const date = new Date(row.modifiedAt);
  return Number.isNaN(Number(date)) ? '' : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}

async function showLibrary() {
  const token = openDialog('Script library', `
    <div class="library-actions">
      <button type="button" class="primary-button" data-command="new"><span data-icon="plus"></span>New screenplay</button>
      <button type="button" class="subtle-button" data-command="open" title="Import a Fountain, KinoMind, or plain text file"><span data-icon="folder"></span>Import</button>
      <button type="button" class="icon-button" data-command="reveal-library" aria-label="Open library folder" title="Open library folder" data-icon="download"></button>
    </div>
    <input class="library-search" type="search" aria-label="Search script library" placeholder="Search screenplays" autofocus>
    <div class="library-list"><p class="dialog-hint">Loading screenplays…</p></div>`, true);
  await flush();
  const entries = await api.listDocuments();
  if (!dialog.open || token !== dialogVersion) return;
  const search = dialogBody.querySelector('.library-search');
  const list = dialogBody.querySelector('.library-list');
  function render() {
    const query = search.value.trim().toLocaleLowerCase();
    const visible = entries.filter(row => `${row.title} ${row.author ?? ''}`.toLocaleLowerCase().includes(query));
    if (!visible.length) {
      list.replaceChildren(Object.assign(document.createElement('p'), { className: 'dialog-hint', textContent: query ? 'No matching screenplays.' : 'Your library is empty.' }));
      return;
    }
    list.replaceChildren(...visible.map(row => {
      const line = document.createElement('div');
      line.className = 'library-row';
      const project = makeButton('', 'library-project');
      project.innerHTML = '<span></span><span class="library-project-copy"><strong></strong><small></small></span>';
      project.firstElementChild.innerHTML = icon(row.id === current?.id ? 'check' : 'file');
      project.querySelector('strong').textContent = row.title;
      project.querySelector('small').textContent = formatModified(row);
      project.disabled = Boolean(row.unreadable);
      project.addEventListener('click', () => run(() => switchTo(row)));
      const remove = makeButton('', 'icon-button', 'trash');
      remove.setAttribute('aria-label', `Move ${row.title} to Recently Deleted`);
      remove.title = 'Move to Recently Deleted';
      remove.addEventListener('click', () => showRemove(row));
      line.append(project, remove);
      return line;
    }));
  }
  search.addEventListener('input', render);
  render();
}

async function switchTo(row) {
  const switched = await inExclusive(async () => {
    if (row.id !== current?.id) {
      const documentData = await api.loadDocument(row.id);
      if (!await flush()) return false;
      activate(documentData, true);
    }
    return true;
  });
  if (switched) {
    closeDialog(true);
    if (row.recovered) notify('Opened the previous saved version.');
  }
}

function showReloadSaved() {
  if (!saveConflict) return;
  openDialog('Reload saved screenplay?', `
    <form>
      <p class="dialog-hint">Reloading opens the current Fountain file and discards your unsaved edits. To keep those edits, cancel and export a copy.</p>${formStatus}
      <div class="dialog-actions"><button type="button" class="subtle-button" data-command="dialog-close" autofocus>Cancel</button><button type="submit" class="primary-button">Reload screenplay</button></div>
    </form>`);
  formHandler(async () => {
    const reloaded = await inExclusive(async () => {
      activate(await api.loadDocument(current.id), true);
      return true;
    });
    if (reloaded) {
      closeDialog(true);
      notify('Reloaded saved screenplay');
    }
  });
}

function showRemove(row) {
  openDialog('Move screenplay to Recently Deleted?', `
    <form>
      <p class="dialog-hint" id="remove-confirmation"></p>${formStatus}
      <div class="dialog-actions"><button type="button" class="subtle-button" data-command="library" autofocus>Cancel</button><button type="submit" class="primary-button">Move screenplay</button></div>
    </form>`);
  get('remove-confirmation').textContent = `To recover “${row.title}”, import its Fountain file from the library’s Recently Deleted folder.`;
  formHandler(async () => {
    const removed = await inExclusive(async () => {
      if (!await flush()) return false;
      const isCurrent = row.id === current?.id;
      let fallback;
      if (isCurrent) {
        const rows = await api.listDocuments();
        const next = rows.find(entry => !entry.unreadable && entry.id !== row.id);
        fallback = next
          ? { document: await api.loadDocument(next.id), saved: true }
          : { document: createDocument({ blocks: [createBlock('scene')] }), saved: false };
      }
      await api.removeDocument(row.id);
      if (fallback) activate(fallback.document, fallback.saved);
      return true;
    });
    if (removed) {
      notify('Moved to Recently Deleted');
      await showLibrary();
    }
  });
}

function showFormats() {
  openDialog('Screenplay element', '<div class="dialog-formats"></div>');
  dialogBody.firstElementChild.append(...TYPE_ORDER.map(makeElementButton));
  for (const button of dialogBody.querySelectorAll('[data-element]')) {
    button.setAttribute('aria-pressed', String(button.dataset.element === editor.active.type));
  }
  const currentButton = dialogBody.querySelector(`[data-element="${editor.active.type}"]`);
  currentButton.focus();
}

function showScene() {
  openDialog('Build a scene', `
    <form>
      <div class="form-fields">
        <div class="form-row">
          <label class="field"><span>Setting</span><select name="setting"><option>INT.</option><option>EXT.</option><option>INT./EXT.</option><option>EST.</option></select></label>
          <label class="field"><span>Time of day</span><select name="time"><option>DAY</option><option>NIGHT</option><option>DAWN</option><option>DUSK</option><option>CONTINUOUS</option><option>LATER</option><option value="">Unspecified</option></select></label>
        </div>
        <label class="field"><span>Location</span><input name="location" placeholder="Roadside diner" required maxlength="150" autofocus></label>
        <p class="scene-preview" aria-live="polite"></p>
      </div>${formStatus}
      <div class="dialog-actions">${cancelButton}<button type="submit" class="primary-button">Insert scene</button></div>
    </form>`);
  function preview(data) {
    const location = String(data.get('location')).trim().toUpperCase();
    const time = data.get('time');
    return `${data.get('setting')} ${location || 'LOCATION'}${time ? ` – ${time}` : ''}`;
  }
  const form = formHandler(data => {
    if (!String(data.get('location')).trim()) throw new Error('Enter the location for this scene.');
    editor.insert([createBlock('scene', preview(data)), createBlock('action')]);
    closeDialog(true);
  });
  const update = () => { form.querySelector('.scene-preview').textContent = preview(new FormData(form)); };
  form.addEventListener('input', update);
  update();
}

function showInsert(type) {
  const note = type === 'note';
  const label = note ? 'Writer’s note' : 'Timestamp';
  openDialog(label, `
    <form>
      <label class="field"><span>${label}</span>
        ${note ? '<textarea name="entry" placeholder="A reminder about this moment…" maxlength="12000" required autofocus></textarea>'
          : '<input name="entry" placeholder="00:00:00 or 2:14 A.M." maxlength="100" required autofocus>'}
      </label>${formStatus}
      <div class="dialog-actions">${cancelButton}<button type="submit" class="primary-button">Insert ${note ? 'note' : 'timestamp'}</button></div>
    </form>`);
  formHandler(data => {
    const text = String(data.get('entry')).trim();
    if (!text) throw new Error(note ? 'Enter a note to insert.' : 'Enter a timestamp to insert.');
    editor.insert([createBlock(type, text), createBlock('action')]);
    closeDialog(true);
  });
}

function showExport() {
  openDialog('Export screenplay', `
    <form>
      <div class="export-choices" role="group" aria-label="File format">
        <label class="export-choice"><input type="radio" name="format" value="pdf" checked autofocus> PDF</label>
        <label class="export-choice"><input type="radio" name="format" value="fountain"> Fountain</label>
        <label class="export-choice"><input type="radio" name="format" value="fdx"> Final Draft</label>
        <label class="export-choice"><input type="radio" name="format" value="kinomind"> KinoMind pair</label>
      </div>
      <div class="export-options">
        <label><input name="cover" type="checkbox" checked> Include title page</label>
        <label><input name="numbers" type="checkbox"> Show scene numbers</label>
        <label><input name="notes" type="checkbox"> Include writer’s notes</label>
      </div>
      <p class="dialog-hint" id="export-description">US Letter screenplay PDF.</p>
      <p class="dialog-hint" id="export-left-out" role="status" hidden></p>${formStatus}
      <div class="dialog-actions">${cancelButton}<button type="submit" class="primary-button" id="export-submit">Export file</button></div>
    </form>`);
  const descriptions = {
    pdf: 'US Letter screenplay PDF.',
    fountain: 'Standalone plain-text screenplay with writer’s notes.',
    fdx: 'Editable screenplay for Final Draft and compatible apps.',
    kinomind: 'A Fountain screenplay and its KinoMind metadata file. Keep the files together.',
  };
  const form = formHandler(async (data, formElement) => {
    const format = String(data.get('format'));
    const token = dialogVersion;
    const status = formElement.querySelector('.dialog-status');
    status.textContent = 'Preparing export…';
    status.dataset.state = '';
    const result = format === 'pdf'
      ? await api.exportPdf(buildPrintHtml(current, { titlePage: data.has('cover'), sceneNumbers: data.has('numbers'), includeNotes: data.has('notes') }), current.title)
      : await api.exportDocument(current, format);
    if (token !== dialogVersion || !dialog.open) return;
    if (result.canceled) { status.textContent = ''; return; }
    closeDialog();
    notify(`Exported ${{ pdf: 'PDF', fountain: 'Fountain', fdx: 'Final Draft', kinomind: 'KinoMind pair' }[format]}`, false, result.path);
  });
  function describe() {
    const data = new FormData(form);
    const format = data.get('format');
    form.querySelector('.export-options').hidden = format !== 'pdf';
    get('export-description').textContent = descriptions[format];
    const missing = leftOut(current, format, { titlePage: data.has('cover') });
    get('export-left-out').hidden = !missing.length;
    get('export-left-out').textContent = missing.length
      ? `This file will leave out: ${missing.join('; ')}. A Fountain export keeps everything.` : '';
    get('export-submit').textContent = missing.length ? 'Export without these' : format === 'kinomind' ? 'Export pair' : 'Export file';
  }
  form.addEventListener('change', describe);
  describe();
}

function showShortcuts() {
  const rows = [
    ['New screenplay', `${mod}N`], ['Import screenplay', `${mod}O`], ['Save', `${mod}S`],
    ['Find in screenplay', `${mod}F`], ['Export screenplay', `${mod}${mac ? '⇧' : 'Shift+'}E`],
    ['Undo', `${mod}Z`], ['Redo', mac ? '⌘⇧Z' : 'Ctrl+Y'],
    ['Next element type', 'Tab'], ['Previous element type', 'Shift+Tab'],
    ['Choose element type', `${alt}1–9, 0`], ['New screenplay element', 'Enter'],
    ['Line break within an element', 'Shift+Enter'],
    ['Toggle focus mode', `${mod}${mac ? '⇧' : 'Shift+'}F`],
    ['Leave the editor, focus mode, or search', 'Esc'],
  ];
  openDialog('Keyboard shortcuts', `<dl class="shortcut-list">${rows.map(([label, key]) => `<dt>${label}</dt><dd><kbd>${key}</kbd></dd>`).join('')}</dl>`);
}

function renderFind(position) {
  findPosition = position;
  get('find-count').textContent = findInput.value ? (position.total ? `${position.index + 1} of ${position.total}` : 'No matches') : '';
  for (const command of ['find-prev', 'find-next']) document.querySelector(`[data-command="${command}"]`).disabled = !position.total;
}

function showFind() {
  get('find-bar').hidden = false;
  document.querySelector('[data-command="find"]').setAttribute('aria-expanded', 'true');
  renderFind(findPosition);
  findInput.select();
  findInput.focus();
}

function closeFind(focus = true) {
  if (get('find-bar').hidden) return;
  get('find-bar').hidden = true;
  document.querySelector('[data-command="find"]').setAttribute('aria-expanded', 'false');
  findInput.value = '';
  if (editor) renderFind(editor.search(''));
  if (focus) editor?.focus();
}

function search(delta = 0) {
  if (editor) renderFind(editor.search(findInput.value, delta));
}

findInput.addEventListener('input', () => search());
findInput.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    search(event.shiftKey ? -1 : 1);
  }
});

function run(work) {
  Promise.resolve().then(work).catch(error => notify(messageFor(error), true));
}

function historyCommand(command) {
  if (document.activeElement?.matches('input, textarea')) document.execCommand(command);
  else if (!dialog.open) editor[command]();
}

const commands = {
  library: showLibrary,
  new: () => showTitle(true),
  open: importScript,
  save: () => flush(true),
  'reload-saved': showReloadSaved,
  title: () => showTitle(),
  scene: showScene,
  timestamp: () => showInsert('timestamp'),
  note: () => showInsert('note'),
  formats: showFormats,
  export: showExport,
  undo: () => historyCommand('undo'),
  redo: () => historyCommand('redo'),
  find: showFind,
  'find-prev': () => search(-1),
  'find-next': () => search(1),
  'find-close': () => closeFind(),
  'dialog-close': () => closeDialog(),
  'reveal-library': () => api.revealLibrary(),
  focus: () => {
    focusMode = !focusMode;
    renderPanels();
    editor?.focus();
  },
  outline: () => {
    outlineHidden = !outlineHidden;
    prefs.setItem('outline-hidden', outlineHidden);
    renderPanels();
  },
  inspector: () => {
    inspectorHidden = !inspectorHidden;
    prefs.setItem('inspector-hidden', inspectorHidden);
    renderPanels();
  },
  theme: () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'),
  shortcuts: showShortcuts,
};

const commandsWithoutDocument = new Set(['library', 'new', 'open', 'shortcuts', 'theme', 'outline', 'inspector', 'dialog-close', 'reveal-library']);
function perform(command) {
  if (exclusiveBusy && ['dialog-close', 'library', 'new', 'open', 'export', 'shortcuts', 'reload-saved'].includes(command)) return;
  if (Object.hasOwn(commands, command) && (editor || commandsWithoutDocument.has(command))) run(commands[command]);
}

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.command) perform(button.dataset.command);
  if (button.dataset.block) editor?.goTo(button.dataset.block);
  if (button.dataset.outlineTab) setOutlineTab(button.dataset.outlineTab);
  if (button.dataset.element && editor) {
    editor.setType(button.dataset.element);
    if (dialog.open) closeDialog(true);
  }
});
document.querySelector('[role="tablist"]').addEventListener('keydown', event => {
  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    setOutlineTab(event.key === 'Home' ? 'scenes' : event.key === 'End' ? 'notes' : outlineTab === 'scenes' ? 'notes' : 'scenes', true);
  }
});

document.addEventListener('keydown', event => {
  if (event.isComposing || dialog.open || !editor) return;
  if (event.key === 'Escape') {
    if (!get('find-bar').hidden) perform('find-close');
    else if (focusMode) perform('focus');
    else if (get('editor').contains(document.activeElement)) document.querySelector('[data-command="formats"]').focus();
    return;
  }
  if ((mac ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    perform(event.shiftKey ? 'focus' : 'find');
  }
  if (get('editor').contains(document.activeElement) && event.altKey && !event.metaKey && !event.ctrlKey && /^Digit[0-9]$/.test(event.code)) {
    event.preventDefault();
    editor.setType(TYPE_ORDER[(Number(event.code.at(-1)) + 9) % 10]);
  }
});

api.onCommand(perform);
api.onBeforeClose(async id => {
  api.readyToClose(id, await flush());
});

async function boot() {
  const entries = await api.listDocuments();
  const last = prefs.getItem('last-document');
  const readable = entries.filter(row => !row.unreadable);
  const first = readable.find(row => row.id === last) ?? readable[0];
  if (first) {
    activate(await api.loadDocument(first.id), true);
    if (first.recovered) notify('Opened the previous saved version.');
  } else if (!entries.length && !prefs.getItem('sample-created')) {
    const sample = createSample();
    await api.saveDocument(sample);
    activate(sample, true);
  } else {
    activate(createDocument({ blocks: [createBlock('scene')] }), false);
  }
  if (entries.some(row => row.unreadable)) notify('Some screenplays need recovery. Open the script library for details.', true);
  prefs.setItem('sample-created', 'true');
}

boot().catch(error => {
  get('loading-state').textContent = 'The library could not be opened.';
  notify(messageFor(error), true);
});
