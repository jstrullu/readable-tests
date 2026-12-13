import * as net from 'net';
import { fullyQualifiedName, Outcome, RunTarget, TestResult } from './model';
import { t } from './i18n';

/**
 * Mode serveur de Microsoft.Testing.Platform (celui de Visual Studio / C# Dev Kit) : l'application de test,
 * lancée avec `--server --client-port N`, se connecte en TCP et échange du JSON-RPC encadré par Content-Length.
 * Découverte et état de chaque test en direct, indépendants de la langue de la console.
 */

/** Nœud de test tel qu'envoyé par `testing/testUpdates/tests` (propriétés à tirets du protocole). */
export interface MtpNode {
  uid: string;
  'display-name': string;
  'node-type'?: string;
  'execution-state'?: string;
  'location.type'?: string;
  'location.method'?: string;
  'location.file'?: string;
  'location.line-start'?: number;
  'time.duration-ms'?: number;
  'error.message'?: string;
  'error.stacktrace'?: string;
  standardOutput?: string;
}

const STATE: Record<string, Outcome> = {
  discovered: 'notRun', 'in-progress': 'running', passed: 'passed', skipped: 'skipped',
  failed: 'failed', error: 'failed', 'timed-out': 'failed', cancelled: 'failed',
};

/** Résultat équivalent à celui du TRX (mêmes classe / méthode / nom affiché, donc même clé). */
export function nodeToResult(node: MtpNode, project: string, outcome?: Outcome): TestResult | undefined {
  if (node['node-type'] !== undefined && node['node-type'] !== 'action') { return undefined; }
  const display = node['display-name'];
  return {
    project,
    className: node['location.type'] ?? t('(unknown)'),
    methodName: (node['location.method'] ?? display).split('(')[0],
    displayName: display,
    outcome: outcome ?? STATE[node['execution-state'] ?? ''] ?? 'notRun',
    durationMs: node['time.duration-ms'] ?? 0,
    message: node['error.message'],
    stackTrace: node['error.stacktrace'],
    stdout: node.standardOutput,
  };
}

/** Nœuds à exécuter pour une cible ; undefined = tous (pas de liste envoyée). */
export function selectNodes(nodes: MtpNode[], target: RunTarget, project: string): MtpNode[] | undefined {
  if (target.kind === 'all' || target.kind === 'js') { return undefined; }
  return nodes.filter(n => {
    const r = nodeToResult(n, project);
    if (!r) { return false; }
    return target.kind === 'class' ? r.className === target.className : target.fqns.includes(fullyQualifiedName(r));
  });
}

/** Connexion JSON-RPC (en-têtes Content-Length, comme LSP). */
export class RpcConnection {
  private buffer = Buffer.alloc(0);
  private nextId = 0;
  private readonly waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  onTests: (nodes: MtpNode[]) => void = () => {};

  constructor(private readonly socket: net.Socket) {
    socket.on('data', (d: Buffer) => this.receive(d));
    const fail = () => { for (const w of this.waiting.values()) { w.reject(new Error(t('Test process disconnected.'))); } this.waiting.clear(); };
    socket.on('close', fail);
    socket.on('error', fail);
  }

  request(method: string, params: unknown): Promise<any> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.send({ jsonrpc: '2.0', id, method, params }); });
  }

  notify(method: string, params: unknown): void { this.send({ jsonrpc: '2.0', method, params }); }

  private send(msg: unknown): void {
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    this.socket.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.socket.write(body);
  }

  private receive(data: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, data]);
    for (;;) {
      const end = this.buffer.indexOf('\r\n\r\n');
      if (end < 0) { return; }
      const length = Number(/Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0, end).toString())?.[1]);
      if (!Number.isFinite(length)) { this.socket.destroy(); return; }
      if (this.buffer.length < end + 4 + length) { return; }
      const msg = JSON.parse(this.buffer.subarray(end + 4, end + 4 + length).toString('utf8'));
      this.buffer = this.buffer.subarray(end + 4 + length);
      this.dispatch(msg);
    }
  }

  private dispatch(msg: any): void {
    if (msg.method === undefined) {
      const w = this.waiting.get(msg.id);
      this.waiting.delete(msg.id);
      if (msg.error) { w?.reject(new Error(msg.error.message ?? 'JSON-RPC error')); } else { w?.resolve(msg.result); }
    } else if (msg.method === 'testing/testUpdates/tests') {
      const nodes = (msg.params?.changes ?? []).map((c: { node: MtpNode }) => c.node).filter(Boolean);
      if (nodes.length) { this.onTests(nodes); }
    } else if (msg.id !== undefined) {
      // Requête du serveur que l'on ne gère pas (ex. attache de débogueur) : refus explicite plutôt qu'une attente.
      this.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
    }
  }
}
