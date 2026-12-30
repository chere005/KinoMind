// Everything KinoMind can open must survive import, edit, save, reopen and export. Runs with `npm test`, so in every release lane.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as core from '../src/core/screenplay.mjs';
import * as pair from '../src/core/fountain-pair.mjs';
import { buildPrintHtml } from '../src/renderer/print.mjs';

const require = createRequire(import.meta.url);
// The file dialogs are never reached: test sessions take their paths from the environment.
require.cache[require.resolve('electron')] = { exports: {}, loaded: true };
const { createDocumentIO } = require('../src/main/document-io.cjs');
const { createStore } = require('../src/main/storage.cjs');

const TITLE_PAGE = [
  'Format: Screenplay',
  'Title:', '    The Long Night', '    A Story in Two Parts',
  'Credit: Story and screenplay by',
  'Authors:', '    Ada Bell', '    Bo Crane',
  'Source: From "The Night": a novel',
  'Notes: Keep [[brackets]], /* stars */ and C:\\take as typed',
  'Draft date: 1/20/2027',
  'Date: 2027',
  'Contact:', '    Bell & Crane', '    12 Example Road', '    Phone: 555-0100',
  'Copyright: (c) 2027',
  'Revision: Blue',
  'Watermark:',
  'Episode Name: Pilot',
].join('\n');

const BODY = [
  '/* Opening remark', '', 'EXT. CUT SCENE - DAY', '', 'BO', 'Nobody hears this. */', '',
  '# Act One', '', '#Untitled Sequence', '', '= They get ready TO: leave.', '',
  'INT. KITCHEN - NIGHT #12A#', '',
  'Bo waits./* Too slow? */', 'The clock **stops**. She types \\*9765\\* into \\\\server\\share.', '',
  '~Oh, the night is long', '~and the road is TO:', '',
  '===', '',
  'ADA ^/* or Bo? */', '(softly)', 'Did you /* not */ hear it?', '~La la la', '',
  '[[A note', '  ', 'in two parts]]', '',
  '> THE END <', '', '> FADE OUT.', '',
  '/* Closing */', '', 'An open [[ bracket.', '', 'The real[[note]] one.', '', 'An open /* comment.', '',
].join('\n');

const SOURCE = `${TITLE_PAGE}\n\n${BODY}`;
const REMARKS = [' Opening remark\n\nEXT. CUT SCENE - DAY\n\nBO\nNobody hears this. ', ' Too slow? ', ' or Bo? ', ' not ', ' Closing '];

