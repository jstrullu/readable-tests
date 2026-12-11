import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { liveOutcome, readNewLines } from '../src/runner';
import { ResultStore } from '../src/store';
import { TestResult } from '../src/model';

test('Compteur en direct : lignes réelles VSTest (console normal) et MTP (--output detailed)', () => {
  // Sorties capturées : xUnit 2.9 + VSTest 18.12 (dotnet 10), TUnit 1.72 (MTP 2.4).
  const vstest = [
    '[xUnit.net 00:00:00.94]     Demo.CalcTests.Sk [SKIP]',
    '[xUnit.net 00:00:01.20]     Demo.CalcTests.Ko [FAIL]',
    '  Passed Demo.CalcTests.Th(x: 1) [5 ms]',
    '  Passed Demo.CalcTests.Th(x: 2) [< 1 ms]',
    '  Skipped Demo.CalcTests.Sk [1 ms]',
    '  Failed Demo.CalcTests.Ko [14 ms]',
    '  Error Message:',
    'Failed!  - Failed:     1, Passed:     3, Skipped:     1, Total:     5, Duration: 347 ms - xv.dll (net10.0)',
  ];
  const mtp = [
    'skipped Sk (12ms)',
    'passed Ok (346ms)',
    'passed Th(2) (319ms)',
    'failed Ko (465ms)',
    '  TUnit.Engine.Exceptions.TestFailedException: [Test Failure] AssertionException: Expected to be 2',
    'Test run summary: Failed! - /tmp/tu.dll (net10.0|x64)',
    '  failed: 1',
    '  succeeded: 3',
  ];
  assert.deepEqual(vstest.map(liveOutcome).filter(Boolean), ['passed', 'passed', 'skipped', 'failed']);
  assert.deepEqual(mtp.map(liveOutcome).filter(Boolean), ['skipped', 'passed', 'passed', 'failed']);
});

test('Progression JS : seules les lignes complètes, à partir de la dernière lue', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-live-'));
  const f = path.join(dir, 'progress.ndjson');
  try {
    assert.deepEqual(readNewLines(f, 0), [], 'fichier absent');
    fs.writeFileSync(f, '{"a":1}\n{"b":');
    assert.deepEqual(readNewLines(f, 0), ['{"a":1}'], 'ligne en cours d\'écriture ignorée');
    fs.appendFileSync(f, '2}\n');
    assert.deepEqual(readNewLines(f, 1), ['{"b":2}']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Store : résultats en direct ajoutés sans retirer les tests encore en cours', () => {
  const P = '/w/package.json';
  const r = (name: string, outcome: TestResult['outcome'], file = '/w/a.test.ts'): TestResult =>
    ({ project: P, className: 'a.test.ts', methodName: name, displayName: name, outcome, durationMs: 1, file, suite: [] } as unknown as TestResult);
  const store = new ResultStore([r('one', 'passed'), r('two', 'passed'), r('other', 'passed', '/w/b.test.ts')]);
  const target = { kind: 'js' as const, tests: [{ file: '/w/a.test.ts', fullName: '', path: [] }] };
  store.markRunning(P, target);
  store.merge(P, target, [r('one', 'failed'), r('other', 'failed', '/w/b.test.ts')]);
  const by = (n: string) => store.all().find(x => x.methodName === n)!.outcome;
  assert.equal(by('one'), 'failed');
  assert.equal(by('two'), 'running', 'pas encore reçu : reste en cours');
  assert.equal(by('other'), 'passed', 'hors cible : inchangé');
});

test('Reporters : une ligne JSON par fichier terminé (Jest onTestResult, Vitest onTestModuleEnd)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-rep-'));
  const progress = path.join(dir, 'progress.ndjson');
  process.env.READABLE_TESTS_PROGRESS = progress;
  try {
    const Jest = require(path.resolve(__dirname, '../../reporters/jest.cjs'));
    const jest = new Jest({ rootDir: dir });
    const file = (n: string, status: string) => ({ testFilePath: `/w/${n}.test.js`, testResults: [{ title: n, ancestorTitles: [], status, duration: 1, failureMessages: [] }] });
    jest.onTestResult({}, file('a', 'passed'));
    jest.onTestResult({}, file('b', 'failed'));
    const lines = readNewLines(progress, 0).map(l => JSON.parse(l));
    assert.deepEqual(lines.map(l => l.tests.map((x: { name: string; state: string }) => `${x.name}:${x.state}`)), [['a:passed'], ['b:failed']]);

    fs.rmSync(progress);
    const { default: Vitest } = await import(path.resolve(__dirname, '../../reporters/vitest.mjs'));
    const testCase = { id: 't1', name: 'adds', parent: { type: 'module' }, result: () => ({ state: 'passed', errors: [] }), diagnostic: () => ({ duration: 2 }), location: { line: 3 } };
    new Vitest().onTestModuleEnd({ moduleId: '/w/sum.test.ts', errors: () => [], children: { allTests: () => [testCase] } });
    const [v] = readNewLines(progress, 0).map(l => JSON.parse(l));
    assert.deepEqual(v.tests.map((x: { file: string; name: string; state: string; line: number }) => [x.file, x.name, x.state, x.line]), [['/w/sum.test.ts', 'adds', 'passed', 3]]);
  } finally {
    delete process.env.READABLE_TESTS_PROGRESS;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
