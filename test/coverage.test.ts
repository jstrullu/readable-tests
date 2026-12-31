import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findCoverageSettings, mergeCoverage, parseCobertura, readCoverage } from '../src/coverage';
import { TestRunner } from '../src/runner';

const fixture = (n: string) => path.resolve(__dirname, '../../test/fixtures/coverage', n);

test('Cobertura Microsoft Code Coverage (TUnit, VSTest) : chemin absolu, lignes de la classe, branches', () => {
  const [c, ...rest] = parseCobertura(fs.readFileSync(fixture('mscodecoverage.cobertura.xml'), 'utf8'), ['/src']);
  assert.equal(rest.length, 0);
  assert.equal(c.file, path.normalize('/src/lib/Calc.cs'));
  assert.deepEqual(c.lines, { 3: 1, 4: 1, 5: 1, 6: 1, 7: 1, 8: 0 });
  assert.deepEqual(c.branches, { 5: [1, 2] });
});

test('Cobertura Jest / Vitest : chemin relatif au <source>, lignes de méthode ignorées', () => {
  const [c] = parseCobertura(fs.readFileSync(fixture('jest-cobertura-coverage.xml'), 'utf8'));
  assert.equal(c.file, path.join('/src/web', 'src/calc.js'));
  assert.deepEqual(c.lines, { 1: 1, 3: 1, 4: 1, 6: 0, 7: 1 }, 'la ligne 2 (déclaration de méthode) n\'est pas une ligne de la classe');
  assert.deepEqual(c.branches, { 3: [1, 2] });
});

test('Couverture fusionnée : exécutions cumulées, branches au maximum', () => {
  const [m] = mergeCoverage([
    { file: 'a.cs', lines: { 1: 1, 2: 2 }, branches: { 2: [0, 2] } },
    { file: 'a.cs', lines: { 2: 3, 4: 0 }, branches: { 2: [1, 2] } },
  ]);
  assert.deepEqual(m.lines, { 1: 1, 2: 5, 4: 0 });
  assert.deepEqual(m.branches, { 2: [1, 2] });
});

test('Couverture lue dans un sous-dossier (VSTest : <guid>/<nom>.cobertura.xml)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-'));
  try {
    fs.mkdirSync(path.join(tmp, 'b5f9'));
    fs.copyFileSync(fixture('mscodecoverage.cobertura.xml'), path.join(tmp, 'b5f9', 'host_2026-12-14.cobertura.xml'));
    fs.writeFileSync(path.join(tmp, 'results.trx'), '<TestRun />');
    assert.deepEqual(readCoverage(tmp, ['/src']).map(c => c.file), [path.normalize('/src/lib/Calc.cs')]);
    assert.deepEqual(readCoverage(path.join(tmp, 'absent')), []);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('MTP avec couverture : --coverage Cobertura, coverage.settings.xml du projet, rapport lu', { timeout: 30_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mtp-cov-'));
  const argsFile = path.join(tmp, 'args.json');
  fs.writeFileSync(path.join(tmp, 'coverage.settings.xml'), '<Configuration />');
  const runner = new TestRunner({ append: () => {}, appendLine: () => {} } as never, path.join(tmp, 'runs'));
  runner.coverage = true;
  const fake = path.resolve(__dirname, '../../test/fixtures/fake-mtp-server.js');
  const project = { path: path.join(tmp, 'Shop.Tests.csproj'), runner: 'mtp' as const, framework: 'tunit' as const, targetFrameworks: [] };
  const cmd = { command: process.execPath, args: [fake], cwd: tmp, targetPath: fake, env: { FAKE_MTP_LOG: path.join(tmp, 'wanted.json'), FAKE_MTP_ARGS: argsFile, FAKE_MTP_SRC: path.join(tmp, 'Calc.cs') } };
  try {
    const res = await runner.runMtpServer(project, cmd, { kind: 'all' }, [], () => {});
    if (!res?.ok) { assert.fail(res ? res.error : 'pas de connexion'); }
    const args = JSON.parse(fs.readFileSync(argsFile, 'utf8')) as string[];
    assert.ok(args.includes('--coverage'));
    assert.equal(args[args.indexOf('--coverage-output-format') + 1], 'cobertura');
    assert.equal(args[args.indexOf('--coverage-settings') + 1], path.join(tmp, 'coverage.settings.xml'));
    assert.deepEqual(res.coverage?.map(c => c.file), [path.join(tmp, 'Calc.cs')]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('Réglages de couverture : à côté du projet, sinon en remontant jusqu\'à la racine du dépôt', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'covset-'));
  const touch = (rel: string) => { fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), ''); };
  try {
    touch('outside.runsettings');
    touch('repo/.git/HEAD');
    touch('repo/src/A/A.csproj');
    touch('repo/src/B/B.csproj');
    touch('repo/src/B/x.runsettings');
    touch('repo/src/B/y.runsettings');
    const project = (p: string) => path.join(tmp, 'repo/src', p);
    assert.equal(findCoverageSettings(project('A/A.csproj')), undefined, 'arrêt à la racine du dépôt, pas au-dessus');
    touch('repo/coverage.runsettings');
    touch('repo/ci.runsettings');
    assert.equal(findCoverageSettings(project('A/A.csproj')), path.join(tmp, 'repo/coverage.runsettings'));
    assert.equal(findCoverageSettings(project('B/B.csproj')), path.join(tmp, 'repo/coverage.runsettings'), 'plusieurs *.runsettings : ambigu, on remonte');
    touch('repo/src/A/coverage.settings.xml');
    assert.equal(findCoverageSettings(project('A/A.csproj')), path.join(tmp, 'repo/src/A/coverage.settings.xml'), 'le plus proche gagne');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('Cobertura : un chemin absolu hors <source> et hors racines est écarté, sous une racine il est gardé', () => {
  const xml = (f: string) => `<coverage><sources><source>/ws/src</source></sources><packages><package><classes>` +
    `<class filename="${f}"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>`;
  assert.deepEqual(parseCobertura(xml('/etc/passwd'), ['/ws']), []);
  assert.deepEqual(parseCobertura(xml('/ws/lib/A.cs'), ['/ws']).map(c => c.file), [path.normalize('/ws/lib/A.cs')]);
});

test('Cobertura : un nom de fichier qui sort de la <source> par `..` n\'est pas résolu hors de celle-ci', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-cov-'));
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(dir, 'outside.ts'), '');
  const xml = `<coverage><sources><source>${src}</source></sources><packages><package><classes>` +
    `<class filename="../outside.ts"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>`;
  try {
    const [c] = parseCobertura(xml);
    assert.equal(c.file, '../outside.ts', 'repli : nom brut, jamais le fichier hors <source>');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
