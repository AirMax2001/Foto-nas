import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('navigation wiring uses one navigateTo function with stale request guards', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(source, /async function navigateTo\(view, opts = \{\}\)/);
  assert.match(source, /state\.navigationSeq \+= 1/);
  assert.match(source, /if \(seq !== state\.navigationSeq\) return;/);
  assert.match(source, /button\.addEventListener\('click', \(\) => navigateTo\(button\.dataset\.view\)\)/);
  assert.match(source, /window\.addEventListener\('popstate', \(\) =>/);
  assert.doesNotMatch(source, /button\.addEventListener\('click', \(\) => setView/);
});
