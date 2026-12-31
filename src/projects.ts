import * as fs from 'fs';
import * as path from 'path';
import { IGNORED } from './buildTracker';

/** `xunit3` : ligne de commande native de xUnit v3 (binaire lancé directement, sans MTP). */
export type Runner = 'vstest' | 'mtp' | 'xunit3' | 'vitest' | 'jest' | 'angular';
export type Framework = 'tunit' | 'xunit3' | 'xunit' | 'nunit' | 'mstest' | 'vitest' | 'jest' | 'unknown';

export interface TestProject {
  /** Identifiant unique : chemin du .csproj, du package.json, ou "angular.json#projet" */
  path: string;
  runner: Runner;
  framework: Framework;
  targetFrameworks: string[];
  /** JS : répertoire de travail (racine du package / workspace Angular) */
  root?: string;
  /** Nom affiché (sinon déduit du chemin) */
  label?: string;
  /** Angular : nom du projet dans angular.json et sa racine relative */
  angularProject?: string;
  angularRoot?: string;
  /** Angular : option "exclude" de la cible test d'angular.json (remplacée par --exclude en ligne de commande) */
  angularExclude?: string[];
  /** JS : runner introuvable dans les node_modules (npm install non fait) */
  notInstalled?: boolean;
  /** .NET : .csproj référencés (ProjectReference, transitivement) */
  references?: string[];
}

export function isNodeRunner(r: Runner): boolean { return r === 'vitest' || r === 'jest' || r === 'angular'; }

const TEST_MARKERS = /Microsoft\.NET\.Test\.Sdk|<IsTestProject>\s*true|"(xunit|xunit\.v3|NUnit|MSTest|MSTest\.Sdk|TUnit)[".]|Sdk="MSTest\.Sdk|Include="TUnit/i;

