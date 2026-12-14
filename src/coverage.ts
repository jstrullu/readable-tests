import * as fs from 'fs';
import * as path from 'path';
import { XMLParser } from 'fast-xml-parser';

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
 */
export function parseCobertura(xml: string): FileCoverageData[] {
  const doc = parser.parse(xml)?.coverage;
  if (!doc) { return []; }
  const sources: string[] = (doc.sources?.source ?? []).map((s: unknown) => String(s).trim());
  const resolve = (name: string) => {
    if (path.isAbsolute(name)) { return path.normalize(name); }
    const candidates = sources.map(s => path.join(s, name));
    return candidates.find(c => fs.existsSync(c)) ?? candidates[0] ?? name;
  };
  const byFile = new Map<string, FileCoverageData>();
  for (const pkg of doc.packages?.package ?? []) {
    for (const cls of pkg.classes?.class ?? []) {
      const file = resolve(String(cls['@_filename'] ?? ''));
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
export function readCoverage(dir: string): FileCoverageData[] {
  const out: FileCoverageData[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); } else if (/cobertura.*\.xml$/i.test(e.name)) { out.push(...parseCobertura(fs.readFileSync(p, 'utf8'))); }
    }
  };
  try { walk(dir); } catch { /* dossier absent : pas de couverture */ }
  return mergeCoverage(out);
}