const content = ({ title, author, titlePage, blocks }) => ({ title, author, titlePage, blocks: blocks.map(({ type, text }) => [type, text]) });
const header = fountain => fountain.slice(0, fountain.indexOf('\n\n'));
const remarks = fountain => [...fountain.matchAll(/\/\*([\s\S]*?)\*\//g)].map(([, text]) => text);

async function fixture(t) {
  const root = await mkdtemp(path.join(process.env.KINO_MIND_FIXTURES || tmpdir(), 'kinomind-round-trip-'));
  const saved = { ...process.env };
  process.env.KINO_MIND_TEST_EXPORT_DIR = path.join(root, 'Exports');
  t.after(async () => {
    for (const name of ['KINO_MIND_TEST_EXPORT_DIR', 'KINO_MIND_TEST_IMPORT']) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    await rm(root, { recursive: true, force: true });
  });
  const open = () => createStore(path.join(root, 'Library'), { ...core, ...pair });
  const io = createDocumentIO({ getWindow: () => null, library: open(), core, documentsPath: root, testing: true });
  const incoming = path.join(root, 'Incoming');
  await mkdir(incoming);
  return {
    open, io,
    file: id => path.join(root, 'Library', 'Screenplays', `${id}.fountain`),
    async importFile(name, bytes) {
      process.env.KINO_MIND_TEST_IMPORT = path.join(incoming, name);
      await writeFile(process.env.KINO_MIND_TEST_IMPORT, bytes);
      return io.importDocument();
    },
    async importExport(file) {
      process.env.KINO_MIND_TEST_IMPORT = file;
      return io.importDocument();
    },
  };
}

test('an imported Fountain file keeps its title page, boneyard and structure through save, reopen and export', async t => {
  const { open, io, file, importFile } = await fixture(t);
  const imported = await importFile('night.fountain', SOURCE);
  assert.equal(imported.title, 'The Long Night A Story in Two Parts');
  assert.equal(imported.author, 'Ada Bell Bo Crane');
  await open().save(imported);
  const reopened = await open().load(imported.id);
  assert.deepEqual(reopened, imported);
  const { path: exported } = await io.exportDocument(reopened, 'fountain');
  for (const written of [await readFile(file(imported.id), 'utf8'), await readFile(exported, 'utf8')]) {
    assert.equal(header(written), TITLE_PAGE);
    assert.deepEqual(remarks(written.slice(header(written).length)), REMARKS);
    for (const line of ['# Act One', '#Untitled Sequence', '= They get ready TO: leave.', '===', '~Oh, the night is long', '~and the road is TO:', '~La la la', '[[note]]']) {
      assert.ok(written.split('\n').includes(line), line);
    }
    assert.ok(written.includes('types \\*9765\\* into'));
    assert.deepEqual(content(core.importFountain(written)), content(imported));
  }
  assert.deepEqual(content(imported).blocks, [
    ['boneyard', REMARKS[0]], ['note', '# Act One'], ['note', '#Untitled Sequence'], ['note', '= They get ready TO: leave.'],
    ['scene', 'INT. KITCHEN - NIGHT #12A#'],
    ['action', 'Bo waits.'], ['boneyard', ' Too slow? '],
    ['action', 'The clock **stops**. She types \\*9765\\* into \\\\server\\share.'],
    ['action', '~Oh, the night is long\n~and the road is TO:'], ['note', '==='],
    ['character', 'ADA ^'], ['boneyard', ' or Bo? '], ['parenthetical', '(softly)'],
    ['dialogue', 'Did you  hear it?'], ['boneyard', ' not '], ['dialogue', '~La la la'],
    ['note', 'A note\n\nin two parts'], ['title', 'THE END'], ['transition', 'FADE OUT.'],
    ['boneyard', ' Closing '], ['action', 'An open [[ bracket.'], ['action', 'The real one.'], ['note', 'note'],
    ['action', 'An open /* comment.'],
  ]);
});

test('a library file edited in another program keeps everything at the next save', async t => {
  const { open, file } = await fixture(t);
  const library = open();
  const draft = core.createDocument({ title: 'Draft', author: 'Ada Bell', blocks: [core.createBlock('action', 'Rain.')] });
  await library.save(draft);
  await writeFile(file(draft.id), SOURCE.replaceAll('\n', '\r\n'));
  const edited = await library.load(draft.id);
  edited.blocks.push(core.createBlock('action', 'One more line.'));
  await library.save(edited);
  const written = await readFile(file(draft.id), 'utf8');
  assert.equal(header(written), TITLE_PAGE);
  assert.deepEqual(remarks(written.slice(header(written).length)), REMARKS);
  assert.match(written, /One more line\./);
  assert.deepEqual(await open().load(draft.id), edited);
});

test('editing the title or author changes that field only', async t => {
  const { open, file, importFile } = await fixture(t);
  const library = open();
  const imported = await importFile('night.fountain', SOURCE);
  const save = async changes => {
    await library.save(core.normalizeDocument({ ...imported, ...changes }));
    return header(await readFile(file(imported.id), 'utf8'));
  };
  const title = TITLE_PAGE.replace('Title:\n    The Long Night\n    A Story in Two Parts', 'Title: Dawn');
  assert.equal(await save({ title: 'Dawn' }), title);
  assert.equal(await save({ author: 'Cy Dunn' }), TITLE_PAGE.replace('Authors:\n    Ada Bell\n    Bo Crane', 'Authors: Cy Dunn'));
  assert.equal(await save({ author: '' }), TITLE_PAGE.replace('Authors:\n    Ada Bell\n    Bo Crane', 'Authors:'));
  assert.equal(await save({ title: ` ${imported.title} ` }), TITLE_PAGE);

  const bare = await importFile('bare.fountain', 'Source: A poem\n\nRain.');
  assert.equal(header(pair.encodePair(bare).fountain), 'Title: bare\nSource: A poem');
  assert.equal(header(pair.encodePair({ ...bare, author: 'Ada' }).fountain), 'Title: bare\nAuthor: Ada\nSource: A poem');
  // No credit line is made up for an imported author.
  assert.equal(header(pair.encodePair(await importFile('two.fountain', 'Title: Two\nAuthor: Ada\n\nRain.')).fountain), 'Title: Two\nAuthor: Ada');
});

test('a script without a title page keeps its first lines in the script', () => {
  for (const [source, type, text] of [
    ['FADE IN:\n\nRain.', 'transition', 'FADE IN:'], ['Remember: rain.\n\nMore.', 'action', 'Remember: rain.'],
    ['Title: X\nFADE IN:\n\nRain.', 'transition', 'FADE IN:'],
  ]) {
    const [first] = core.importFountain(source).blocks;
    assert.deepEqual([first.type, first.text], [type, text]);
  }
});

test('every element survives every save path unchanged', async t => {
  const { open, io, importExport } = await fixture(t);
  const texts = ['Plain', 'Two\nlines', '', '  Space around  ', '/* literal */ and [[literal]] \\ end\\', 'a */ b *\\/ c *', '/start', '\n\n', 'Café 🎬', '~lyric', '# Act', '=== ', '\\*star\\*', '(aside)', '@at'];
  const blocks = Object.keys(core.BLOCK_TYPES).flatMap(type => texts.map(text => core.createBlock(type, text)));
  // Each type also directly after a cue and before speech.
  for (const type of Object.keys(core.BLOCK_TYPES)) {
    for (const [each, text] of [['character', 'ADA'], [type, 'In between'], ['dialogue', 'Speech.\n']]) blocks.push(core.createBlock(each, text));
  }
  const fields = [['Title', 'All\nof it'], ['Credit', 'by'], ['Author', 'A\nB'], ['Source', ''], ['Contact', 'C:\\x\\\n\\*D'], ['Own key', 'E: f']];
  for (const titlePage of [undefined, fields.map(([key, value]) => ({ key, value }))]) {
    const document = core.createDocument({ title: 'All of it', author: 'A B', blocks, titlePage });
    if (titlePage) assert.deepEqual(document.titlePage, titlePage);
    await open().save(document);
    assert.deepEqual(await open().load(document.id), document);
    await open().save({ ...document, title: 'Newer' });
    assert.deepEqual((await open().load(document.id)).blocks, document.blocks);
    const { path: exported } = await io.exportDocument(document, 'kinomind');
    assert.deepEqual(await importExport(exported).then(({ id, ...rest }) => rest), (({ id, ...rest }) => rest)(document));
    const removed = await open().remove(document.id);
    assert.deepEqual((await importExport(removed.path)).blocks, document.blocks);
  }
});

test('a plain Fountain copy keeps the words of every element in order', () => {
  const words = document => document.blocks.map(({ text }) => text).join(' ').match(/w\d+/g);
  const wrap = [text => text, text => `/*${text}*/`, text => `[[${text}]]`, text => `# ${text}`, text => `= ${text}`, text => `~${text}`,
    text => `!${text}`, text => `@${text}`, text => `.${text}`, text => `> ${text}`, text => `> ${text} <`, text => `(${text})`,
    text => `**${text}**`, text => `INT. ${text}`, text => text.toUpperCase().replace('W', 'w'), text => `/*${text}\n\n${text}*/`, text => `===\n${text}`];
  let seed = 7;
  const random = limit => (seed = seed * 48271 % 2147483647) % limit;
  for (let round = 0; round < 400; round += 1) {
    let count = 0;
    let source = '';
    for (let index = 0; index < 12; index += 1) source += wrap[random(wrap.length)](`w${count += 1}`) + ['\n', '\n\n', ' ', '\n  \n'][random(4)];
    const first = core.importFountain(source);
    assert.deepEqual(new Set(words(first)), new Set(source.match(/w\d+/g)), source);
    const again = core.importFountain(pair.encodePair(first).fountain);
    assert.deepEqual(words(again), words(first), source);
    assert.deepEqual(words(core.importFountain(pair.encodePair(again).fountain)), words(first), source);
  }
});

test('boneyard text stays out of the PDF, Final Draft file and counts, and the app names what is left out', async t => {
  const { importFile } = await fixture(t);
  const document = await importFile('night.fountain', SOURCE);
  const html = buildPrintHtml(document, { includeNotes: true, sceneNumbers: true });
  const fdx = core.exportFDX(document);
  for (const output of [html, fdx]) {
    assert.doesNotMatch(output, /Opening remark|CUT SCENE|Nobody hears|Too slow|or Bo\?|Closing/);
    assert.match(output, /Story and screenplay by/);
  }
  assert.match(html, /<p class="character page-break">ADA/);
  assert.doesNotMatch(html, /===/);
  const withoutRemarks = { ...document, blocks: document.blocks.filter(({ type }) => type !== 'boneyard') };
  assert.deepEqual(core.getStats(document), core.getStats(withoutRemarks));

  const fields = 'Format, Source, Notes, Draft date, Date, Contact, Copyright, Revision and Episode Name from the title page';
  assert.deepEqual(core.leftOut(document, 'pdf'), [fields, '5 boneyard comments']);
  assert.deepEqual(core.leftOut(document, 'pdf', { titlePage: false }), ['5 boneyard comments']);
  document.blocks.push(core.createBlock('action', 'Bell\u0007 rings\ud800.'));
  assert.deepEqual(core.leftOut(document, 'fdx'), [fields, '5 boneyard comments', '2 control characters']);
  assert.deepEqual(core.leftOut(document, 'fountain'), []);
  assert.deepEqual(core.leftOut(core.createDocument({ title: 'A', author: 'B' }), 'fdx'), []);
});

test('a file that is not UTF-8 text is refused, not opened with its letters replaced', async t => {
  const { open, file, importFile } = await fixture(t);
  const latin = Buffer.from('Title: Caf\xe9\n\nRain.', 'latin1');
  const refused = /not plain UTF-8 text/;
  await assert.rejects(importFile('latin.fountain', latin), refused);
  await assert.rejects(importFile('wide.txt', Buffer.from('Rain.', 'utf16le')), refused);

  const library = open();
  const draft = core.createDocument({ title: 'Draft' });
  await library.save(draft);
  await writeFile(file(draft.id), latin);
  await assert.rejects(library.save({ ...draft, title: 'Mine' }), /changed outside KinoMind/);
  await assert.rejects(open().save({ ...draft, title: 'Mine' }), refused);
  await assert.rejects(library.load(draft.id), refused);
  assert.deepEqual(await readFile(file(draft.id)), latin);
  const [row] = await library.list();
  assert.equal(row.unreadable, true);
  assert.match(row.problem, refused);
  const removed = await library.remove(draft.id);
  assert.deepEqual(await readFile(removed.path), latin);
  assert.deepEqual(await readdir(path.dirname(file(draft.id))), []);
});
