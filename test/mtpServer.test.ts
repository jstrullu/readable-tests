import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MtpNode, nodeToResult, selectNodes } from '../src/mtpServer';
import { resultKey, TestResult } from '../src/model';
import { ResultStore } from '../src/store';
import { TestRunner } from '../src/runner';

// Nœud réel (TUnit 1.72, MTP 2.4), chemin de fichier raccourci.
const REAL: MtpNode = {
  uid: 'Demo.CalcTests.1.1.Th(System.Int32).2.1.0', 'display-name': 'Th(2)', 'time.duration-ms': 1499.7, 'node-type': 'action',
  'location.type': 'Demo.CalcTests', 'location.method': 'Th(System.Int32)', 'location.file': '/src/T.cs', 'location.line-start': 6,
  'execution-state': 'failed', 'error.message': 'Expected to be 2', 'error.stacktrace': '   at Demo.CalcTests.Th()',
};

test('MTP serveur : nœud → résultat avec la même clé que le TRX', () => {
  const r = nodeToResult(REAL, 'P')!;
  assert.deepEqual([r.className, r.methodName, r.displayName, r.outcome, r.durationMs, r.message], ['Demo.CalcTests', 'Th', 'Th(2)', 'failed', 1499.7, 'Expected to be 2']);
  assert.equal(nodeToResult({ ...REAL, 'execution-state': 'in-progress' }, 'P')!.outcome, 'running');
  assert.equal(nodeToResult({ ...REAL, 'execution-state': 'discovered' }, 'P')!.outcome, 'notRun');
  assert.equal(nodeToResult({ ...REAL, 'node-type': 'group' }, 'P'), undefined, 'nœud de regroupement ignoré');
});

test('MTP serveur : sélection des nœuds selon la cible', () => {
  const ok: MtpNode = { ...REAL, uid: 'ok', 'display-name': 'Ok', 'location.method': 'Ok' };
  const other: MtpNode = { ...REAL, uid: 'x', 'location.type': 'Demo.Other', 'display-name': 'Ok', 'location.method': 'Ok' };
  const nodes = [REAL, ok, other];
  assert.equal(selectNodes(nodes, { kind: 'all' }, 'P'), undefined);
  assert.deepEqual(selectNodes(nodes, { kind: 'class', className: 'Demo.CalcTests' }, 'P')!.map(n => n.uid), [REAL.uid, 'ok']);
  assert.deepEqual(selectNodes(nodes, { kind: 'methods', fqns: ['Demo.CalcTests.Th'] }, 'P')!.map(n => n.uid), [REAL.uid]);
  assert.deepEqual(selectNodes(nodes, { kind: 'methods', fqns: ['Nope.X'] }, 'P'), []);
});

test('Store : résultats en direct non confirmés retirés, découverte sans écraser', () => {
  const r = (methodName: string, outcome: TestResult['outcome']): TestResult => ({ project: 'P', className: 'C', methodName, displayName: methodName, outcome, durationMs: 0 });
  const store = new ResultStore([r('Known', 'failed')]);
  store.addDiscovered('P', [r('Known', 'notRun'), r('New', 'notRun')]);
  const by = (n: string) => store.all().find(x => x.methodName === n)?.outcome;
  assert.equal(by('Known'), 'failed', 'résultat connu conservé');
  assert.equal(by('New'), 'notRun');
  store.markRunning('P', { kind: 'all' });
  store.merge('P', { kind: 'all' }, [r('Ghost', 'passed')]);
  store.apply('P', { kind: 'methods', fqns: ['C.Known'] }, [r('Known', 'passed')]);
  assert.equal(by('Ghost'), undefined, 'reçu en direct, absent du TRX : retiré');
  assert.equal(by('Known'), 'passed');
});

