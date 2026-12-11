// The folder must stand alone: it is copied or published into a public repository. These checks read its own
// files and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';

const root = dirname(fileURLToPath(import.meta.url));
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else files.push(path);
  }
})(root);
const sources = files.filter((f) => f.endsWith('.js'));

test('every import stays inside the folder or names a Node built-in (tests only)', () => {
  assert.ok(sources.length >= 15);
  for (const file of sources) {
    const text = readFileSync(file, 'utf8');
    for (const [, target] of text.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)) {
      if (target.startsWith('node:')) {
        assert.ok(file.endsWith('.test.js'), `${relative(root, file)} imports ${target}: only tests may use Node built-ins`);
      } else {
        assert.ok(target.startsWith('./') || target.startsWith('../'), `${relative(root, file)} imports the package ${target}`);
        assert.ok(!relative(root, resolve(dirname(file), target)).startsWith('..'), `${relative(root, file)} imports ${target} from outside the folder`);
      }
    }
  }
});

test('the library itself uses nothing that only Node has', () => {
  for (const file of sources.filter((f) => !f.endsWith('.test.js'))) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /\b(require\(|process\.|Buffer\b|__dirname)/, relative(root, file));
  }
});

test('the folder holds only source files, its package file and its README', () => {
  for (const file of files) assert.match(relative(root, file), /^(README\.md|package\.json|[\w/.-]+\.js)$/, file);
});

test('no catalogue file is present: the catalogue is vendor data and is given to the library at run time', () => {
  for (const file of files) assert.doesNotMatch(relative(root, file), /qme\d|\.json$(?<!package\.json)/i);
});
