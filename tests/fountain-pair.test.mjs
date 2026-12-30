import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePair, encodePair, inspectPairMetadata, isPairMetadata, matchesMigration, pairMetadataMatches } from '../src/core/fountain-pair.mjs';
import { createBlock, createDocument } from '../src/core/screenplay.mjs';

function screenplay(elements, metadata = {}) {
  return createDocument({ ...metadata, blocks: elements.map(([type, text]) => createBlock(type, text)) });
}

function blocks(document) {
  return document.blocks.map(({ type, text }) => [type, text]);
}

test('paired files are a readable Fountain screenplay plus text-free JSON metadata', () => {
  const document = screenplay([
    ['scene', 'INT. PROJECTION BOOTH – NIGHT'], ['action', 'The projector stops.'],
    ['character', 'SOREN'], ['parenthetical', 'checking the gate'], ['dialogue', 'The reel is missing.'],
    ['note', 'Keep the booth dark.'], ['timestamp', '02:14 A.M.'], ['shot', 'CLOSE ON THE GATE'], ['title', 'THE END'],
  ], { title: 'An Empty Reel', author: 'Uma Bell' });
  const { fountain, metadata } = encodePair(document);
  assert.match(fountain, /^Title: An Empty Reel\nCredit: Written by\nAuthor: Uma Bell\n/);
  assert.match(fountain, /\.INT\. PROJECTION BOOTH – NIGHT\n\n!The projector stops\./);
  assert.match(fountain, /@SOREN\n\(checking the gate\)\nThe reel is missing\./);
  assert.match(fountain, /\[\[Keep the booth dark\.\]\]/);
  assert.match(fountain, /> 02:14 A\.M\.\[\[KinoMind timestamp\]\] </);
  assert.match(fountain, /!CLOSE ON THE GATE\[\[KinoMind shot\]\]/);
  const data = inspectPairMetadata(metadata);
  assert.deepEqual(Object.keys(data), ['format', 'version', 'id', 'checksum', 'titleRange', 'authorRange', 'blocks']);
  assert.equal(data.format, 'kinomind-metadata');
  assert.match(data.checksum, /^[a-f0-9]{64}$/);
  for (const item of data.blocks) assert.deepEqual(Object.keys(item), ['id', 'type', 'ranges']);
  assert.doesNotMatch(metadata, /An Empty Reel|Uma Bell|The projector stops|Keep the booth dark|02:14/);
  assert.equal(pairMetadataMatches(fountain, metadata), true);
  assert.deepEqual(decodePair(fountain, metadata), document);
  assert.deepEqual(decodePair(fountain, metadata, { id: 'imported-copy' }), { ...document, id: 'imported-copy' });
  assert.deepEqual(encodePair(document), { fountain, metadata });
});

test('only a screenplay with a title page, a boneyard or an escaped asterisk needs the newer metadata', () => {
  const version = document => inspectPairMetadata(encodePair(document).metadata).version;
  assert.equal(version(screenplay([['action', 'Rain.'], ['note', '# Act']], { title: 'A', author: 'B' })), 1);
  assert.equal(version(screenplay([['boneyard', 'Cut.']])), 2);
  assert.equal(version(screenplay([['action', '\\*9']])), 2);
  const sourced = screenplay([['action', 'Rain.']], { title: 'A', titlePage: [{ key: 'Source', value: 'A novel' }] });
  assert.equal(version(sourced), 2);
  assert.doesNotMatch(encodePair(sourced).metadata, /Source|novel/);
});

test('KinoMind accepts original ScriptMind sidecars and standalone Fountain markers', () => {
  const draft = screenplay([['action', 'A door opens.']]);
  const { fountain, metadata } = encodePair(draft);
  const legacy = metadata.replace('kinomind-metadata', 'scriptmind-metadata');
  assert.deepEqual(decodePair(fountain, legacy), draft);
  const source = '!CLOSE UP[[ScriptMind shot]]\n\n> 00:01[[ScriptMind timestamp]] <';
  const imported = decodePair(source);
  assert.deepEqual(blocks(imported), [['shot', 'CLOSE UP'], ['timestamp', '00:01']]);
  assert.equal(encodePair(imported).fountain.includes('ScriptMind'), false);
});

test('KinoMind accepts interrupted ScriptMind migrations', () => {
  const draft = screenplay([['shot', 'WIDE'], ['action', 'A door opens.']]);
  const { fountain, metadata } = encodePair(draft);
  assert.equal(isPairMetadata(metadata.replace('kinomind-metadata', 'scriptmind-metadata')), true);
  const marked = screenplay([['note', '# Act One'], ['action', '~la\nShe types \\*9\\*.']], { title: 'Marks' });
  assert.equal(matchesMigration(marked, 'Title: Marks\n\n[[# Act One]]\n\n!~la\n!She types \\\\*9\\\\*.\n'), true);
  assert.equal(matchesMigration(draft, fountain.replace('[[KinoMind shot]]', '[[ScriptMind shot]]')), true);
});

