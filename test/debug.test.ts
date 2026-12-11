import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DebugRequest, TestRunner } from '../src/runner';

test('Debug : le binaire de test est lancé par le débogueur (coreclr) et ses résultats sont lus', async () => {
  const fixture = path.resolve(__dirname, '../../test/fixtures/xunit3/fake-xunit.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbg-'));
  const runner = new TestRunner({ append: () => {}, appendLine: () => {} } as never, tmp);
  const requests: DebugRequest[] = [];
  // Débogueur simulé : lance le programme demandé, comme le ferait VS Code.
  runner.debug = async req => {
    requests.push(req);
    if (req.kind === 'launch') { spawnSync(req.command, req.args, { cwd: req.cwd, env: { ...process.env, ...req.env } }); }
  };
  try {
    const cmd = { command: process.execPath, args: [fixture], cwd: tmp, targetPath: fixture, env: { FAKE_XUNIT_ARGS: path.join(tmp, 'args.json') } };
    const res = await runner.runXunit({ path: path.join(tmp, 'X.Tests.csproj'), runner: 'xunit3', framework: 'xunit3', targetFrameworks: [] },
      cmd, ['-method', 'Demo.Calc.Ko'], []);
    if (!res.ok) { assert.fail(res.error); }
    assert.equal(res.results[0].outcome, 'failed');
    assert.equal(requests.length, 1);
    const req = requests[0];
    assert.ok(req.kind === 'launch' && req.type === 'coreclr');
    assert.deepEqual(req.args.slice(-2), ['-method', 'Demo.Calc.Ko']);
    assert.equal(req.env.FAKE_XUNIT_ARGS, cmd.env.FAKE_XUNIT_ARGS, 'variables de launchSettings transmises');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