/** Contenu du .csproj + des Directory.Build.props parents (TUnit y est souvent référencé). */
function effectiveContent(csproj: string): string {
  let content = fs.readFileSync(csproj, 'utf8');
  let dir = path.dirname(csproj);
  for (let i = 0; i < 10; i++) {
    for (const f of ['Directory.Build.props', 'Directory.Packages.props']) {
      // Faux positif : f parcourt un tableau littéral (Directory.Build.props, Directory.Packages.props) ; dir remonte depuis le .csproj du workspace.
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      const p = path.join(dir, f);
      if (fs.existsSync(p)) {
        try { content += '\n' + fs.readFileSync(p, 'utf8'); } catch { /* ignore */ }
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) { break; }
    dir = parent;
  }
  // Directory.Packages.props (gestion centralisée) liste les versions de TOUS les paquets du dépôt :
  // un <PackageVersion Include="TUnit"> ne veut pas dire que ce projet référence TUnit.
  return content.replace(/<PackageVersion\b[^>]*?(?:\/>|>[\s\S]*?<\/PackageVersion>)/gi, '');
}

export function detectFramework(content: string): Framework {
  if (/Include="TUnit(\.Engine)?"/i.test(content)) { return 'tunit'; }
  if (/Include="xunit\.v3/i.test(content)) { return 'xunit3'; }
  if (/Include="xunit"|Include="xunit\.core"/i.test(content)) { return 'xunit'; }
  if (/Include="NUnit"/i.test(content)) { return 'nunit'; }
  if (/Include="MSTest|Sdk="MSTest\.Sdk/i.test(content)) { return 'mstest'; }
  return 'unknown';
}

export function detectRunner(content: string, framework: Framework): Runner {
  if (framework === 'tunit') { return 'mtp'; }
  // xUnit v3 : le binaire n'expose la ligne de commande MTP qu'avec UseMicrosoftTestingPlatformRunner=true.
  // Sinon c'est la ligne de commande native (-class, -method, -result-trx), quel que soit le mode de dotnet test.
  if (framework === 'xunit3') { return /<UseMicrosoftTestingPlatformRunner>\s*true/i.test(content) ? 'mtp' : 'xunit3'; }
  if (/<(UseMicrosoftTestingPlatformRunner|EnableMSTestRunner|EnableNUnitRunner|TestingPlatformDotnetTestSupport)>\s*true/i.test(content)) { return 'mtp'; }
  return 'vstest';
}

export function inspectProject(csproj: string, override: 'auto' | Runner = 'auto'): TestProject | undefined {
  let content: string;
  try { content = effectiveContent(csproj); } catch { return undefined; }
  const own = fs.readFileSync(csproj, 'utf8');
  if (!TEST_MARKERS.test(content) || /<IsTestProject>\s*false/i.test(own)) { return undefined; }
  // Le Directory.Build.props peut référencer TUnit pour tout le dépôt : on ne garde que les projets
  // qui se déclarent test ou référencent eux-mêmes un framework.
  if (!TEST_MARKERS.test(own) && !/<IsTestProject>\s*true/i.test(content)) { return undefined; }

  // Le framework référencé par le projet lui-même prime sur celui hérité des fichiers parents.
  const ownFramework = detectFramework(own);
  const framework = ownFramework !== 'unknown' ? ownFramework : detectFramework(content);
  const runner = override === 'auto' ? detectRunner(content, framework) : override;
  const tfms = /<TargetFrameworks?>\s*([^<]+)</i.exec(own)?.[1].split(';').map(s => s.trim()).filter(Boolean) ?? [];
  return { path: csproj, runner, framework, targetFrameworks: tfms, references: projectReferences(csproj) };
}

/** realpath d'un chemin qui peut ne pas exister : on résout le plus proche ancêtre existant, puis on recolle le reste. */
function realPath(p: string): string {
  try { return fs.realpathSync(p); } catch {
    const parent = path.dirname(p);
    return parent === p ? p : path.join(realPath(parent), path.basename(p));
  }
}

/** Vrai si `target` est `base` ou se trouve dessous une fois les liens symboliques résolus : garde contre `..`, chemins absolus et symlinks sortants. */
export function isInside(base: string, target: string): boolean {
  const rel = path.relative(realPath(base), realPath(target));
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/** Premier `rel` existant sous l'une des racines ; un `rel` qui sort de sa racine (`..`) est ignoré. */
export function firstExistingInside(roots: string[], rel: string): string | undefined {
  // Validé : le chemin n'est retenu que s'il reste sous sa racine (isInside).
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  return roots.map(r => ({ r, p: path.join(r, rel) })).find(({ r, p }) => isInside(r, p) && fs.existsSync(p))?.p;
}

/** Racine du dépôt (.git) ou de la solution (.sln/.slnx) au-dessus d'un projet ; à défaut, son dossier. */
function repoRoot(csproj: string): string {
  for (let dir = path.dirname(csproj); ; dir = path.dirname(dir)) {
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { /* illisible : on remonte */ }
    if (names.some(n => n === '.git' || /\.slnx?$/i.test(n))) { return dir; }
    if (path.dirname(dir) === dir) { return path.dirname(csproj); }
  }
}

/** .csproj référencés par ProjectReference, transitivement (les chemins avec propriétés MSBuild sont ignorés). */
export function projectReferences(csproj: string, seen = new Set<string>(), root = repoRoot(csproj)): string[] {
  let content: string;
  try { content = fs.readFileSync(csproj, 'utf8'); } catch { return []; }
  for (const m of content.matchAll(/<ProjectReference\b[^>]*\bInclude="([^"$]+)"/gi)) {
    // Validé : seul un Include .csproj/.fsproj/.vbproj sous la racine du dépôt est suivi (tests juste en dessous).
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    const ref = path.resolve(path.dirname(csproj), m[1].replace(/[\\/]/g, path.sep));
    // Seuls les fichiers projet sont suivis : un Include détourné ne fait pas lire un fichier quelconque.
    if (!/\.(?:cs|fs|vb)proj$/i.test(ref)) { continue; }
    // ...et il doit rester sous la racine du dépôt/solution (pas d'Include absolu ni de `..` hors dépôt).
    if (!isInside(root, ref)) { continue; }
    if (!seen.has(ref)) { seen.add(ref); projectReferences(ref, seen, root); }
  }
  return [...seen];
}

/** Fichiers dont la modification peut changer le résultat d'un test .NET. */
const DOTNET_INPUT = /\.(cs|fs|vb|razor|cshtml|xaml|resx|json|config|csproj|fsproj|vbproj|props|targets)$/i;

/**
 * Mode watch : projets de test à relancer après l'enregistrement d'un fichier.
 * - JS : le projet dont la racine (Angular : racine du projet) contient le fichier, le plus profond ;
 * - .NET : les projets de test qui sont ou référencent le projet du fichier ; tous si le fichier
 *   n'appartient à aucun projet (Directory.Build.props, global.json…).
 */
export function watchTargets(file: string, projects: TestProject[]): string[] {
  if (IGNORED.test(file)) { return []; }
  const contains = (dir: string) => { const rel = path.relative(dir, file); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel); };
  // Faux positif : calcul de chaîne pour contains() ; aucun accès au système de fichiers.
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const jsRoot = (p: TestProject) => path.join(p.root ?? '', p.angularRoot ?? '');
  const js = projects.filter(p => isNodeRunner(p.runner) && contains(jsRoot(p)));
  if (js.length) {
    const deepest = Math.max(...js.map(p => jsRoot(p).length));
    return js.filter(p => jsRoot(p).length === deepest).map(p => p.path);
  }
  if (!DOTNET_INPUT.test(file)) { return []; }
  const dotnet = projects.filter(p => !isNodeRunner(p.runner));
  const owners = dotnet.flatMap(p => [p.path, ...(p.references ?? [])]).map(path.dirname).filter(contains);
  if (owners.length === 0) { return dotnet.map(p => p.path); }
  const owner = owners.reduce((a, b) => (b.length > a.length ? b : a));
  return dotnet.filter(p => [p.path, ...(p.references ?? [])].some(c => path.relative(path.dirname(c), owner) === '')).map(p => p.path);
}
