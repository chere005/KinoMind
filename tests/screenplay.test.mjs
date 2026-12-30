import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BLOCK_TYPES, TYPE_ORDER, createBlock, createDocument, exportFDX, formatParenthetical,
  getStats, importFountain, inferBlockType, nextBlockType, normalizeDocument, splitSceneHeading,
} from '../src/core/screenplay.mjs';
import { encodePair } from '../src/core/fountain-pair.mjs';

const elements = (document) => document.blocks.map(({ type, text }) => [type, text]);
const script = (blocks, metadata) => createDocument({ ...metadata, blocks: blocks.map(([type, text]) => createBlock(type, text)) });

test('native documents preserve content and repair identifiers without mutating the input', () => {
  const original = {
    version: 1,
    id: 'draft_1',
    title: '  A Story\r\n in Two Parts ',
    blocks: [
      { id: 'one', type: 'scene', text: 'ext. woods - day' },
      { id: 'one', type: 'action', text: 'Indents  \r\n  stay.' },
      { id: '../escape', type: 'note', text: 'A\0B' },
    ],
  };
  const document = normalizeDocument(original);
  assert.equal(document.id, 'draft_1');
  assert.equal(document.title, 'A Story in Two Parts');
  assert.equal(document.author, '');
  assert.equal(document.blocks[0].id, 'one');
  assert.equal(new Set(document.blocks.map(({ id }) => id)).size, 3);
  assert.match(document.blocks[2].id, /^[a-f\d-]{36}$/);
  assert.deepEqual(elements(document), [['scene', 'ext. woods - day'], ['action', 'Indents  \n  stay.'], ['note', 'AB']]);
  assert.equal(original.blocks[1].id, 'one');
  assert.deepEqual(normalizeDocument(document), document);
});

test('native documents reject corrupt formats and provide a blank writing block', () => {
  const blank = createDocument();
  assert.equal(blank.title, 'Untitled Screenplay');
  assert.deepEqual(elements(blank), [['action', '']]);
  assert.notEqual(createDocument().id, blank.id);
  for (const corrupt of [
    null, { blocks: [] }, { version: 2, blocks: [] }, { version: 1, blocks: {} },
    { version: 1, blocks: [], author: [] }, { version: 1, blocks: Array(1) },
    { version: 1, blocks: [{ type: 'constructor', text: '' }] },
    { version: 1, blocks: [{ type: ['action'], text: '' }] },
    { version: 1, blocks: [{ type: 'action', text: 42 }] },
  ]) {
    assert.throws(() => normalizeDocument(corrupt), TypeError);
  }
  assert.throws(() => createBlock('toString'), TypeError);
});

test('typing shortcuts recognize screenplay cues and predict a useful next element', () => {
  assert.deepEqual(TYPE_ORDER, Object.keys(BLOCK_TYPES));
  for (const [text, before, type] of [
    ['int./ext. CAR - NIGHT', 'action', 'scene'], ['I/E FRONT GATE', 'action', 'scene'],
    ['MICAH (on the phone)', 'action', 'character'], ['@McClane', 'action', 'character'],
    ['The call dropped.', 'character', 'dialogue'], ['(into the receiver)', 'dialogue', 'parenthetical'],
    ['CUT TO:', 'action', 'transition'], ['CLOSE ON THE LOCK', 'action', 'shot'],
    ['01:03:05:11', 'action', 'timestamp'], ['02:14 A.M.', 'action', 'timestamp'],
    ['> FOUR YEARS AGO <', 'action', 'title'],
    ['[[find a location]]', 'action', 'note'], ['!NO EXIT', 'action', 'action'],
  ]) {
    assert.equal(inferBlockType(text, before), type, text);
  }
  assert.equal(nextBlockType('scene', 'EXT. ROAD - DAY'), 'action');
  assert.equal(nextBlockType('character', 'MICAH'), 'dialogue');
  assert.equal(nextBlockType('parenthetical', '(quietly)'), 'dialogue');
  assert.equal(nextBlockType('dialogue', 'Hello.'), 'action');
  assert.equal(nextBlockType('character', '  '), 'action');
});

test('Fountain import recognizes title pages, dialogue continuity, notes, scene numbers and comments', () => {
  const source = '\uFEFF' + [
    'Title:', '   The Last Broadcast', 'Authors: Alex & Rene', 'Draft date: 11/10/2026', '',
    'int. communications room - night #4B#', '', 'Sparks cross the board.[[Find a practical effect.]]', '',
    'NIA (into the radio)', 'I heard you.', '  ', 'Can you still hear me?', '(quietly)', 'Do you copy?', '',
    'JULES (off-screen) ^', 'I copy.', '', '/*', 'EXT. DELETED SCENE - DAY', '*/', '',
    'CUT TO:', '', '> THE END <', '',
  ].join('\r\n');
  const document = importFountain(source);
  assert.equal(document.title, 'The Last Broadcast');
  assert.equal(document.author, 'Alex & Rene');
  assert.deepEqual(elements(document), [
    ['scene', 'int. communications room - night #4B#'], ['action', 'Sparks cross the board.'],
    ['note', 'Find a practical effect.'], ['character', 'NIA (into the radio)'],
    ['dialogue', 'I heard you.\n\nCan you still hear me?'], ['parenthetical', '(quietly)'],
    ['dialogue', 'Do you copy?'], ['character', 'JULES (off-screen) ^'], ['dialogue', 'I copy.'],
    ['boneyard', '\nEXT. DELETED SCENE - DAY\n'], ['transition', 'CUT TO:'], ['title', 'THE END'],
  ]);
  assert.deepEqual(splitSceneHeading(document.blocks[0].text), { text: 'int. communications room - night', number: '4B' });
  assert.deepEqual(splitSceneHeading('INT. AHMED’S HOUSE - NIGHT #I-1. #'), { text: 'INT. AHMED’S HOUSE - NIGHT #I-1. #', number: null });
  assert.equal(importFountain('Standalone action.', 'Imported Draft').title, 'Imported Draft');
});

