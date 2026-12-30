import { BLOCK_TYPES, coverPage, formatParenthetical, splitSceneHeading } from '../core/screenplay.mjs';

const ENTITIES = Object.freeze({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' });
const UPPERCASE_TYPES = new Set(['scene', 'character', 'transition', 'shot']);

const PRINT_STYLES = `
  /* Suppress the first script page label even when a cover precedes it. */
  @counter-style no-page-number {
    system: cyclic;
    symbols: "";
  }
  @counter-style screenplay-page-number {
    system: extends decimal;
    range: 2 infinite;
    fallback: no-page-number;
  }
  @counter-style screenplay-page-period {
    system: cyclic;
    symbols: ".";
    range: 2 infinite;
    fallback: no-page-number;
  }
  @page {
    size: letter;
    /* Reserve scene number gutters inside the printable area. */
    margin: 1in 0.25in 1in 0.75in;
    @top-right {
      content: counter(page, screenplay-page-number) counter(page, screenplay-page-period);
      font: 12pt "Courier New", Courier, monospace;
      color: black;
      margin-right: 0.75in;
    }
  }
  @page cover {
    margin: 1in;
    counter-increment: page 0;
    @top-right { content: none; }
  }
  body {
    margin: 0;
    background: white;
    color: black;
    font: 12pt/12pt "Courier New", Courier, monospace;
  }
  h1, p {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    orphans: 2;
    widows: 2;
  }
  .cover {
    page: cover;
    padding-top: 2.5in;
    text-align: center;
  }
  .cover h1 {
    font: inherit;
    text-transform: uppercase;
  }
  .cover .byline { margin-top: 2em; }
  .screenplay { padding-inline: 0.75in; }
  .screenplay p + p { margin-top: 1em; }
  .screenplay :is(.character, .parenthetical, .dialogue) + :is(.dialogue, .parenthetical) { margin-top: 0; }
  .screenplay :is(.scene, .shot, .character, .parenthetical, .title, .timestamp) { break-after: avoid-page; }
  .screenplay :is(.scene, .shot, .character, .parenthetical, .title, .timestamp) + .note { break-after: avoid-page; }
  .screenplay p:last-child { break-after: auto; }
  .screenplay .page-break { break-before: page; }
  .character { margin-left: 2.2in; }
  .dialogue { margin-left: 1in; margin-right: 1.5in; }
  .parenthetical { margin-left: 1.6in; margin-right: 1.6in; }
  .transition { margin-left: 2.2in; text-align: right; }
  .title, .timestamp { text-align: center; }
  .note { font-style: italic; }
  .scene { position: relative; }
  .scene-number { position: absolute; top: 0; width: 0.55in; }
  .scene-number.left { right: calc(100% + 0.2in); text-align: right; }
  .scene-number.right { left: calc(100% + 0.2in); }
`;

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (character) => ENTITIES[character]);
}

function sceneLabels(number) {
  const safe = escapeHtml(String(number));
  return `<span class="scene-number left">${safe}</span><span class="scene-number right" aria-hidden="true">${safe}</span>`;
}

export function buildPrintHtml(doc, { titlePage = true, sceneNumbers = false, includeNotes = false } = {}) {
  const title = escapeHtml(doc.title?.trim() || 'Untitled Screenplay');
  const page = coverPage(doc);
  const byline = [page.credit.trim(), page.author.trim()].filter(Boolean)
    .map((text, index) => `<p${index ? '' : ' class="byline"'}>${escapeHtml(text)}</p>`).join('');
  const cover = titlePage ? `<header class="cover"><h1>${escapeHtml(page.title?.trim() || 'Untitled Screenplay')}</h1>${byline}</header>` : '';
  let sceneIndex = 0;
  let pageBreak = false;
  const paragraphs = [];

  for (const block of doc.blocks) {
    let text = block.text;
    if (block.type === 'note' && /^={3,}$/.test(text.trim())) {
      pageBreak = true;
      continue;
    }
    if (!text.trim() || block.type === 'boneyard' || (block.type === 'note' && !includeNotes)) continue;

    const type = Object.hasOwn(BLOCK_TYPES, block.type) ? block.type : 'action';
    let labels = '';
    if (type === 'scene') {
      const heading = splitSceneHeading(text.trim());
      text = heading.text;
      sceneIndex += 1;
      if (sceneNumbers) labels = sceneLabels(heading.number ?? sceneIndex);
    }
    if (type === 'parenthetical') text = formatParenthetical(text.trim());
    if (type === 'note') text = `[Note: ${text}]`;
    if (UPPERCASE_TYPES.has(type)) text = text.toUpperCase();

    paragraphs.push(`<p class="${type}${pageBreak ? ' page-break' : ''}">${labels}${escapeHtml(text)}</p>`);
    pageBreak = false;
  }

  const screenplay = paragraphs.length ? `<main class="screenplay">${paragraphs.join('\n')}</main>` : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
  <title>${title}</title>
  <style>${PRINT_STYLES}</style>
</head>
<body>${cover}${screenplay}</body>
</html>`;
}
