import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { firstExistingInside, isInside, projectReferences, TestProject, watchTargets } from '../src/projects';

const R = path.resolve('/repo');
const at = (...p: string[]) => path.join(R, ...p);
const dotnet = (csproj: string, references: string[] = []): TestProject =>
  ({ path: at(csproj), runner: 'vstest', framework: 'xunit', targetFrameworks: [], references: references.map(r => at(r)) });

const shopTests = dotnet('Shop.Tests/Shop.Tests.csproj', ['Shop/Shop.csproj', 'Common/Common.csproj']);
const billingTests = dotnet('Billing.Tests/Billing.Tests.csproj', ['Common/Common.csproj']);
const web: TestProject = { path: at('web/package.json'), runner: 'vitest', framework: 'vitest', targetFrameworks: [], root: at('web') };
const ngApp: TestProject = { path: at('ng/angular.json') + '#app', runner: 'angular', framework: 'vitest', targetFrameworks: [], root: at('ng'), angularRoot: '' };
const ngLib: TestProject = { path: at('ng/angular.json') + '#lib', runner: 'angular', framework: 'vitest', targetFrameworks: [], root: at('ng'), angularRoot: 'projects/lib' };
const all = [shopTests, billingTests, web, ngApp, ngLib];

test('watch : un fichier .NET relance seulement les projets de test qui le référencent', () => {
  assert.deepEqual(watchTargets(at('Shop/Cart.cs'), all), [shopTests.path]);
  assert.deepEqual(watchTargets(at('Shop.Tests/CartTests.cs'), all), [shopTests.path]);
  assert.deepEqual(watchTargets(at('Common/Money.cs'), all), [shopTests.path, billingTests.path]);
  assert.deepEqual(watchTargets(at('Directory.Build.props'), all), [shopTests.path, billingTests.path], 'hors projet : tout .NET');
});

test('watch : JS relance le projet le plus profond, ignore bin/obj/node_modules et les fichiers sans effet', () => {
  assert.deepEqual(watchTargets(at('web/src/a.ts'), all), [web.path]);
  assert.deepEqual(watchTargets(at('ng/src/app.ts'), all), [ngApp.path]);
  assert.deepEqual(watchTargets(at('ng/projects/lib/src/x.ts'), all), [ngLib.path]);
  assert.deepEqual(watchTargets(at('Shop/obj/Debug/x.cs'), all), []);
  assert.deepEqual(watchTargets(at('web/node_modules/x/index.js'), all), []);
  assert.deepEqual(watchTargets(at('README.md'), all), []);
  assert.deepEqual(watchTargets(at('Shop/site.ts'), all), [], 'front-end hors projet JS : pas de run .NET');
});

test('projectReferences : transitif, séparateurs Windows, cycles', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-refs-'));
  const write = (rel: string, refs: string[]) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), `<Project>${refs.map(r => `<ProjectReference Include="${r}" />`).join('')}</Project>`);
  };
  fs.mkdirSync(path.join(dir, '.git'));
  write('T/T.csproj', ['..\\A\\A.csproj', '$(Root)/X.csproj']);
  write('A/A.csproj', ['../B/B.csproj']);
  write('B/B.csproj', ['../A/A.csproj']);
  try {
    assert.deepEqual(projectReferences(path.join(dir, 'T/T.csproj')).sort(), [path.join(dir, 'A/A.csproj'), path.join(dir, 'B/B.csproj')]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('projectReferences : un Include qui ne vise pas un fichier projet n\'est pas suivi', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-refs-evil-'));
  fs.mkdirSync(path.join(dir, 'T'));
  fs.writeFileSync(path.join(dir, 'secret.txt'), '<ProjectReference Include="x/X.csproj" />');
  fs.writeFileSync(path.join(dir, 'T/T.csproj'), '<Project><ProjectReference Include="../secret.txt" /></Project>');
  try {
    assert.deepEqual(projectReferences(path.join(dir, 'T/T.csproj')), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('isInside / firstExistingInside : `..` et chemins absolus sortent de la racine', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-inside-'));
  const root = path.join(dir, 'ws');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/a.ts'), '');
  fs.writeFileSync(path.join(dir, 'outside.txt'), '');
  try {
    assert.ok(isInside(root, root) && isInside(root, path.join(root, 'src/a.ts')));
    assert.ok(!isInside(root, path.join(root, '..', 'outside.txt')) && !isInside(root, path.join(dir, 'wsx')));
    assert.equal(firstExistingInside([root], 'src/a.ts'), path.join(root, 'src/a.ts'));
    assert.equal(firstExistingInside([root], '../outside.txt'), undefined, 'existe mais hors de la racine');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('isInside / firstExistingInside : un lien symbolique qui sort de la racine est refusé', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-symlink-'));
  const root = path.join(dir, 'ws');
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(dir, 'out'));
  fs.writeFileSync(path.join(dir, 'out', 's.txt'), '');
  fs.symlinkSync(path.join(dir, 'out'), path.join(root, 'lnk'), 'dir');
  try {
    assert.ok(!isInside(root, path.join(root, 'lnk', 's.txt')));
    assert.equal(firstExistingInside([root], 'lnk/s.txt'), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('projectReferences : un Include absolu ou en `..` vers un .csproj hors dépôt n\'est pas suivi', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-refs-out-'));
  fs.mkdirSync(path.join(dir, 'repo/T'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'repo/.git'));
  fs.mkdirSync(path.join(dir, 'ext'));
  fs.writeFileSync(path.join(dir, 'ext/X.csproj'), '<Project/>');
  fs.writeFileSync(path.join(dir, 'repo/T/T.csproj'),
    `<Project><ProjectReference Include="${path.join(dir, 'ext/X.csproj')}" /><ProjectReference Include="../../ext/X.csproj" /></Project>`);
  try {
    assert.deepEqual(projectReferences(path.join(dir, 'repo/T/T.csproj')), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