test('MTP serveur : session complète (contrôleur ignoré, découverte, exécution filtrée, TRX final)', { timeout: 30_000 }, async () => {
  const fixture = path.resolve(__dirname, '../../test/fixtures/fake-mtp-server.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mtp-srv-'));
  const logFile = path.join(tmp, 'wanted.json');
  const logged: string[] = [];
  const runner = new TestRunner({ append: () => {}, appendLine: (l: string) => logged.push(l) } as never, tmp);
  const project = { path: path.join(tmp, 'Shop.Tests.csproj'), runner: 'mtp' as const, framework: 'tunit' as const, targetFrameworks: [] };
  const cmd = { command: process.execPath, args: [fixture], cwd: tmp, targetPath: fixture, env: { FAKE_MTP_LOG: logFile } };
  try {
    const discovered = await runner.discoverMtp(project, cmd);
    assert.deepEqual(discovered.map(x => `${x.displayName}=${x.outcome}`), ['Total_IsComputed=notRun', 'Discount(0.5)=notRun', 'Discount(1.5)=notRun']);

    const live: string[] = [];
    const res = await runner.runMtpServer(project, cmd, { kind: 'methods', fqns: ['Shop.Tests.CartTests.Discount'] }, [],
      rs => live.push(...rs.map(x => `${x.displayName}:${x.outcome}`)));
    if (!res?.ok) { assert.fail(res ? res.error : 'pas de connexion'); }
    assert.deepEqual(JSON.parse(fs.readFileSync(logFile, 'utf8')), ['Discount(0.5)', 'Discount(1.5)'], 'seuls les tests ciblés sont demandés');
    assert.deepEqual(live, ['Discount(0.5):running', 'Discount(1.5):running', 'Discount(0.5):running', 'Discount(0.5):passed', 'Discount(1.5):running', 'Discount(1.5):failed']);
    const liveKeys = new Set(res.results.filter(x => x.methodName === 'Discount').map(resultKey));
    assert.equal(liveKeys.size, 2, 'mêmes clés que le TRX');
    assert.deepEqual(logged.filter(l => /error|erreur/i.test(l)), [], 'aucune requête envoyée au contrôleur');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('MTP serveur en debug : un seul processus (pas de TRX, donc pas de contrôleur), résultats du protocole', { timeout: 30_000 }, async () => {
  const { spawn } = await import('child_process');
  const fixture = path.resolve(__dirname, '../../test/fixtures/fake-mtp-server.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mtp-dbg-'));
  const runner = new TestRunner({ append: () => {}, appendLine: () => {} } as never, tmp);
  const requests: string[][] = [];
  // Débogueur simulé : lance le programme demandé et rend la main à la fin de la session.
  runner.debug = req => new Promise(resolve => {
    if (req.kind !== 'launch') { return resolve(); }
    requests.push([req.type, ...req.args]);
    spawn(req.command, req.args, { cwd: req.cwd, env: { ...process.env, ...req.env }, stdio: 'ignore' }).on('exit', () => resolve());
  });
  const project = { path: path.join(tmp, 'Shop.Tests.csproj'), runner: 'mtp' as const, framework: 'tunit' as const, targetFrameworks: [] };
  const cmd = { command: process.execPath, args: [fixture], cwd: tmp, targetPath: fixture, env: { FAKE_MTP_LOG: path.join(tmp, 'wanted.json') } };
  try {
    const res = await runner.runMtpServer(project, cmd, { kind: 'all' }, [], () => {});
    if (!res?.ok) { assert.fail(res ? res.error : 'pas de connexion'); }
    assert.equal(requests.length, 1);
    assert.equal(requests[0][0], 'coreclr');
    assert.ok(requests[0].includes('--server'), 'lancé en mode serveur sous le débogueur');
    assert.ok(!requests[0].includes('--report-trx'), 'pas de TRX : il ajouterait un processus contrôleur');
    assert.deepEqual(res.results.map(r => `${r.displayName}=${r.outcome}`).sort(), ['Discount(0.5)=passed', 'Discount(1.5)=failed', 'Total_IsComputed=failed']);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
