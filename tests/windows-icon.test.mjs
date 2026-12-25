import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Windows picks the picture of the size it needs (20 px for small icons at 125 %) and blurs a larger one where it is missing.
test('the Windows icon has every size, and the exe and the window use it', () => {
  const ico = readFileSync(new URL('../assets/icons/windows/icon.ico', import.meta.url));
  assert.deepEqual(Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico[6 + 16 * i] || 256), [16, 20, 24, 32, 40, 48, 64, 128, 256]);
  assert.equal(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).build.win.icon, 'assets/icons/windows/icon.ico');
  assert.match(readFileSync(new URL('../src/main/main.cjs', import.meta.url), 'utf8'), /assets\/icons\/windows\/icon\.ico/);
});
