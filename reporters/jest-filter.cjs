// Module --filter de Jest : retire les fichiers de test exclus par readableTests.js.exclude.
// S'ajoute aux exclusions du projet (testPathIgnorePatterns n'est pas remplacé).
const path = require('path');
// Les sources viennent de globToRegExpSource (src/nodeProjects.ts) : globs échappés, jamais de regex libre.
// Un motif invalide est ignoré plutôt que de faire planter Jest.
const toRegExp = s => {
  try {
    return [new RegExp(s)]; // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  } catch {
    return [];
  }
};
const patterns = JSON.parse(process.env.READABLE_TESTS_EXCLUDE || '[]').flatMap(toRegExp);
// Jest ≤ 29 attend [{ test: chemin }], Jest ≥ 30 une liste de chemins.
const legacy = Number(process.env.READABLE_TESTS_JEST_MAJOR || 30) < 30;

module.exports = async testPaths => {
  const kept = testPaths.filter(p => {
    const rel = path.relative(process.cwd(), p).split(path.sep).join('/');
    return !patterns.some(r => r.test(rel));
  });
  return { filtered: legacy ? kept.map(test => ({ test })) : kept };
};
