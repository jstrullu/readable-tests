// Simule une application MTP en --server : un processus contrôleur (sans découverte) puis l'hôte de test,
// qui découvre 3 tests, exécute ceux demandés (tous si aucune liste) et écrit le TRX de test/fixtures/tunit-mtp.trx.
const fs = require('fs');
const net = require('net');
const path = require('path');
const args = process.argv.slice(2);
const arg = name => args[args.indexOf(name) + 1];
const port = Number(arg('--client-port'));
const resultsDir = args.includes('--results-directory') ? arg('--results-directory') : undefined;
if (process.env.FAKE_MTP_ARGS) { fs.writeFileSync(process.env.FAKE_MTP_ARGS, JSON.stringify(args)); }

const node = (method, display, state, extra = {}) => ({
  uid: `Shop.Tests.CartTests.${display}`, 'display-name': display, 'node-type': 'action', 'execution-state': state,
  'location.type': 'Shop.Tests.CartTests', 'location.method': method, ...extra,
});
const TESTS = [node('Total_IsComputed', 'Total_IsComputed', 'discovered'), node('Discount(System.Double)', 'Discount(0.5)', 'discovered'), node('Discount(System.Double)', 'Discount(1.5)', 'discovered')];
const FINAL = { 'Total_IsComputed': 'failed', 'Discount(0.5)': 'passed', 'Discount(1.5)': 'failed' };

function connect(handler) {
  const socket = net.connect(port, '127.0.0.1');
  let buf = Buffer.alloc(0);
  const send = msg => { const b = Buffer.from(JSON.stringify(msg)); socket.write(`Content-Length: ${b.length}\r\n\r\n`); socket.write(b); };
  socket.on('data', d => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const h = buf.indexOf('\r\n\r\n'); if (h < 0) { return; }
      const len = Number(/Content-Length: (\d+)/.exec(buf.subarray(0, h).toString())[1]);
      if (buf.length < h + 4 + len) { return; }
      const msg = JSON.parse(buf.subarray(h + 4, h + 4 + len)); buf = buf.subarray(h + 4 + len);
      handler(msg, send, socket);
    }
  });
  return socket;
}

const updates = (send, runId, nodes) => {
  // Deux messages dans le même paquet : vérifie le découpage côté client.
  send({ jsonrpc: '2.0', method: 'testing/testUpdates/tests', params: { runId, changes: nodes.map(n => ({ node: n, parent: null })) } });
};

// Contrôleur : répond à initialize sans prendre en charge la découverte, puis reste connecté.
const controller = connect((msg, send) => {
  if (msg.method === 'initialize') { send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { testing: { supportsDiscovery: false } } } }); }
});

connect((msg, send, socket) => {
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', method: 'client/log', params: { level: 'Trace', message: 'hello' } });
    send({ jsonrpc: '2.0', id: 999, method: 'client/unknownRequest', params: {} });
    send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { testing: { supportsDiscovery: true } } } });
  } else if (msg.method === 'testing/discoverTests') {
    updates(send, msg.params.runId, TESTS);
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  } else if (msg.method === 'testing/runTests') {
    const wanted = msg.params.tests ? msg.params.tests.map(t => t['display-name']) : TESTS.map(t => t['display-name']);
    fs.writeFileSync(path.join(process.env.FAKE_MTP_LOG), JSON.stringify(wanted));
    for (const t of TESTS.filter(x => wanted.includes(x['display-name']))) {
      updates(send, msg.params.runId, [{ ...t, 'execution-state': 'in-progress' }]);
      const state = FINAL[t['display-name']];
      updates(send, msg.params.runId, [{ ...t, 'execution-state': state, 'time.duration-ms': 12, ...(state === 'failed' ? { 'error.message': 'boom' } : {}) }]);
    }
    if (resultsDir) { fs.writeFileSync(path.join(resultsDir, 'results.trx'), fs.readFileSync(path.join(__dirname, 'tunit-mtp.trx'))); }
    if (resultsDir && args.includes('--coverage')) { fs.writeFileSync(path.join(resultsDir, arg('--coverage-output')), fs.readFileSync(path.join(__dirname, 'coverage', 'mscodecoverage.cobertura.xml'), 'utf8').replace('/src/lib/Calc.cs', process.env.FAKE_MTP_SRC || '/src/lib/Calc.cs')); }
    send({ jsonrpc: '2.0', id: msg.id, result: { attachments: [] } });
  } else if (msg.method === 'exit') {
    socket.end(); controller.end();
    setTimeout(() => process.exit(2), 50);
  }
});