test('valid sidecars restore empty blocks, multiline groups, whitespace and literal Fountain syntax', () => {
  const document = screenplay([
    ['action', ''], ['scene', ' .HERE\n  \.THERE  \n'], ['character', ' MIKA\nMIKA (V.O.)'],
    ['dialogue', '\n   @nobody\n\n(Those are spoken.)  \n!Look.\nC:\\take\\video\n'],
    ['dialogue', 'A different paragraph.'], ['parenthetical', ' softly\nnear the camera  '],
    ['action', '  \t\n\n'], ['character', ''], ['action', 'Literal [[note]] and /* comment */.'],
    ['transition', 'Cut right <\nCut left >'], ['title', ' > Card <\nSecond line  '],
    ['shot', 'A shot\nafter the cut.'], ['timestamp', '00:01:02\n02:35 A.M.'],
    ['note', '  [read [this]]\n  \n\nEscapes \\uD800 and lone bracket ] and slash \\'],
    ['note', ''], ['action', 'Caf🪷 café  \ud800 then \udc00.'], ['action', '\n'],
  ], { title: 'A 📽 Tale', author: 'Name \\uD800' });
  const encoded = encodePair(document);
  const actualDiskSource = Buffer.from(encoded.fountain, 'utf8').toString('utf8');
  assert.equal(actualDiskSource, encoded.fountain);
  assert.deepEqual(decodePair(actualDiskSource, encoded.metadata), document);
  assert.match(encoded.fountain, /Literal \\\[\[note\]\] and \/\\\* comment \*\//);
});

test('standalone and stale companions parse the current Fountain without reusing companion identities', () => {
  const document = screenplay([
    ['scene', 'EXT. ROAD – NIGHT'], ['action', 'Wind through the trees.'], ['shot', 'WIDE SHOT'],
    ['timestamp', '11:42 P.M.'], ['note', 'Add wind later.'], ['character', 'RAE'], ['dialogue', 'Wait for me.'],
  ], { title: 'Night Road' });
  const { fountain, metadata } = encodePair(document);
  const standalone = decodePair(fountain);
  assert.notEqual(standalone.id, document.id);
  assert.deepEqual(blocks(standalone), blocks(document));

  const edited = fountain.replace('Wind through the trees.', 'Rain through the trees.');
  assert.equal(pairMetadataMatches(edited, metadata), false);
  const updated = decodePair(edited, metadata, { id: 'library-id' });
  assert.equal(updated.id, 'library-id');
  assert.equal(updated.blocks[1].text, 'Rain through the trees.');
  assert.notEqual(updated.blocks[1].id, document.blocks[1].id);
  assert.deepEqual(blocks(updated).slice(2), blocks(document).slice(2));
  assert.equal(decodePair('The door opens.\n', undefined, { fallbackTitle: 'External file' }).title, 'External file');
});

test('standalone copies preserve escaped literal annotations and speech', () => {
  const document = screenplay([
    ['action', 'She types [[heading]] and /* left */ into C:\\take\\video.'],
    ['character', 'JO'], ['dialogue', '@theater is our handle.\n!Wait.\n(Also out loud.)'],
  ]);
  const { fountain } = encodePair(document);
  assert.deepEqual(blocks(decodePair(fountain)), blocks(document));
});

test('invalid, overlapping and out-of-range metadata falls back to Fountain', () => {
  const document = screenplay([['action', 'The door opens.']]);
  const { fountain, metadata } = encodePair(document);
  for (const invalid of [
    '{', '{}', metadata.replace('kinomind-metadata', 'other-format'),
    metadata.replace('"version":1', '"version":3'),
    JSON.stringify({ ...JSON.parse(metadata), blocks: [{ id: 'bad', type: 'note', ranges: [[0, 3]] }] }),
    JSON.stringify({ ...JSON.parse(metadata), blocks: [{ id: 'outside', type: 'note', ranges: [[fountain.length + 1, 3]] }] }),
    JSON.stringify({ ...JSON.parse(metadata), blocks: [{ id: 'unknown', type: 'made-up', ranges: [[fountain.length, 0]] }] }),
  ]) {
    assert.equal(pairMetadataMatches(fountain, invalid), false);
    const decoded = decodePair(fountain, invalid);
    assert.notEqual(decoded.id, document.id);
    assert.deepEqual(blocks(decoded), blocks(document));
  }
  assert.equal(isPairMetadata('{"format":"scriptmind-metadata","version":1,"blocks":[]}'), true);
  assert.equal(isPairMetadata(metadata.replace('"version":1', '"version":2')), true);
  assert.equal(isPairMetadata(JSON.stringify(document)), false);
});
