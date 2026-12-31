import * as fs from 'fs';
import * as path from 'path';
import { XMLParser } from 'fast-xml-parser';
import { isInside } from './projects';

/** Couverture d'un fichier source : exécutions par ligne, branches (couvertes, total) par ligne. */
export interface FileCoverageData {
  file: string;
  lines: Record<number, number>;
  branches: Record<number, [number, number]>;
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', isArray: name => ['package', 'class', 'line', 'source'].includes(name) });

/**
 * Rapport Cobertura (Microsoft Code Coverage, Vitest, Jest) → couverture par fichier.
 * Chemins absolus (.NET) ou relatifs à un élément <source> (Vitest / Jest).
 * Le rapport est une donnée : un chemin absolu n'est retenu que sous une <source> ou sous `roots` (sinon la classe est écartée).
 */
export function parseCobertura(xml: string, roots: string[] = []): FileCoverageData[] {
  const doc = parser.parse(xml)?.coverage;
  if (!doc) { return []; }
  const sources: string[] = (doc.sources?.source ?? []).map((s: unknown) => String(s).trim());
  const allowed = [...sources, ...roots];
  const resolve = (name: string): string | undefined => {
    if (path.isAbsolute(name)) { const abs = path.normalize(name); return allowed.some(r => isInside(r, abs)) ? abs : undefined; }
    // Le rapport est une donnée : un nom de fichier qui sort de sa <source> (`..`) est écarté.
    // Validé : les candidats qui sortent de leur <source> sont filtrés (isInside).
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    const candidates = sources.map(s => path.join(s, name)).filter((c, i) => isInside(sources[i], c));
    return candidates.find(c => fs.existsSync(c)) ?? candidates[0] ?? name;
  };
  const byFile = new Map<string, FileCoverageData>();
  for (const pkg of doc.packages?.package ?? []) {
    for (const cls of pkg.classes?.class ?? []) {
      const file = resolve(String(cls['@_filename'] ?? ''));
      if (file === undefined) { continue; }
      const cov = byFile.get(file) ?? { file, lines: {}, branches: {} };
      byFile.set(file, cov);
      // Lignes de la classe (celles des méthodes les répètent).
      for (const line of cls.lines?.line ?? []) {
        const n = Number(line['@_number']);
        cov.lines[n] = Math.max(cov.lines[n] ?? 0, Number(line['@_hits']) || 0);
        const m = /\((\d+)\/(\d+)\)/.exec(String(line['@_condition-coverage'] ?? ''));
        if (m) { cov.branches[n] = [Number(m[1]), Number(m[2])]; }
      }
    }
  }
  return [...byFile.values()];
}

/** Fusionne la couverture de plusieurs projets : un fichier testé par deux projets cumule ses exécutions. */
export function mergeCoverage(all: FileCoverageData[]): FileCoverageData[] {
  const byFile = new Map<string, FileCoverageData>();
  for (const c of all) {
    const prev = byFile.get(c.file);
    if (!prev) { byFile.set(c.file, { file: c.file, lines: { ...c.lines }, branches: { ...c.branches } }); continue; }
    for (const [n, hits] of Object.entries(c.lines)) { prev.lines[+n] = (prev.lines[+n] ?? 0) + hits; }
    for (const [n, [cov, tot]] of Object.entries(c.branches)) {
      const p = prev.branches[+n];
      prev.branches[+n] = p ? [Math.max(p[0], cov), Math.max(p[1], tot)] : [cov, tot];
    }
  }
  return [...byFile.values()];
}

/** Rapports Cobertura d'un dossier de résultats (VSTest les range dans un sous-dossier par exécution). */
export function readCoverage(dir: string, roots: string[] = []): FileCoverageData[] {
  const out: FileCoverageData[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      // Faux positif : e.name est une entrée de readdirSync (un seul segment).
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); } else if (/cobertura.*\.xml$/i.test(e.name)) { out.push(...parseCobertura(fs.readFileSync(p, 'utf8'), roots)); }
    }
  };
  try { walk(dir); } catch { /* dossier absent : pas de couverture */ }
  return mergeCoverage(out);
}

/**
 * Réglages de couverture d'un projet : coverage.settings.xml, coverage.runsettings ou un unique *.runsettings,
 * à côté du projet puis dans les dossiers parents, jusqu'à la racine du dépôt (.git) ou de la solution (.sln).
 */
export function findCoverageSettings(projectFile: string): string | undefined {
  for (let dir = path.dirname(projectFile); ; dir = path.dirname(dir)) {
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { return undefined; }
    const runsettings = names.filter(n => /\.runsettings$/i.test(n));
    const found = names.find(n => n.toLowerCase() === 'coverage.settings.xml') ?? names.find(n => n.toLowerCase() === 'coverage.runsettings')
      ?? (runsettings.length === 1 ? runsettings[0] : undefined);
    // Faux positif : found est un nom d'entrée de readdirSync (un seul segment).
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    if (found) { return path.join(dir, found); }
    if (names.some(n => n === '.git' || /\.slnx?$/i.test(n)) || path.dirname(dir) === dir) { return undefined; }
  }
}
