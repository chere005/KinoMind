import { createHash } from 'node:crypto';
import {
  BLOCK_TYPES, SPOKEN_TYPES, STRUCTURE, escapeBoneyard, importFountain, normalizeDocument, titlePageField, unescapeBoneyard,
} from './screenplay.mjs';

const FORMAT = 'kinomind-metadata';
// Version 2 adds the title page fields and boneyards. KinoMind 0.10 and earlier refuse it instead of dropping them,
// so a screenplay without them stays at version 1.
const VERSIONS = new Set([1, 2]);
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const CHECKSUM = /^[a-f0-9]{64}$/;
// Another program's escaped asterisk, \*, is kept as it is. KinoMind 0.10 and earlier doubled its backslash.
const ESCAPED_ASTERISK = /(?<!\/)\\(?=\*)/;
const FIXED_WRAPPERS = Object.freeze({
  scene: ['.', ''],
  action: ['!', ''],
  character: ['@', ''],
  transition: ['> ', ''],
  shot: ['!', '[[KinoMind shot]]'],
  title: ['> ', ' <'],
  timestamp: ['> ', '[[KinoMind timestamp]] <'],
});

function checksum(fountain) {
  return createHash('sha256').update(fountain, 'utf8').digest('hex');
}

function escapeText(text, mode, doubleAll) {
  if (mode === 'boneyard') return escapeBoneyard(text.toWellFormed());
  let escaped = text.replace(/\\(?=[\\\[\]*!@(\uD800-\uDFFF]|u[dD][89a-fA-F][a-fA-F0-9]{2}|$)|[\uD800-\uDFFF]/gu, (character, offset) => {
    if (!doubleAll && character === '\\' && text[offset + 1] === '*' && text[offset - 1] !== '/') return character;
    if (character === '\\') return '\\\\';
    return `\\u${character.charCodeAt(0).toString(16)}`;
  });
  if (mode === 'note') return escaped.replace(/\](?=\]|$)/g, '\\]');
  if (mode === 'title-page') return escaped;

  escaped = escaped.replace(/\[(?=\[)|(?<=\/)\*/g, '\\$&');
  return mode === 'dialogue' ? escaped.replace(/^(\s*)([!@(])/, '$1\\$2') : escaped;
}

function unescapeText(text) {
  return text.replace(/\\(?:u([dD][89a-fA-F][a-fA-F0-9]{2})|([\\\[\]!@(]))|(?<=\/)\\(\*)/gu, (_match, surrogate, symbol, asterisk) =>
    surrogate ? String.fromCharCode(Number.parseInt(surrogate, 16)) : symbol || asterisk);
}

function isSpeech(type) {
  return type === 'dialogue' || type === 'parenthetical';
}

function wrappers(type, text, inDialogue) {
  if (inDialogue && type === 'dialogue') return ['', ''];
  if (inDialogue && type === 'parenthetical') {
    return /^\([^\n]*\)$/.test(text.trim()) ? ['', ''] : ['(', ')'];
  }
  return FIXED_WRAPPERS[type] || ['!', `[[KinoMind ${type}]]`];
}

export function encodePair(value) {
  return buildPair(value);
}

// A migration can stop after writing Fountain but before replacing the original
// JSON. Compare every encoding exactly, without rewriting the author's notes.
export function matchesMigration(value, fountain) {
  return encodePair(value).fountain === fountain ||
    ['KinoMind', 'ScriptMind'].some(name => buildPair(value, name).fountain === fountain);
}

// A legacy name writes the file as KinoMind 0.10 and ScriptMind did, only to recognize it.
function buildPair(value, legacyName) {
  const document = normalizeDocument(value);
  const parts = [];
  let length = 0;
  let version = document.titlePage ? 2 : 1;
  function append(text) {
    parts.push(text);
    length += text.length;
  }
  function payload(text, mode) {
    if (mode === 'boneyard' || ESCAPED_ASTERISK.test(text)) version = 2;
    const source = escapeText(text, mode, Boolean(legacyName));
    // Ranges count JavaScript string units so they can be read with String.slice.
    const range = [length, source.length];
    append(source);
    return range;
  }

  let titleRange = null;
  let authorRange = null;
  const titlePage = document.titlePage?.map(({ key, value: text }) => {
    const field = { key: payload(key, 'title-page'), ranges: [] };
    append(':');
    const lines = text.split('\n');
    for (const line of lines) {
      if (line) append(lines.length > 1 ? '\n    ' : ' ');
      field.ranges.push(payload(line, 'title-page'));
    }
    append('\n');
    return field;
  });
  if (!titlePage) {
    append('Title: ');
    titleRange = payload(document.title, 'title-page');
    if (document.author) {
      append('\nCredit: Written by\nAuthor: ');
      authorRange = payload(document.author, 'title-page');
    }
    append('\n');
  }

  const blocks = [];
  let previous;
  for (const [index, { id, type, text }] of document.blocks.entries()) {
    const data = { id, type, ranges: [] };
    blocks.push(data);
    if (!text) {
      data.ranges.push([length, 0]);
      continue;
    }

    const lines = text.split('\n');
    if (type === 'boneyard') {
      let next = index + 1;
      while (document.blocks[next] && (!document.blocks[next].text || document.blocks[next].type === type)) next += 1;
      if (SPOKEN_TYPES.has(previous) && isSpeech(document.blocks[next]?.type)) {
        // A line of its own would end the dialogue, so it goes at the end of the line before.
        length -= parts.pop().length;
      } else {
        append('\n');
        previous = type;
      }
      append('/*');
      for (const [position, line] of lines.entries()) {
        if (position) append('\n');
        data.ranges.push(payload(line, type));
      }
      append('*/');
      append('\n');
      continue;
    }

    const inDialogue = isSpeech(type) && SPOKEN_TYPES.has(previous);
    if (!inDialogue) append('\n');
    if (type === 'note' && !legacyName && text === text.trim() && STRUCTURE.test(text)) {
      data.ranges.push(payload(text, 'structure'));
      append('\n');
      previous = type;
      continue;
    }
    if (type === 'note') append('[[');
    for (const line of lines) {
      const emptyLine = line === '';
      const [prefix, suffix] = !legacyName && type === 'action' && /^\s*~/.test(line) ? ['', ''] : wrappers(type, line, inDialogue);
      if (type !== 'note' && !(inDialogue && type === 'dialogue' && emptyLine)) append(prefix);
      if (emptyLine && (type === 'note' || (inDialogue && type === 'dialogue'))) append('  ');
      data.ranges.push(payload(line, inDialogue && type === 'dialogue' ? 'dialogue' : type));
      if (type !== 'note') append(legacyName ? suffix.replace('[[KinoMind ', `[[${legacyName} `) : suffix);
      if (type !== 'note' || data.ranges.length < lines.length) append('\n');
    }
    if (type === 'note') append(']]\n');
    previous = type;
  }

  const fountain = parts.join('');
  const metadata = JSON.stringify({
    format: FORMAT, version, id: document.id, checksum: checksum(fountain), titleRange, authorRange, ...(titlePage && { titlePage }), blocks,
  });
  return { fountain, metadata: `${metadata}\n` };
}

function isID(value) {
  return typeof value === 'string' && ID.test(value);
}

function rangeEnd(range, previousEnd) {
  if (!Array.isArray(range) || range.length !== 2) return null;
  const [start, length] = range;
  return Number.isSafeInteger(start) && Number.isSafeInteger(length) && start >= previousEnd && length >= 0 &&
    Number.isSafeInteger(start + length) ? start + length : null;
}

function metadataObject(metadata) {
  if (typeof metadata !== 'string') return null;
  try {
    const value = JSON.parse(metadata.replace(/^\uFEFF/, ''));
    return [FORMAT, 'scriptmind-metadata'].includes(value?.format) ? value : null;
  } catch {
    return null;
  }
}

export function isPairMetadata(metadata) {
  return metadataObject(metadata) !== null;
}

function parseMetadata(metadata, sourceLength = Infinity) {
  const value = metadataObject(metadata);
  if (!value || !VERSIONS.has(value.version) || !isID(value.id) ||
      typeof value.checksum !== 'string' || !CHECKSUM.test(value.checksum) || !Array.isArray(value.blocks) || !value.blocks.length) {
    return null;
  }

  let end = 0;
  if (value.titlePage !== undefined) {
    if (!Array.isArray(value.titlePage) || !value.titlePage.length) return null;
    for (const field of value.titlePage) {
      if (!Array.isArray(field?.ranges) || !field.ranges.length) return null;
      for (const range of [field.key, ...field.ranges]) {
        end = rangeEnd(range, end);
        if (end === null) return null;
      }
    }
  } else {
    end = rangeEnd(value.titleRange, 0);
    if (end === null || !value.titleRange[1]) return null;
    if (value.authorRange !== null) end = rangeEnd(value.authorRange, end);
    if (end === null) return null;
  }

  const ids = new Set();
  for (const block of value.blocks) {
    if (!block || !isID(block.id) || ids.has(block.id) || typeof block.type !== 'string' ||
        !Object.hasOwn(BLOCK_TYPES, block.type) || !Array.isArray(block.ranges) || !block.ranges.length) return null;
    for (const range of block.ranges) {
      end = rangeEnd(range, end);
      if (end === null) return null;
    }
    ids.add(block.id);
  }
  return end <= sourceLength ? value : null;
}

export function inspectPairMetadata(metadata) {
  return parseMetadata(metadata);
}

function matchingMetadata(fountain, metadata) {
  const data = parseMetadata(metadata, fountain.length);
  return data && data.checksum === checksum(fountain) ? data : null;
}

export function pairMetadataMatches(fountain, metadata) {
  return matchingMetadata(fountain, metadata) !== null;
}

export function decodePair(fountain, metadata, { id, fallbackTitle } = {}) {
  const data = matchingMetadata(fountain, metadata);
  if (!data) {
    const document = importFountain(fountain, fallbackTitle);
    return id === undefined ? document : normalizeDocument({ ...document, id });
  }

  function read(ranges, type) {
    const unescape = type === 'boneyard' ? unescapeBoneyard : unescapeText;
    return ranges.map(([offset, length]) => unescape(fountain.slice(offset, offset + length))).join('\n');
  }
  const titlePage = data.titlePage?.map(({ key, ranges }) => ({ key: read([key]), value: read(ranges) }));
  return normalizeDocument({
    version: 1,
    id: id ?? data.id,
    title: titlePage ? titlePageField(titlePage, 'title')?.value : read([data.titleRange]),
    author: titlePage ? titlePageField(titlePage, 'author', 'authors')?.value : data.authorRange ? read([data.authorRange]) : '',
    titlePage,
    blocks: data.blocks.map(({ id: blockID, type, ranges }) => ({ id: blockID, type, text: read(ranges, type) })),
  });
}
