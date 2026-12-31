import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { TestRunner } from '../src/runner';

test('Runner.exec : pas de shell, un argument avec ";" reste un argument (RT-53)', async () => {
  const runner = new TestRunner({ append: () => {}, appendLine: () => {} } as never, process.cwd());
  const exec = (runner as unknown as { exec: (c: string, a: string[], cwd: string, o: object) => Promise<{ code: number | null; stdout: string }> }).exec.bind(runner);
  // Avec shell:true, `;echo INJECTED_MARK` serait exécuté et imprimé sur sa propre ligne.
  const res = await exec(process.execPath, ['-p', '1', 'x;echo INJECTED_MARK'], process.cwd(), { quiet: true, capture: true });
  assert.equal(res.code, 0);
  assert.ok(!res.stdout.split(/\r?\n/).includes('INJECTED_MARK'), res.stdout);
});

test('package.json : l\'extension refuse les espaces de travail non approuvés (RT-53)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
  assert.equal(pkg.capabilities?.untrustedWorkspaces?.supported, false);
});
