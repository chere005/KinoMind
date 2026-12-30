export const BLOCK_TYPES = Object.freeze({
  scene: Object.freeze({ label: 'Scene Heading', placeholder: 'INT. LOCATION – DAY' }),
  action: Object.freeze({ label: 'Action', placeholder: 'What happens on screen?' }),
  character: Object.freeze({ label: 'Character', placeholder: 'CHARACTER NAME' }),
  dialogue: Object.freeze({ label: 'Dialogue', placeholder: 'What do they say?' }),
  parenthetical: Object.freeze({ label: 'Parenthetical', placeholder: '(how they say it)' }),
  transition: Object.freeze({ label: 'Transition', placeholder: 'CUT TO:' }),
  shot: Object.freeze({ label: 'Shot', placeholder: 'CLOSE ON THE LETTER' }),
  title: Object.freeze({ label: 'Title Card', placeholder: 'THREE YEARS LATER' }),
  timestamp: Object.freeze({ label: 'Timestamp', placeholder: '00:00:00' }),
  note: Object.freeze({ label: 'Note', placeholder: 'Add a production or writing note…' }),
  // Fountain's name for text between /* and */: kept in the file, never part of the script.
  boneyard: Object.freeze({ label: 'Boneyard', placeholder: 'Text to keep out of the script' }),
});

export const TYPE_ORDER = Object.freeze(Object.keys(BLOCK_TYPES));

const VERSION = 1;
const DEFAULT_TITLE = 'Untitled Screenplay';
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const LOCATION = /^(?:INT\.?\/EXT|EXT\.?\/INT|I\/E|INT|EXT|EST)(?:\.|\s|$)/i;
const TRANSITION = /(?:\bTO:|^FADE OUT\.?$|^FADE IN:$|^CUT TO BLACK\.?$)/i;
const TIMESTAMP = /^(?:\d{1,2}:)?[0-5]?\d:[0-5]\d(?:[.:]\d{1,3})?(?:\s+[AP]\.?M\.?)?$/i;
const PARENTHETICAL = /^\([^\n]*\)$/u;
const CHARACTER_TEXT = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}\-_'’ .&/]*$/u;
export const SPOKEN_TYPES = new Set(['character', 'dialogue', 'parenthetical']);
// Fountain sections, synopses and page breaks. They are note elements here and plain lines in the file.
export const STRUCTURE = /^(?:#+\s*[^\s#][^\n]*|=[^=\n][^\n]*|={3,})$/;

function lineEndings(value) {
  return value.replace(/\r\n?/g, '\n').replaceAll('\0', '');
}

function singleLine(value) {
  return typeof value === 'string' ? lineEndings(value).replace(/\s*\n\s*/g, ' ').trim() : '';
}

function allocateID(value, used = new Set()) {
  let id = typeof value === 'string' && SAFE_ID.test(value) ? value : '';
  while (!id || used.has(id)) id = globalThis.crypto.randomUUID();
  used.add(id);
  return id;
}

export function createBlock(type = 'action', text = '') {
  if (typeof type !== 'string' || !Object.hasOwn(BLOCK_TYPES, type) || typeof text !== 'string') {
    throw new TypeError('Invalid screenplay element.');
  }
  return { id: allocateID(), type, text: lineEndings(text) };
}

export function createDocument({ title = '', author = '', titlePage, blocks = [] } = {}) {
  return normalizeDocument({ version: VERSION, title, author, titlePage, blocks });
}

export function titlePageField(titlePage, ...keys) {
  const fields = (titlePage ?? []).filter(({ key }) => keys.includes(key.trim().toLowerCase()));
  return fields.findLast(({ value }) => value) ?? fields.at(-1);
}

// The title page of an imported file: every field in its order, with its line breaks. The title and author
// fields follow document.title and document.author. A page with nothing more than those is not stored.
function normalizeTitlePage(value, title, author) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some(field => typeof field?.key !== 'string' || !/^[^\s:][^:\r\n\0]*$/.test(field.key) || typeof field.value !== 'string')) {
    throw new TypeError('The screenplay title page is invalid.');
  }
  const fields = value.map(({ key, value: text }) => (
    { key, value: lineEndings(text).split('\n').map(line => line.trim()).filter(Boolean).join('\n') }));
  const titleField = titlePageField(fields, 'title');
  if (!titleField) fields.unshift({ key: 'Title', value: title });
  else if (singleLine(titleField.value) !== title) titleField.value = title;
  const authorField = titlePageField(fields, 'author', 'authors');
  if (authorField) {
    if (singleLine(authorField.value) !== author) authorField.value = author;
  } else if (author) {
    const before = titlePageField(fields, 'credit') ?? titlePageField(fields, 'title');
    fields.splice(fields.indexOf(before) + 1, 0, { key: 'Author', value: author });
  }
  const standard = [['Title', title], ...(author ? [['Credit', 'Written by'], ['Author', author]] : [])];
  return JSON.stringify(fields.map(field => [field.key, field.value])) === JSON.stringify(standard) ? undefined : fields;
}