test('Fountain keeps the script, production details, multiline action, and notes editable on reimport', () => {
  const document = script([
    ['title', 'A Silent Film'], ['timestamp', '01:13:20'], ['scene', 'THE CRANE VIEW'],
    ['action', 'The room goes dark.\n\n  Footsteps echo in.'], ['shot', 'CLOSE ON THE DIAL'],
    ['character', 'MacLeod'], ['parenthetical', '(whispering)'], ['dialogue', 'Wait!\n\nDo you hear that?'],
    ['transition', 'FADE OUT.'], ['note', 'Check the timing ]].\n\nWhole-team notes \\ post.'],
  ], { title: 'The Last Broadcast', author: 'Alex & Rene' });
  const fountain = encodePair(document).fountain;
  assert.match(fountain, /^Title: The Last Broadcast\nCredit: Written by\nAuthor: Alex & Rene/m);
  assert.match(fountain, /\n\.THE CRANE VIEW\n/);
  assert.match(fountain, /\n@MacLeod\n\(whispering\)\nWait!\n {2}\nDo you hear that\?/);
  assert.match(fountain, /\n> FADE OUT\.\n/);
  const imported = importFountain(fountain);
  assert.deepEqual(elements(imported), elements(document));
  assert.notEqual(imported.id, document.id);
  assert.equal(imported.title, document.title);
  assert.equal(imported.author, document.author);
});

test('Fountain preserves standalone notes resembling markers and treats unfinished markers as text', () => {
  const document = script([['note', 'ScriptMind shot'], ['note', 'ScriptMind undefined'], ['action', 'The scene ends.']]);
  assert.deepEqual(elements(importFountain(encodePair(document).fountain)), elements(document));
  const unfinished = '[['.repeat(10000) + 'check this later';
  assert.deepEqual(elements(importFountain(unfinished)), [['action', unfinished]]);
});

test('FDX preserves screenplay styles, safely escapes XML, and attaches writing notes', () => {
  const document = script([
    ['note', 'Starting note'], ['scene', 'INT. PIER – NIGHT #4B#'],
    ['action', 'Café & <pier> \u0001 🎬'], ['note', 'Check <take>'], ['character', 'NIA'],
    ['parenthetical', 'urgently'], ['dialogue', '“This is it.”'], ['shot', 'ON THE WATER'],
    ['timestamp', '00:40'], ['title', 'THE END'], ['transition', 'FADE OUT.'], ['note', ''],
  ], { title: 'A <B> & C', author: 'Ada O\'Reilly' });
  const fdx = exportFDX(document);
  assert.match(fdx, /<FinalDraft DocumentType="Script" Template="No" Version="1">/);
  assert.match(fdx, /Type="Scene Heading" Number="4B">\s*<Text>INT\. PIER – NIGHT<\/Text>\s*<ScriptNote><Paragraph><Text>Starting note<\/Text>/);
  assert.match(fdx, /<Text>Café &amp; &lt;pier&gt;  🎬<\/Text>\s*<ScriptNote><Paragraph><Text>Check &lt;take&gt;<\/Text>/);
  assert.match(fdx, /Type="Parenthetical">\s*<Text>\(urgently\)<\/Text>/);
  assert.match(fdx, /Type="Dialogue">\s*<Text>“This is it\.”<\/Text>/);
  assert.match(fdx, /Type="Shot">\s*<Text>ON THE WATER<\/Text>/);
  assert.match(fdx, /Alignment="Center">\s*<Text>00:40<\/Text>/);
  assert.match(fdx, /<TitlePage>\s*<Content>\s*<Paragraph[^>]*><Text>A &lt;B&gt; &amp; C<\/Text>/);
  assert.match(fdx, /<Text>Ada O&apos;Reilly<\/Text>/);
  assert.doesNotMatch(fdx, /\u0001/);
  assert.equal(formatParenthetical('(in\na whisper)'), '(in\na whisper)');
});

test('stats count words and scenes from the script and estimate pages from its layout', () => {
  assert.deepEqual(getStats(createDocument()), { words: 0, scenes: 0, pages: 0 });
  const document = script([
    ['scene', 'INT. STUDIO – NIGHT'], ['action', 'Maya’s radio crackles.'], ['note', 'This note is private.'],
    ['character', 'MAYA'], ['dialogue', 'Who’s there?'],
  ]);
  assert.deepEqual(getStats(document), { words: 9, scenes: 1, pages: 1 });
  assert.equal(getStats(script([['dialogue', 'A very long line. '.repeat(140)]])).pages, 2);
});
