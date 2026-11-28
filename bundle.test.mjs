import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFile, cp, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readBundle} from './bundle.mjs';

test('保留交换中的字节与场景', async () => {
  const actual = await readBundle();
  assert.deepEqual(actual.source, await readFile('fixtures/program.txt'));
  assert.deepEqual(actual.data, JSON.parse(await readFile('fixtures/scenario.json')));
});

test('能发现交换后被改写的源码', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'news-bundle-'));
  try {
    await cp('fixtures', scratch, {recursive: true});
    await appendFile(join(scratch, 'program.txt'), '\n');
    await assert.rejects(readBundle(scratch), /program.txt/);
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
});
