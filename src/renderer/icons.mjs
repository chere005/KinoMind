const paths = {
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-up': '<path d="m6 15 6-6 6 6"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  chevrons: '<path d="m8 9 4-4 4 4m-8 6 4 4 4-4"/>',
  expand: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19"/>',
  moon: '<path d="M20.5 14.3A8.8 8.8 0 0 1 9.7 3.5a8.8 8.8 0 1 0 10.8 10.8Z"/>',
  share: '<path d="M12 15V3m-4 4 4-4 4 4M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Zm0 0v6h6M8 13h8m-8 4h6"/>',
  edit: '<path d="m12 19 7-7-4-4-7 7-1 5Zm1-9 4 4m-3-7 1-1a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3l-1 1"/>',
  keyboard: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01m3.3 0h.01m3.3 0h.01m3.3 0h.01M7 14h.01m3 0h7"/>',
  'panel-left': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  'panel-right': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  undo: '<path d="m9 5-5 5 5 5m-5-5h10a5 5 0 0 1 5 5v3"/>',
  redo: '<path d="m15 5 5 5-5 5m5-5H10a5 5 0 0 0-5 5v3"/>',
  search: '<circle cx="10.8" cy="10.8" r="5.8"/><path d="m15 15 5 5"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  scene: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="m3 7 16-4 1 4m-17 4h18M8 7l2 4m5-4 2 4"/>',
  action: '<path d="M4 6h16M4 10h13M4 14h16M4 18h10"/>',
  character: '<circle cx="12" cy="8" r="3.2"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/>',
  dialogue: '<path d="M20 11.5a7 7 0 0 1-7 7H9l-5 3v-6a7 7 0 0 1 6-11h3a7 7 0 0 1 7 7Z"/><path d="M8 10h8m-8 4h5"/>',
  parenthetical: '<path d="M8 4a12 12 0 0 0 0 16m8-16a12 12 0 0 1 0 16"/>',
  transition: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  shot: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M17 8h1"/>',
  title: '<path d="M4 6h16m-8 0v13m-4 0h8M4 6v3m16-3v3"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  timestamp: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  note: '<path d="M20 14V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7Zm0 0h-5a2 2 0 0 0-2 2v5M8 8h8m-8 4h5"/>',
  boneyard: '<path d="M4 6h16M4 10h6m4 0h6M4 14h6m4 0h6M4 18h16M4 21 20 3"/>',
  trash: '<path d="M4 7h16m-14 0 1 13h10l1-13M9 7V4h6v3m-5 4v5m4-5v5"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M5 17v4h14v-4"/>',
};

export function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths[name] ?? paths.file}</svg>`;
}

export function fillIcons(root) {
  for (const element of root.querySelectorAll('[data-icon]')) {
    element.innerHTML = icon(element.dataset.icon);
  }
}