export function normalizeDocument(value) {
  if (!value || value.version !== VERSION || !Array.isArray(value.blocks)) {
    throw new TypeError('This is not a supported KinoMind document.');
  }
  if ((value.title !== undefined && typeof value.title !== 'string') ||
      (value.author !== undefined && typeof value.author !== 'string')) {
    throw new TypeError('The screenplay title or author is invalid.');
  }

  const id = allocateID(value.id);
  const blockIDs = new Set();
  const blocks = [];
  for (const block of value.blocks) {
    if (!block || typeof block.type !== 'string' || !Object.hasOwn(BLOCK_TYPES, block.type) || typeof block.text !== 'string') {
      throw new TypeError('The screenplay contains an invalid element.');
    }
    blocks.push({ id: allocateID(block.id, blockIDs), type: block.type, text: lineEndings(block.text) });
  }

  const title = singleLine(value.title) || DEFAULT_TITLE;
  const author = singleLine(value.author);
  const titlePage = normalizeTitlePage(value.titlePage, title, author);
  return {
    version: VERSION,
    id,
    title,
    author,
    ...(titlePage && { titlePage }),
    blocks: blocks.length ? blocks : [createBlock()],
  };
}

export function nextBlockType(type, text) {
  if (typeof text === 'string' && !text.trim()) return 'action';
  if (type === 'character' || type === 'parenthetical') return 'dialogue';
  return 'action';
}

function uppercaseCue(value) {
  const name = value.replace(/\s*\^$/, '').replace(/\s*\([^\n)]*\)$/, '').trim();
  return /\p{L}/u.test(name) && name === name.toUpperCase() && CHARACTER_TEXT.test(name);
}

export function inferBlockType(text, previousType) {
  const line = text.trim();
  if (!line || line.startsWith('!')) return 'action';
  if (line.startsWith('@')) return 'character';
  if (/^\[\[[\s\S]*\]\]$/.test(line)) return 'note';
  if (/^>[^\n]*<$/.test(line)) return 'title';
  if (line.startsWith('>') || TRANSITION.test(line)) return 'transition';
  if (LOCATION.test(line) || /^\.[^.\s]/.test(line)) return 'scene';
  if (SPOKEN_TYPES.has(previousType)) return PARENTHETICAL.test(line) ? 'parenthetical' : 'dialogue';
  if (TIMESTAMP.test(line)) return 'timestamp';
  if (/^(?:CLOSE (?:UP|ON)|WIDE SHOT|ANGLE ON|INSERT|POV|MONTAGE)(?:[ :–—-]|$)/i.test(line)) return 'shot';
  if (line.length <= 36 && uppercaseCue(line)) return 'character';
  return 'action';
}

