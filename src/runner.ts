import { spawn, ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { TestResult } from './model';
import { TestProject } from './projects';
import { convertReport, ReporterOutput } from './jsResults';
import { globToRegExpSource, majorVersion, resolveBin } from './nodeProjects';
import { Outcome, resultKey, RunTarget } from './model';
import { parseTrx } from './trxParser';
import { t } from './i18n';
import { FileCoverageData, findCoverageSettings, readCoverage } from './coverage';
import { MtpNode, nodeToResult, RpcConnection, selectNodes } from './mtpServer';

export interface Log {
  append(text: string): void;
  appendLine(text: string): void;
}

export type ProjectRunStatus =
  | { ok: true; results: TestResult[]; warning?: string; coverage?: FileCoverageData[] }
  | { ok: false; error: string };

export interface RunCommand { command: string; args: string[]; cwd: string; targetPath: string; env: Record<string, string> }

/** Codes de sortie Microsoft.Testing.Platform → message utile. */
function mtpExit(code: number): string | undefined {
  switch (code) {
    case 3: return t('Run aborted.');
    case 5: return t('Command line option rejected. If it is --report-trx: add the Microsoft.Testing.Extensions.TrxReport package (included in the TUnit meta-package, not in TUnit.Engine alone).');
    case 6: return t('The test process exited unexpectedly (crash).');
    case 7: return t('Minimum expected test count not reached (--minimum-expected-tests).');
    case 9: return t('The test process was stopped (session timeout?).');
    case 10: return t('The test process crashed during cleanup.');
    default: return undefined;
  }
}

/** Codes de sortie de la ligne de commande native xUnit v3 (1 = tests en échec : normal). */
function xunitExit(code: number): string | undefined {
  switch (code) {
    case 3: return t('Command line option rejected by the xUnit runner: see the output.');
    case 4: return t('The xUnit runner failed: see the output.');
    default: return undefined;
  }
}

/** Délai max entre 'exit' et 'close' (sortie gardée ouverte par un petit-enfant). */
const EXIT_DRAIN_MS = 2000;
/** Délai max après une annulation avant de considérer les processus comme terminés. */
const CANCEL_GRACE_MS = 1500;

// Sortie dotnet en anglais (sauf choix explicite) : les erreurs de build et le compteur en direct sont lus dans la console.
const ENV = { DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', TESTINGPLATFORM_TELEMETRY_OPTOUT: '1', DOTNET_CLI_UI_LANGUAGE: process.env.DOTNET_CLI_UI_LANGUAGE ?? 'en' };

export class TestRunner {
  private readonly procs = new Set<ChildProcess>();
  /** Fin forcée des exec() en cours : l'annulation ne dépend pas de la fermeture effective des processus. */
  private readonly pending = new Set<() => void>();
  private cancelled = false;
  private readonly runCommands = new Map<string, RunCommand>();
  /** Défini pendant une exécution en mode debug : lance (ou attache) le débogueur de VS Code. */
  debug?: (req: DebugRequest) => Promise<void>;
  /** Défini pendant une exécution avec couverture : rapport Cobertura lu avec les résultats. */
  coverage = false;

  constructor(private readonly log: Log, private readonly resultsRoot: string) {}

  get isRunning(): boolean { return this.procs.size > 0; }
  resetCancel(): void { this.cancelled = false; }
  get wasCancelled(): boolean { return this.cancelled; }

  cancel(): void {
    this.cancelled = true;
    for (const p of this.procs) {
      if (p.pid === undefined) { continue; }
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(p.pid), '/T', '/F']);
      } else {
        try { process.kill(-p.pid, 'SIGTERM'); } catch { p.kill('SIGTERM'); }
      }
    }
    // Un processus tué peut tarder à « fermer » (taskkill lent, petit-enfant qui garde la sortie
    // ouverte) : on n'attend pas plus de CANCEL_GRACE_MS pour rendre la main. Seuls les exec en cours
    // au moment de l'annulation sont concernés, pas ceux d'une exécution relancée entre-temps.
    const stale = [...this.pending];
    setTimeout(() => stale.forEach(finish => finish()), CANCEL_GRACE_MS);
  }

  /** À appeler quand un .csproj / .props change : chemins de sortie potentiellement différents. */
  invalidateRunCommands(): void { this.runCommands.clear(); }

  private exec(cmd: string, args: string[], cwd: string, opts: { quiet?: boolean; env?: Record<string, string>; capture?: boolean; onLine?: (line: string) => void; debugType?: 'node' | 'coreclr' } = {}): Promise<{ code: number | null; stdout: string }> {
    if (!opts.quiet) { this.log.appendLine(`\n▶ ${cmd} ${args.map(quoteForLog).join(' ')}`); }
    if (opts.debugType && this.debug) {
      // Lancé par le débogueur : pas de code de sortie, les résultats sont lus dans le fichier produit.
      return this.debug({ kind: 'launch', type: opts.debugType, command: cmd, args, cwd, env: { ...ENV, ...opts.env } })
        .then(() => ({ code: this.cancelled ? null : 0, stdout: '' }), err => { this.log.appendLine(t('Error: {0}', (err as Error).message)); return { code: null, stdout: '' }; });
    }
    return new Promise(resolve => {
      let stdout = '';
      let partial = '';
      let done = false;
      let drain: NodeJS.Timeout | undefined;
      // Faux positif : cmd = réglage dotnetPath/nodePath de l'utilisateur ou exécutable de test du projet de confiance ; shell:false, args en tableau.
      // nosemgrep: javascript.lang.security.detect-child-process.detect-child-process
      const child = spawn(cmd, args, {
        cwd,
        env: { ...process.env, ...ENV, ...opts.env },
        shell: false,
        detached: process.platform !== 'win32', // groupe de processus pour pouvoir tout arrêter
      });
      const finish = (code: number | null) => {
        if (done) { return; }
        done = true;
        clearTimeout(drain);
        this.procs.delete(child);
        this.pending.delete(abort);
        resolve({ code, stdout });
      };
      const abort = () => finish(null);
      this.procs.add(child);
      this.pending.add(abort);
      child.stdout.on('data', d => {
        const s = d.toString();
        if (opts.capture) { stdout += s; }
        if (!opts.quiet) { this.log.append(s); }
        if (opts.onLine) {
          const lines = (partial + s).split(/\r?\n/);
          partial = lines.pop()!;
          lines.forEach(opts.onLine);
        }
      });
      child.stderr.on('data', d => { if (!opts.quiet) { this.log.append(d.toString()); } });
      child.on('error', err => { this.log.appendLine(t('Error: {0}', err.message)); finish(null); });
      // 'close' attend la fermeture de stdout/stderr : un processus lancé par le test (serveur, conteneur…)
      // qui hérite de la sortie la garde ouverte indéfiniment. Passé un délai après 'exit', on n'attend plus.
      child.on('exit', code => { drain = setTimeout(() => finish(code), EXIT_DRAIN_MS); });
      child.on('close', code => finish(code));
    });
  }

  /** Un seul `dotnet build` (projet ou solution). */
  async build(target: string, o: { dotnetPath: string; configuration: string; framework?: string; restore: boolean; extraArgs: string[] }): Promise<{ ok: boolean; errors: string[] }> {
    const args = ['build', target, '-nologo', '-v:q', '-clp:NoSummary', '-c', o.configuration,
      ...(o.framework ? ['-f', o.framework] : []), ...(o.restore ? [] : ['--no-restore']), ...o.extraArgs];
    const res = await this.exec(o.dotnetPath, args, path.dirname(target), { capture: true });
    if (res.code === 0) { return { ok: true, errors: [] }; }
    if (res.code === null) { return { ok: false, errors: [t('Cannot start "{0}".', o.dotnetPath)] }; }
    const errors = [...new Set(res.stdout.split(/\r?\n/).filter(l => /:\s*error\s+[A-Z]+\d+/.test(l)).map(l => l.trim().replace(/\s*\[[^\]]+\]$/, '')))];
    return { ok: false, errors: errors.length ? errors.slice(0, 5) : [t('Build failed (code {0}).', res.code)] };
  }

  /**
   * Commande exacte qu'utiliserait `dotnet run` (RunCommand/RunArguments), obtenue une fois par
   * évaluation MSBuild puis mise en cache : les exécutions suivantes lancent directement le binaire.
   */
  async resolveRunCommand(project: TestProject, o: { dotnetPath: string; configuration: string; framework?: string }): Promise<RunCommand> {
    const key = `${project.path}|${o.configuration}|${o.framework ?? ''}`;
    const cached = this.runCommands.get(key);
    if (cached) { return cached; }

    const args = ['msbuild', project.path, '-nologo',
      '-getProperty:RunCommand', '-getProperty:RunArguments', '-getProperty:RunWorkingDirectory', '-getProperty:TargetPath',
      `-p:Configuration=${o.configuration}`, ...(o.framework ? [`-p:TargetFramework=${o.framework}`] : [])];
    const res = await this.exec(o.dotnetPath, args, path.dirname(project.path), { quiet: true, capture: true });
    let props: Record<string, string>;
    try {
      props = JSON.parse(res.stdout.substring(res.stdout.indexOf('{'))).Properties;
    } catch {
      throw new Error(t('MSBuild evaluation failed for {0} (code {1}).', path.basename(project.path), String(res.code)));
    }
    if (!props.RunCommand) { throw new Error(t('Empty RunCommand for {0}: multi-targeted project? Set readableTests.targetFramework.', path.basename(project.path))); }

    const cmd: RunCommand = {
      command: props.RunCommand,
      args: splitArgs(props.RunArguments ?? ''),
      cwd: props.RunWorkingDirectory || path.dirname(props.TargetPath),
      targetPath: props.TargetPath,
      env: readLaunchSettingsEnv(project.path, this.log),
    };
    this.runCommands.set(key, cmd);
    return cmd;
  }

  /** MTP : lancement direct du binaire de test (pas de MSBuild). */
  async runMtp(project: TestProject, cmd: RunCommand, filterArgs: string[], extraArgs: string[], onOutcome?: (o: LiveOutcome) => void): Promise<ProjectRunStatus> {
    if (!fs.existsSync(cmd.targetPath)) {
      return { ok: false, error: t('Test binary not found ({0}). Build first or set readableTests.build to "auto".', cmd.targetPath) };
    }
    const dir = this.newResultsDir(project);
    const run = (output: string[]) => this.exec(cmd.command, [...cmd.args, '--results-directory', dir, '--report-trx', '--report-trx-filename', 'results.trx',
      '--no-progress', '--no-ansi', ...output, ...this.mtpCoverageArgs(project), ...filterArgs, ...extraArgs], cmd.cwd, { env: cmd.env, onLine: liveLine(onOutcome), debugType: 'coreclr' });
    // --output detailed : une ligne par test (compteur en direct). Option rejetée (code 5, ancienne plateforme) : sans.
    let res = await run(['--output', 'detailed']);
    if (res.code === 5 && !this.cancelled) { res = await run([]); }
    return this.collect(project, dir, res.code, mtpExit, 8);
  }

  /**
   * MTP en mode serveur (comme Visual Studio) : découverte, puis exécution avec l'état de chaque test en direct.
   * Le TRX reste la source des résultats finaux. undefined : l'application ne s'est pas connectée (repli sur runMtp).
   */
  async runMtpServer(project: TestProject, cmd: RunCommand, target: RunTarget, extraArgs: string[], onResults: (results: TestResult[]) => void): Promise<ProjectRunStatus | undefined> {
    if (!fs.existsSync(cmd.targetPath)) {
      return { ok: false, error: t('Test binary not found ({0}). Build first or set readableTests.build to "auto".', cmd.targetPath) };
    }
    const dir = this.newResultsDir(project);
    const toResults = (nodes: MtpNode[], outcome?: Outcome) => nodes.flatMap(n => nodeToResult(n, project.path, outcome) ?? []);
    let noMatch = false;
    // Debug : pas de TRX. Son extension hors processus lance les tests dans un processus enfant, que le débogueur
    // (attaché au processus lancé) ne suit pas. Les résultats finaux sont alors ceux reçus par le protocole.
    const debugging = !!this.debug;
    const final = new Map<string, TestResult>();
    const report = debugging ? [] : ['--results-directory', dir, '--report-trx', '--report-trx-filename', 'results.trx', ...this.mtpCoverageArgs(project)];
    const session = await this.mtpSession(cmd, [...report, ...extraArgs], async conn => {
      const discovered: MtpNode[] = [];
      conn.onTests = nodes => discovered.push(...nodes);
      await conn.request('testing/discoverTests', { runId: randomUUID() });
      const selected = selectNodes(discovered, target, project.path);
      if (selected?.length === 0) { noMatch = true; return; }
      // Tests à exécuter affichés « en cours » dès la découverte, y compris ceux jamais lancés.
      onResults(toResults(selected ?? discovered, 'running'));
      conn.onTests = nodes => { const rs = toResults(nodes); rs.forEach(r => final.set(resultKey(r), r)); onResults(rs); };
      await conn.request('testing/runTests', { runId: randomUUID(), ...(selected ? { tests: selected } : {}) });
    });
    if (!session.connected && !this.cancelled) { fs.rmSync(dir, { recursive: true, force: true }); return undefined; }
    if (noMatch) { fs.rmSync(dir, { recursive: true, force: true }); return { ok: true, results: [], warning: t('No test matches the filter.') }; }
    if (debugging) {
      fs.rmSync(dir, { recursive: true, force: true });
      if (this.cancelled) { return { ok: false, error: t('Run cancelled.') }; }
      return { ok: true, results: [...final.values()].filter(r => r.outcome !== 'running') };
    }
    return this.collect(project, dir, session.code, mtpExit, 8);
  }

  /** MTP : liste des tests sans les exécuter (affichés avant la première exécution). */
  async discoverMtp(project: TestProject, cmd: RunCommand): Promise<TestResult[]> {
    if (!fs.existsSync(cmd.targetPath)) { return []; }
    const nodes: MtpNode[] = [];
    await this.mtpSession(cmd, [], async conn => {
      conn.onTests = n => nodes.push(...n);
      await conn.request('testing/discoverTests', { runId: randomUUID() });
    }, true, false);
    return nodes.flatMap(n => nodeToResult(n, project.path, 'notRun') ?? []);
  }

  /**
   * Lance l'application en `--server` et dialogue avec l'hôte de test. Une extension « hors processus » (TRX…)
   * ajoute un processus contrôleur qui se connecte aussi : il ne gère pas la découverte et on le laisse faire.
   */
  private async mtpSession(cmd: RunCommand, args: string[], work: (conn: RpcConnection) => Promise<void>, quiet = false, debug = !!this.debug): Promise<{ code: number | null; connected: boolean }> {
    const server = net.createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    let connected = false;
    server.on('connection', socket => {
      const conn = new RpcConnection(socket);
      void (async () => {
        const init = await conn.request('initialize', { processId: process.pid, clientInfo: { name: 'readable-tests', version: '1' }, capabilities: { testing: { debuggerProvider: false } } });
        if (!init?.capabilities?.testing?.supportsDiscovery) { return; }
        connected = true;
        try { await work(conn); } finally { conn.notify('exit', {}); }
      })().catch(e => this.log.appendLine(t('Error: {0}', (e as Error).message)));
    });
    try {
      return { ...(await this.exec(cmd.command, [...cmd.args, '--server', '--client-host', '127.0.0.1', '--client-port', String(port), ...args], cmd.cwd, { env: cmd.env, quiet, debugType: debug ? 'coreclr' : undefined })), connected };
    } finally { server.close(); }
  }

  /**
   * Couverture MTP (Microsoft.Testing.Extensions.CodeCoverage, inclus dans TUnit) au format Cobertura,
   * avec les réglages du projet s'il en a (--coverage-settings accepte aussi le format .runsettings).
   */
  private mtpCoverageArgs(project: TestProject): string[] {
    if (!this.coverage) { return []; }
    const settings = findCoverageSettings(project.path);
    return ['--coverage', '--coverage-output-format', 'cobertura', '--coverage-output', 'coverage.cobertura.xml',
      ...(settings ? ['--coverage-settings', settings] : [])];
  }

  /** VSTest : collecteur Microsoft Code Coverage, avec le .runsettings du projet s'il en a un. */
  private vstestCoverageArgs(project: TestProject): string[] {
    if (!this.coverage) { return []; }
    const settings = findCoverageSettings(project.path);
    return ['--collect', 'Code Coverage;Format=cobertura', ...(settings && /\.runsettings$/i.test(settings) ? ['--settings', settings] : [])];
  }

  /**
   * xUnit v3 sans MTP : ligne de commande native du binaire. `-result-trx` (3.x+) remplace `-trx`,
   * déprécié puis retiré : on retente avec l'ancien nom si le binaire ne connaît pas le nouveau.
   */
  async runXunit(project: TestProject, cmd: RunCommand, filterArgs: string[], extraArgs: string[]): Promise<ProjectRunStatus> {
    if (!fs.existsSync(cmd.targetPath)) {
      return { ok: false, error: t('Test binary not found ({0}). Build first or set readableTests.build to "auto".', cmd.targetPath) };
    }
    const dir = this.newResultsDir(project);
    const run = (trxSwitch: string) => this.exec(cmd.command,
      // Faux positif : dir = newResultsDir ; nom littéral.
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      [...cmd.args, '-noLogo', '-noColor', trxSwitch, path.join(dir, 'results.trx'), ...filterArgs, ...extraArgs],
      cmd.cwd, { env: cmd.env, capture: true, debugType: 'coreclr' });
    let res = await run('-result-trx');
    if (res.code === 3 && /unknown option: -result-trx/i.test(res.stdout)) { res = await run('-trx'); }
    return this.collect(project, dir, res.code, xunitExit);
  }

  /** VSTest : `dotnet test --no-build` (le build a été fait en amont). */
  async runVstest(project: TestProject, o: { dotnetPath: string; configuration: string; framework?: string; filterArgs: string[]; extraArgs: string[] }, onOutcome?: (o: LiveOutcome) => void): Promise<ProjectRunStatus> {
    const dir = this.newResultsDir(project);
    // Logger console "normal" : une ligne par test (compteur en direct), sauf si l'utilisateur configure déjà le sien.
    const consoleLogger = o.extraArgs.some(a => /^console\b/i.test(a)) ? [] : ['--logger', 'console;verbosity=normal'];
    const args = ['test', project.path, '--no-build', '--nologo', '-c', o.configuration, ...(o.framework ? ['-f', o.framework] : []),
      '--logger', 'trx', ...consoleLogger, ...this.vstestCoverageArgs(project), '--results-directory', dir, ...o.filterArgs, ...o.extraArgs];
    // Debug : testhost attend un débogueur et affiche « Process Id: 1234, Name: dotnet » ; on s'y attache.
    const live = liveLine(onOutcome);
    const debug = this.debug;
    const onLine = !debug ? live : (line: string) => {
      live?.(line);
      const pid = /^Process Id: (\d+)/.exec(line)?.[1];
      if (pid) { debug({ kind: 'attach', processId: Number(pid) }).catch(err => { this.log.appendLine(t('Error: {0}', (err as Error).message)); this.cancel(); }); }
    };
    const res = await this.exec(o.dotnetPath, args, path.dirname(project.path), { onLine, env: debug ? { VSTEST_HOST_DEBUG: '1' } : undefined });
    return this.collect(project, dir, res.code);
  }

  /**
   * JavaScript : Vitest, Jest ou `ng test` lancés avec node (binaire local, pas de shell) et le reporter
   * embarqué de l'extension, qui écrit un JSON normalisé dans READABLE_TESTS_OUTPUT.
   */
  /**
   * @param o.exclude globs de fichiers de test à ne jamais lancer (relatifs à la racine du projet),
   *   ajoutés aux exclusions propres au projet
   */
  async runNode(project: TestProject, target: RunTarget, o: { nodePath: string; reportersDir: string; extraArgs: string[]; exclude: string[] }, onResults?: (results: TestResult[]) => void): Promise<ProjectRunStatus> {
    const root = project.root!;
    const dir = this.newResultsDir(project);
    // Faux positif : dir = newResultsDir ; nom littéral.
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    const output = path.join(dir, 'results.json');
    // Faux positif : dir = newResultsDir ; nom littéral.
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    const progress = path.join(dir, 'progress.ndjson');
    const sel = jsSelection(target, root, project);

    let script: { script: string; version: string } | undefined;
    let args: string[];
    const env: Record<string, string> = { READABLE_TESTS_OUTPUT: output, READABLE_TESTS_PROGRESS: progress, NO_COLOR: '1', FORCE_COLOR: '0', NG_CLI_ANALYTICS: 'false' };
    if (project.runner === 'jest') {
      script = resolveBin(root, 'jest', 'jest');
      // --filter (module) plutôt que --testPathIgnorePatterns, qui remplacerait celui de la configuration.
      // Faux positif : reportersDir = dossier de l'extension ; nom littéral.
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      const filter = o.exclude.length ? [`--filter=${path.join(o.reportersDir, 'jest-filter.cjs')}`] : [];
      env.READABLE_TESTS_EXCLUDE = JSON.stringify(o.exclude.map(globToRegExpSource));
      env.READABLE_TESTS_JEST_MAJOR = String(script ? majorVersion(script.version) : 30);
      args = ['--ci', '--testLocationInResults', ...(this.debug ? ['--runInBand'] : []),
        // Faux positif : reportersDir = dossier de l'extension ; nom littéral.
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        ...(this.coverage ? ['--coverage', '--coverageReporters=cobertura', `--coverageDirectory=${dir}`] : []), '--passWithNoTests', '--reporters=default', `--reporters=${path.join(o.reportersDir, 'jest.cjs')}`, ...filter,
        ...(sel.pattern ? ['-t', sel.pattern] : []), ...o.extraArgs, ...(sel.files.length ? ['--runTestsByPath', ...sel.files] : [])];
    } else if (project.runner === 'angular') {
      script = resolveBin(root, '@angular/cli', 'ng');
      // --exclude remplace l'option d'angular.json : on la reprend.
      const exclude = o.exclude.length ? [...new Set([...(project.angularExclude ?? []), ...o.exclude])] : [];
      // Faux positif : reportersDir = dossier de l'extension ; nom littéral.
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      args = ['test', project.angularProject!, '--no-watch', '--no-progress', '--reporters=default', `--reporters=${path.join(o.reportersDir, 'vitest.mjs')}`,
        ...sel.files.map(f => `--include=${f}`), ...exclude.map(g => `--exclude=${g}`), ...(sel.pattern ? [`--filter=${sel.pattern}`] : []), ...o.extraArgs];
    } else {
      script = resolveBin(root, 'vitest', 'vitest');
      const withLocation = script && majorVersion(script.version) >= 4 ? ['--includeTaskLocation'] : [];
      // --exclude de Vitest s'ajoute aux exclusions de la configuration.
      // reportOnFailure : sans lui, Vitest n'écrit pas la couverture si un test échoue.
      const coverage = this.coverage ? ['--coverage.enabled', '--coverage.reporter=cobertura', `--coverage.reportsDirectory=${dir}`, '--coverage.reportOnFailure'] : [];
      // Faux positif : reportersDir = context.asAbsolutePath('reporters') ; nom de fichier littéral.
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      args = ['run', '--reporter=default', `--reporter=${path.join(o.reportersDir, 'vitest.mjs')}`, '--passWithNoTests', ...withLocation, ...coverage,
        ...o.exclude.map(g => `--exclude=${g}`), ...(sel.pattern ? ['-t', sel.pattern] : []), ...o.extraArgs, ...sel.files];
    }
    if (!script) {
      fs.rmSync(dir, { recursive: true, force: true });
      const pkg = project.runner === 'angular' ? '@angular/cli' : project.runner;
      return { ok: false, error: t('{0} is not installed in {1}: run npm install.', pkg, root) };
    }

    // Le reporter ajoute une ligne JSON par fichier terminé : lue pendant l'exécution.
    let read = 0;
    const poll = () => {
      if (!onResults) { return; }
      const lines = readNewLines(progress, read);
      read += lines.length;
      const results = lines.flatMap(l => { try { return convertReport({ runner: '', unhandledErrors: [], ...JSON.parse(l) }, project.path, root); } catch { return []; } });
      if (results.length) { onResults(results); }
    };
    const timer = setInterval(poll, 500);
    const res = await this.exec(o.nodePath, [script.script, ...args], root, { env, debugType: 'node' });
    clearInterval(timer);
    try {
      if (this.cancelled) { return { ok: false, error: t('Run cancelled.') }; }
      if (res.code === null) { return { ok: false, error: t('Cannot start "{0}".', o.nodePath) }; }
      if (!fs.existsSync(output)) { return { ok: false, error: t('No results produced (code {0}): see the output.', res.code) }; }
      const report = JSON.parse(fs.readFileSync(output, 'utf8')) as ReporterOutput;
      return { ok: true, results: convertReport(report, project.path, root), coverage: this.coverage ? readCoverage(dir, [root]) : undefined };
    } catch (e) {
      return { ok: false, error: t('Cannot read results: {0}', (e as Error).message) };
    } finally {
      // Après annulation, un processus encore en train de mourir peut verrouiller le dossier (Windows).
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* nettoyé au prochain démarrage */ }
    }
  }

  private newResultsDir(project: TestProject): string {
    // Faux positif : resultsRoot = stockage VS Code ; le segment ajouté est Date.now + aléa + basename (un seul segment).
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    const dir = path.join(this.resultsRoot, `${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${path.basename(project.path, path.extname(project.path))}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * @param exitMessage message associé à un code de sortie anormal (MTP, xUnit natif)
   * @param noMatchCode code de sortie « aucun test ne correspond au filtre »
   */
  private collect(project: TestProject, dir: string, exitCode: number | null,
    exitMessage: (code: number) => string | undefined = () => undefined, noMatchCode?: number): ProjectRunStatus {
    try {
      if (this.cancelled) { return { ok: false, error: t('Run cancelled.') }; }
      if (exitCode === null) { return { ok: false, error: t('Cannot start the test process.') }; }
      const trxFiles = findTrx(dir);
      if (trxFiles.length === 0) {
        if (exitMessage(exitCode)) { return { ok: false, error: `${exitMessage(exitCode)} (code ${exitCode})` }; }
        return { ok: false, error: t('No results produced (code {0}): see the output.', exitCode) };
      }
      const results: TestResult[] = [];
      for (const f of trxFiles) { results.push(...parseTrx(fs.readFileSync(f, 'utf8'), project.path)); }
      let warning: string | undefined;
      if (noMatchCode !== undefined && exitCode === noMatchCode) { warning = t('No test matches the filter.'); }
      else if (exitMessage(exitCode)) { warning = `${exitMessage(exitCode)} ${t('Partial results.')}`; }
      return { ok: true, results, warning, coverage: this.coverage ? readCoverage(dir, [path.dirname(project.path), ...(project.references ?? []).map(path.dirname)]) : undefined };
    } catch (e) {
      return { ok: false, error: t('Cannot read results: {0}', (e as Error).message) };
    } finally {
      // Après annulation, un processus encore en train de mourir peut verrouiller le dossier (Windows).
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* nettoyé au prochain démarrage */ }
    }
  }
}

/** Variables d'environnement du premier profil "Project" de launchSettings.json (comme `dotnet run`). */
export function readLaunchSettingsEnv(csproj: string, log?: Log): Record<string, string> {
  // Faux positif : csproj trouvé par findFiles ; segments littéraux.
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const file = path.join(path.dirname(csproj), 'Properties', 'launchSettings.json');
  if (!fs.existsSync(file)) { return {}; }
  try {
    const json = JSON.parse(stripJsonComments(fs.readFileSync(file, 'utf8')));
    const entry = Object.entries<any>(json.profiles ?? {}).find(([, p]) => p?.commandName === 'Project');
    if (!entry) { return {}; }
    const env = Object.fromEntries(Object.entries<any>(entry[1].environmentVariables ?? {}).map(([k, v]) => [k, String(v)]));
    if (Object.keys(env).length) { log?.appendLine(t('launchSettings.json: profile "{0}" ({1})', entry[0], Object.keys(env).join(', '))); }
    return env;
  } catch (e) {
    log?.appendLine(t('launchSettings.json ignored: {0}', (e as Error).message));
    return {};
  }
}

/** Retire les commentaires // et /* *\/ hors chaînes (launchSettings.json les tolère). */
export function stripJsonComments(s: string): string {
  let out = '', inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { out += c; if (c === '\\') { out += s[++i] ?? ''; } else if (c === '"') { inStr = false; } continue; }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') { i++; } out += '\n'; continue; }
    if (c === '/' && s[i + 1] === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) { i++; } i++; continue; }
    out += c;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

/** Découpe RunArguments ("exec \"C:\\x y\\a.dll\"") en respectant les guillemets. */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = '', inQ = false, has = false;
  for (const c of s) {
    if (c === '"') { inQ = !inQ; has = true; continue; }
    if (/\s/.test(c) && !inQ) { if (has || cur) { out.push(cur); } cur = ''; has = false; continue; }
    cur += c;
  }
  if (has || cur) { out.push(cur); }
  return out;
}

export type DebugRequest =
  | { kind: 'launch'; type: 'node' | 'coreclr'; command: string; args: string[]; cwd: string; env: Record<string, string> }
  | { kind: 'attach'; processId: number };

export type LiveOutcome = 'passed' | 'failed' | 'skipped';

/**
 * Résultat d'un test dans la sortie console, pour le compteur en direct :
 * VSTest (logger console "normal") `  Passed Ns.Class.Method [5 ms]`, MTP (--output detailed) `passed Method (5ms)`.
 */
export function liveOutcome(line: string): LiveOutcome | undefined {
  const m = /^(?: {2}(Passed|Failed|Skipped)|(passed|failed|skipped)) \S/.exec(line);
  return m ? (m[1] ?? m[2]).toLowerCase() as LiveOutcome : undefined;
}

function liveLine(onOutcome?: (o: LiveOutcome) => void): ((line: string) => void) | undefined {
  return onOutcome && (line => { const o = liveOutcome(line); if (o) { onOutcome(o); } });
}

/** Lignes complètes (terminées par \n) d'un fichier, à partir de la n-ième. */
export function readNewLines(file: string, from: number): string[] {
  let text: string;
  // shortcut: relit tout le fichier à chaque passage ; lire depuis un offset si de très gros projets JS le rendent lent.
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').slice(0, -1).slice(from);
}

function findTrx(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      // Faux positif : e.name est une entrée de readdirSync (un seul segment, jamais '..' ni séparateur).
      // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); } else if (e.name.toLowerCase().endsWith('.trx')) { out.push(p); }
    }
  };
  walk(dir);
  return out;
}

/**
 * Argument cité pour la ligne « ▶ commande » du journal, copiable dans un terminal.
 * Règles de CommandLineToArgvW : les \ ne sont doublés que devant un " (échappé) ou en fin
 * d'argument (devant le " fermant) ; ailleurs, un chemin Windows reste lisible.
 */
export function quoteForLog(a: string): string {
  if (a !== '' && !/[\s|;"'*()&<>^]/.test(a)) { return a; }
  let out = '';
  let slashes = 0;
  for (const c of a) {
    if (c === '\\') { slashes++; continue; }
    if (c === '"') { out += '\\'.repeat(slashes * 2 + 1) + '"'; }
    else { out += '\\'.repeat(slashes) + c; }
    slashes = 0;
  }
  return `"${out}${'\\'.repeat(slashes * 2)}"`;
}

function escapeRegex(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/**
 * Fichiers et motif de nom pour une cible JS. Le motif est ancré en fin seulement :
 * selon les versions, Vitest préfixe le nom complet (espace, nom de fichier…).
 */
export function jsSelection(target: RunTarget, root: string, project: Pick<TestProject, 'runner' | 'angularRoot'>): { files: string[]; pattern?: string } {
  if (target.kind !== 'js') { return { files: [] }; }
  // Faux positif : base ne sert qu'à path.relative (calcul de chaîne), aucun accès fichier.
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const base = project.runner === 'angular' ? path.join(root, project.angularRoot ?? '') : root;
  const files = [...new Set(target.tests.map(x => path.relative(base, x.file).split(path.sep).join('/')))];
  // Un fichier entier demandé (erreur de chargement) : pas de filtre de nom.
  if (target.tests.some(x => x.path.length === 0)) { return { files }; }
  // Séparateur du nom complet : " > " (Vitest ≥ 3/4, Angular) ou espace (Vitest ≤ 2, Jest) → on accepte les deux.
  const names = [...new Set(target.tests.map(x => x.path.map(escapeRegex).join('(?: > | )')))];
  return { files, pattern: names.length ? `(?:${names.join('|')})$` : undefined };
}
