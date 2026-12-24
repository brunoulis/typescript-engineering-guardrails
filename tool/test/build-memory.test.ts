import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(__dirname, '../../..');
// Smallest heap install.sh, install.ps1 and the run-audit wrappers give `npm run build`.
const INSTALLER_MIN_HEAP_MB = 256;

test('npm run build compiles within the smallest installer heap', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts: { build: string } };
  const compile = /^tsc((?: --\w+)*) && /.exec(pkg.scripts.build);
  assert.ok(compile, `unexpected build script: ${pkg.scripts.build}`);
  const flags = (compile[1] ?? '').split(' ').filter(Boolean);
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const result = spawnSync(
    process.execPath,
    [`--max-old-space-size=${INSTALLER_MIN_HEAP_MB}`, path.join(root, 'node_modules/typescript/bin/tsc'), ...flags, '--noEmit'],
    { cwd: root, encoding: 'utf8', env },
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