const METADATA_KEY = /^(title|credit|authors?|source|notes|draft date|date|contact|copyright|revision):\s*([^\n]*)$/i;
// Fountain allows any other key too. A cue such as "FADE IN:" belongs to the script.
const OTHER_KEY = /^([^\s:!@#=~<>[\]/.][^:\n]*):(?!\/\/)[ \t]*([^\n]*)$/;
const INLINE_MARKER = /^(?:KinoMind|ScriptMind) (shot|timestamp|parenthetical|dialogue)$/;

function titlePageLine(line) {
  const known = line.match(METADATA_KEY);
  if (known) return known;
  const other = line.match(OTHER_KEY);
  return other && !TRANSITION.test(`${other[1]}:`) && !LOCATION.test(line) ? other : null;
}

function fountainMetadata(lines, fallbackTitle) {
  const none = { title: fallbackTitle, author: '', cursor: 0 };
  let cursor = 0;
  while (cursor < lines.length && !lines[cursor].trim()) cursor += 1;
  if (!METADATA_KEY.test(lines[cursor] || '')) {
    // An unknown first key starts a title page only when the whole paragraph is one.
    let end = cursor;
    while (end < lines.length && lines[end].trim()) end += 1;
    const page = lines.slice(cursor, end);
    if (!page.some(line => METADATA_KEY.test(line)) || !titlePageLine(page[0]) ||
        !page.every(line => /^\s/.test(line) || titlePageLine(line))) return none;
  }

  const titlePage = [];
  for (; cursor < lines.length; cursor += 1) {
    const line = lines[cursor];
    const field = titlePageLine(line);
    if (field) titlePage.push({ key: field[1], value: field[2] });
    else if (/^\s+\S/.test(line)) titlePage.at(-1).value += `\n${line}`;
    else break;
  }

  return {
    title: singleLine(titlePageField(titlePage, 'title')?.value) || fallbackTitle,
    author: singleLine(titlePageField(titlePage, 'author', 'authors')?.value),
    titlePage,
    cursor,
  };
}

// Splits a script into lines, each with the notes and boneyards that start on it. An opening mark that is never
// closed stays in the text, and so does one left open across a blank line when another mark follows.
function fountainRows(source) {
  const marks = [];
  const parts = [];
  const lastNoteEnd = source.lastIndexOf(']]');
  const lastBoneyardEnd = source.lastIndexOf('*/');
  const tokens = /\\[\s\S]|\n[ \t]?\n|\[\[|\]\]|\/\*/g;
  let row = 0;
  let line = '';
  let cursor = 0;
  let note = -1;
  let blankSeen = false;

  function take(type, start, end) {
    const outside = source.slice(cursor, start);
    const breaks = outside.split('\n');
    row += breaks.length - 1;
    line = breaks.length > 1 ? breaks.at(-1) : line + outside;
    parts.push(outside);
    marks[row] ??= [];
    marks[row].push({ type, text: source.slice(start + 2, end), leading: !line.trim() });
    cursor = end + 2;
    tokens.lastIndex = cursor;
    note = -1;
  }

  for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
    const [delimiter] = token;
    if (note >= 0) {
      if (delimiter === ']]') {
        take('note', note, token.index);
        continue;
      }
      if (delimiter.startsWith('\n')) blankSeen = true;
      if (!blankSeen) continue;
    }
    if (delimiter === '[[' && token.index < lastNoteEnd) {
      note = token.index;
      blankSeen = false;
    } else if (delimiter === '/*' && token.index + 2 <= lastBoneyardEnd) {
      take('boneyard', token.index, source.indexOf('*/', token.index + 2));
    }
  }
  parts.push(source.slice(cursor));
  return parts.join('').split('\n').map((text, index) => {
    const found = marks[index] || [];
    return {
      text,
      notes: found.filter(({ type }) => type === 'note').map(mark => (
        mark.text.replace(NOTE_ESCAPES, (match, literal) => literal || match).replace(/^ {2}$/gm, ''))),
      boneyards: found.filter(({ type, text: inside }) => type === 'boneyard' && inside.trim()),
    };
  });
}

// Only the first closing mark ends a boneyard, so one inside its text is written with a backslash.
export function escapeBoneyard(text) {
  return text.replace(/\*(\\*)(?=\/)/g, '*$1\\');
}

export function unescapeBoneyard(text) {
  return text.replace(/\*(\\*)\\(?=\/)/g, '*$1');
}

function fountainMarker(text, notes) {
  if (text.startsWith('!')) {
    return notes.map((note) => note.match(INLINE_MARKER)?.[1]).find((type) => type && type !== 'timestamp');
  }
  if (/^>[^\n]*<$/.test(text.trim()) && notes.some(note => note.match(INLINE_MARKER)?.[1] === 'timestamp')) return 'timestamp';
  return undefined;
}

function fountainElement(line, context, separated, hasNext, marker) {
  const trimmed = line.trim();
  if (marker === 'timestamp' && trimmed.startsWith('>') && trimmed.endsWith('<')) {
    return { type: marker, text: trimmed.slice(1, -1).trim() };
  }
  if (line.startsWith('!')) {
    return { type: marker || 'action', text: line.slice(1) };
  }
  if (trimmed.startsWith('@')) return { type: 'character', text: trimmed.slice(1).trimStart() };
  if (SPOKEN_TYPES.has(context) && !separated) {
    return PARENTHETICAL.test(trimmed)
      ? { type: 'parenthetical', text: trimmed }
      : { type: 'dialogue', text: trimmed };
  }
  if (STRUCTURE.test(trimmed)) return { type: 'note', text: trimmed };
  if (trimmed.startsWith('~')) return { type: 'action', text: line };
  if (trimmed.startsWith('>') && trimmed.endsWith('<')) {
    return { type: 'title', text: trimmed.slice(1, -1).trim() };
  }
  if (/^\.[^.\s]/.test(trimmed)) return { type: 'scene', text: trimmed.slice(1) };
  if (LOCATION.test(trimmed) && separated) return { type: 'scene', text: trimmed };
  if (trimmed.startsWith('>')) return { type: 'transition', text: trimmed.slice(1).trimStart() };
  if (trimmed === line.trimStart() && TRANSITION.test(trimmed) && separated && !hasNext) {
    return { type: 'transition', text: trimmed };
  }
  if (separated && hasNext && uppercaseCue(trimmed)) return { type: 'character', text: trimmed };
  return { type: 'action', text: line };
}

// KinoMind never writes an even run of backslashes before an ordinary character, so such a run is the author's own.
const OWN_BACKSLASHES = String.raw`(?<!\\)(?:\\\\)+(?![\\[\]*!@(]|u[dD][89abAB][\da-fA-F]{2}|$)`;
const TEXT_ESCAPES = new RegExp(String.raw`${OWN_BACKSLASHES}|\\(\\|\[(?=\[))|(?<=\/)\\(\*)`, 'g');
const NOTE_ESCAPES = new RegExp(String.raw`${OWN_BACKSLASHES}|\\([\\\]])`, 'gm');

function restoreLiteralFountainText({ type, text }) {
  const line = type === 'dialogue' ? text.replace(/^([ \t]*)\\([!@(])/, '$1$2') : text;
  return line.replace(TEXT_ESCAPES, (match, literal, asterisk) => literal || asterisk || match);
}

export function importFountain(source, fallbackTitle = DEFAULT_TITLE) {
  const input = lineEndings(source).replace(/^\uFEFF/, '');
  const lines = input.split('\n');
  const { title, author, titlePage, cursor } = fountainMetadata(lines, fallbackTitle);
  const rows = fountainRows(lines.slice(cursor).join('\n'));
  const blocks = [];
  let separated = true;
  let context = 'action';

  function addBoneyards(boneyards) {
    for (const { text } of boneyards) blocks.push(createBlock('boneyard', unescapeBoneyard(text)));
  }

  for (const [index, row] of rows.entries()) {
    const text = row.text;
    const filled = Boolean(text.trim());
    if (filled) addBoneyards(row.boneyards.filter(({ leading }) => leading));
    const marker = fountainMarker(text, row.notes);
    const manualBreak = /^ {2,}$/.test(text) && !separated;
    if (filled || manualBreak) {
      const nextLine = rows[index + 1]?.text.trim();
      const element = fountainElement(text, context, separated, Boolean(nextLine), marker);
      element.text = restoreLiteralFountainText(element);
      const previous = blocks.at(-1);
      if (!separated && previous?.type === element.type && (element.type === 'action' || element.type === 'dialogue')) {
        previous.text += `\n${manualBreak ? '' : element.text}`;
      } else {
        blocks.push(createBlock(element.type, element.text));
      }
      context = element.type;
      separated = false;
    } else if (!row.notes.length) {
      separated = true;
    }

    for (const note of row.notes) {
      if ((!marker || note.match(INLINE_MARKER)?.[1] !== marker) && note.trim()) blocks.push(createBlock('note', note));
    }
    addBoneyards(filled ? row.boneyards.filter(({ leading }) => !leading) : row.boneyards);
  }
  return createDocument({ title, author, titlePage, blocks });
}

export function formatParenthetical(value) {
  const text = value.trim();
  return text.startsWith('(') && text.endsWith(')') ? text : `(${text})`;
}

const FDX_TYPES = Object.freeze({
  scene: 'Scene Heading', action: 'Action', character: 'Character', dialogue: 'Dialogue',
  parenthetical: 'Parenthetical', transition: 'Transition', shot: 'Shot', title: 'Action', timestamp: 'Action',
});

const XML_ENTITY = Object.freeze({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' });

const INVALID_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

function xmlText(text) {
  const validText = text.replace(INVALID_XML, '');
  return `<Text>${validText.replace(/[&<>"']/g, (character) => XML_ENTITY[character])}</Text>`;
}

export function splitSceneHeading(value) {
  const match = value.match(/\s+#([A-Z\d.-]+)#\s*$/i);
  return match ? { text: value.slice(0, match.index), number: match[1] } : { text: value, number: null };
}

function fdxParagraph({ type, text, notes }) {
  const alignment = type === 'title' || type === 'timestamp' ? ' Alignment="Center"' : '';
  const heading = type === 'scene' ? splitSceneHeading(text) : null;
  const number = heading?.number ? ` Number="${heading.number}"` : '';
  const display = type === 'parenthetical' ? formatParenthetical(text) : heading?.text ?? text;
  const lines = [`    <Paragraph Type="${FDX_TYPES[type]}"${alignment}${number}>`];
  lines.push(`      ${xmlText(display)}`);
  for (const note of notes) {
    lines.push(`      <ScriptNote><Paragraph>${xmlText(note)}</Paragraph></ScriptNote>`);
  }
  lines.push('    </Paragraph>');
  return lines.join('\n');
}

// The title page as the PDF and Final Draft exports show it, and the fields they have no place for.
export function coverPage({ title, author, titlePage }) {
  const fields = [titlePageField(titlePage, 'title'), titlePageField(titlePage, 'credit'), titlePageField(titlePage, 'author', 'authors')];
  return {
    title: fields[0]?.value || title,
    credit: fields[1]?.value || (author ? 'Written by' : ''),
    author: fields[2]?.value || author || '',
    omitted: (titlePage ?? []).filter(field => field.value && !fields.includes(field)).map(({ key }) => key.trim()),
  };
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

// What an export cannot hold, in words, so the app can say it before writing the file.
export function leftOut(document, format, { titlePage = true } = {}) {
  if (format !== 'pdf' && format !== 'fdx') return [];
  const cover = coverPage(document);
  const items = [];
  if (cover.omitted.length && (titlePage || format === 'fdx')) {
    const names = cover.omitted.length > 1 ? `${cover.omitted.slice(0, -1).join(', ')} and ${cover.omitted.at(-1)}` : cover.omitted[0];
    items.push(`${names} from the title page`);
  }
  const boneyards = document.blocks.filter(({ type, text }) => type === 'boneyard' && text.trim()).length;
  if (boneyards) items.push(plural(boneyards, 'boneyard comment'));
  if (format === 'fdx') {
    const texts = [cover.title, cover.credit, cover.author, ...document.blocks.filter(({ type }) => type !== 'boneyard').map(({ text }) => text)];
    const invalid = texts.reduce((count, text) => count + (text.match(INVALID_XML)?.length ?? 0), 0);
    if (invalid) items.push(plural(invalid, 'control character'));
  }
  return items;
}

export function exportFDX(value) {
  const document = normalizeDocument(value);
  const paragraphs = [];
  let leadingNotes = [];
  for (const block of document.blocks) {
    if (!block.text.trim() || block.type === 'boneyard') continue;
    if (block.type === 'note') {
      (paragraphs.at(-1)?.notes || leadingNotes).push(block.text);
    } else {
      paragraphs.push({ ...block, notes: leadingNotes });
      leadingNotes = [];
    }
  }
  if (!paragraphs.length) paragraphs.push({ type: 'action', text: '', notes: leadingNotes });

  const cover = coverPage(document);
  const coverLines = (text, spaceBefore = '') => text.split('\n').filter(Boolean).map((line, index) =>
    `      <Paragraph Alignment="Center"${index ? '' : spaceBefore}>${xmlText(line)}</Paragraph>`);
  const titlePage = [
    ...coverLines(cover.title, ' SpaceBefore="192"'), ...coverLines(cover.credit, ' SpaceBefore="24"'), ...coverLines(cover.author),
  ];

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>',
    '<FinalDraft DocumentType="Script" Template="No" Version="1">',
    '  <Content>', ...paragraphs.map(fdxParagraph), '  </Content>',
    '  <TitlePage>', '    <Content>', ...titlePage, '    </Content>', '  </TitlePage>',
    '</FinalDraft>', '',
  ].join('\n');
}

const SCREENPLAY_COLUMNS = Object.freeze({ character: 25, dialogue: 35, parenthetical: 28, transition: 28 });
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’\-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;

function wrappedLines(text, columns) {
  let lines = 1;
  let length = 0;
  for (const word of text.trim().split(/\s+/u)) {
    const width = [...word].length;
    if (length && length + 1 + width > columns) {
      lines += 1;
      length = 0;
    }
    length += length ? 1 + width : width;
    if (length > columns) {
      const wraps = Math.floor((length - 1) / columns);
      lines += wraps;
      length -= wraps * columns;
    }
  }
  return lines;
}

export function getStats(document) {
  let words = 0;
  let scenes = 0;
  let lines = 0;
  let previous;
  for (const { type, text } of document.blocks) {
    if (!text.trim() || type === 'note' || type === 'boneyard') continue;
    if (type === 'scene') scenes += 1;
    words += text.match(WORD)?.length || 0;
    const inDialogue = (type === 'dialogue' || type === 'parenthetical') && SPOKEN_TYPES.has(previous);
    if (lines && !inDialogue) lines += 1;
    for (const line of text.split('\n')) lines += wrappedLines(line, SCREENPLAY_COLUMNS[type] || 60);
    previous = type;
  }
  return { words, scenes, pages: Math.ceil(lines / 54) };
}
