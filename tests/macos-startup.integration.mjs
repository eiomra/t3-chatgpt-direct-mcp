import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

// CI smoke against a disposable T3 checkout and a fresh, explicitly named data directory.
if (process.platform !== 'darwin') throw new Error('The native startup smoke requires macOS.');
const [t3Path, installRoot] = process.argv.slice(2);
if (!t3Path || !installRoot || fs.existsSync(installRoot)) throw new Error('Pass a T3 checkout and a new disposable installation directory.');
const launcher = fileURLToPath(new URL('../scripts/macos-launcher.mjs', import.meta.url));
const child = spawn(process.execPath, [launcher, '--agent-mode', '--tunnel', 'none', '--skip-dependency-install', '--startup-timeout', '600', '--t3-path', path.resolve(t3Path), '--install-root', path.resolve(installRoot)], { stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
const exit = once(child, 'exit');
try {
  await new Promise((resolve, reject) => {
    const capture = (chunk) => { output = (output + chunk).slice(-16000); if (output.includes('Services ready.')) resolve(); };
    child.stdout.on('data', capture); child.stderr.on('data', capture);
    child.once('error', reject); child.once('exit', (code) => reject(new Error(`Launcher stopped before readiness (${code}).`)));
  });
  const metadata = await fetch('http://127.0.0.1:5733/.well-known/oauth-protected-resource/mcp', { signal: AbortSignal.timeout(10000) });
  assert.equal(metadata.status, 200);
  assert.match((await metadata.json()).resource, /\/mcp$/);
  const unauthenticated = await fetch('http://127.0.0.1:5733/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'native-mac-smoke', version: '1' } } }), signal: AbortSignal.timeout(10000) });
  assert.equal(unauthenticated.status, 401);
  assert(fs.existsSync(path.join(installRoot, 't3-data/userdata/statev2.sqlite')));
  child.kill('SIGINT');
  const [code] = await exit;
  assert.equal(code, 0);
  console.log('PASS: native Mac startup, isolated data, Vite OAuth proxy, credential enforcement and shutdown.');
} catch (error) {
  console.error(output.replace(/pairingUrl:[^\r\n]*/g, 'pairingUrl: [hidden]'));
  throw error;
} finally {
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGINT'); await exit; }
}
