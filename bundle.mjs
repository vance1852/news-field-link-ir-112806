import {readFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

export async function readBundle(root = 'fixtures') {
  const hash = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  const files = {};
  for (const name of ['program.txt', 'scenario.json']) {
    const file = await readFile(join(root, name));
    if (createHash('sha256').update(file).digest('hex') !== hash[name]) {
      throw new Error('资料原始字节与清单不符 ' + name);
    }
    files[name] = file;
  }
  return {source: files['program.txt'], data: JSON.parse(files['scenario.json'])};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const input = await readBundle(process.argv[2]);
  console.log(JSON.stringify({bytes: input.source.length, fields: Object.keys(input.data).sort()}));
}
