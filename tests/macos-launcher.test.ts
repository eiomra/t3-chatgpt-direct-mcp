import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { overlayPlan, stableServerPlan, environmentPlan, applyPlan } from '../scripts/compatibility.mjs';
import { parseOptions, dependencySignature, componentEnvironment, waitUntil, tunnelFrom } from '../scripts/macos-launcher.mjs';

const overlay = fileURLToPath(new URL('..', import.meta.url));
function fixture(modern = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't3-mac-test-'));
  const put = (relative, content) => { const file = path.join(root, relative); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); return file; };
  const mcp = put('apps/server/src/mcp/McpHttpServer.ts', `
import * as McpToolAccess from "./McpToolAccess.ts";
// Preserve custom registration behavior.
const withToolAnalytics = function* (registration) {
  if (Option.isNone(analytics)) return yield* registration;
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, recordingServer));
};
export const layerProjectRegistration = toolkitRegistration(ProjectToolkit, ProjectHandlers.layer);
${modern ? 'export const layerMcpTransport = <RA, RE, RR>(registrations: Layer.Layer<RA, RE, RR>) => McpServer.layerHttp({ name: "T3 Code", registrations });' : 'export const layerMcpTransport = McpServer.layerHttp({ name: "T3 Code" });'}
export const layerTools = Layer.mergeAll(layerProjectRegistration);
${modern ? 'export const layer = layerMcpTransport(\n  Layer.mergeAll(layerTools, layerToolSearch, layerMilestoneEvents),\n);' : 'export const layer = layerTools.pipe(Layer.provideMerge(layerMcpTransport));'}
`);
  put('apps/server/src/mcp/threadAccess.ts', `export function assertLiveCaller({ caller, scope }: Caller) {
  if (caller === undefined) return Effect.void;
  return isLiveCallerShell(caller, scope.thread?.providerInstanceId)
    ? Effect.void
    : Effect.fail(notActive);
}
`);
  put('apps/web/vite.config.ts', 'return `http://localhost:${port}/`;');
  put('apps/server/package.json', JSON.stringify({ version: modern ? '0.1.11' : '0.1.5', scripts: { dev: modern ? 'node scripts/dev.ts' : 'node --watch --watch-path=src --watch-path=../../packages --watch-path=package.json src/bin.ts', other: 'keep me' } }, null, 2));
  if (modern) put('apps/server/scripts/dev.ts', '// modern watch runner');
  return { root, mcp, put, clean: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('Mac installer supports both transports, preserves upstream behavior and is idempotent', async () => {
  for (const modern of [false, true]) {
    const f = fixture(modern);
    try {
      const planned = overlayPlan(f.root, overlay);
      assert(planned.length > 10);
      await assert.rejects(applyPlan(planned, { backendRunning: true }), /Stop the T3 backend/);
      assert(!fs.existsSync(path.join(f.root, 'apps/server/src/mcp/toolkits/developer')));
      await applyPlan(planned);
      const source = fs.readFileSync(f.mcp, 'utf8');
      assert(source.includes('Preserve custom registration behavior'));
      assert.equal(source.match(/withDirectNativeTools\(registration\)/g)?.length, 2);
      assert(source.includes('instructions: MCP_AGENT_HINT'));
      assert(source.includes('Layer.provide(layerDirectBridge)'));
      assert.equal(overlayPlan(f.root, overlay).length, 0);
      await applyPlan([], { backendRunning: true });
      const bridgeTest = fs.readFileSync(path.join(f.root, 'apps/server/src/mcp/toolkits/developer/DirectBridge.test.ts'), 'utf8');
      assert.equal(bridgeTest.includes('McpHttpServer.layerInProcessMcpServer'), modern);
    } finally { f.clean(); }
  }
});

test('Unknown upstream layouts are rejected before source or toolkit writes', () => {
  const f = fixture(true);
  try {
    const original = fs.readFileSync(f.mcp, 'utf8').replace('export const layer = layerMcpTransport(', 'export const layer = futureTransport(');
    fs.writeFileSync(f.mcp, original);
    assert.throws(() => overlayPlan(f.root, overlay), /Unsupported registration-scoped/);
    assert.equal(fs.readFileSync(f.mcp, 'utf8'), original);
    assert(!fs.existsSync(path.join(f.root, 'apps/server/src/mcp/toolkits/developer')));
  } finally { f.clean(); }
});

test('CLI preflight handles spaces and creates no settings, state or patched files', () => {
  const f = fixture(true);
  try {
    const installRoot = path.join(f.root, 'new settings with spaces');
    const original = fs.readFileSync(f.mcp, 'utf8');
    const result = spawnSync(process.execPath, [path.join(overlay, 'scripts/macos-launcher.mjs'), '--check-compatibility', '--t3-path', f.root, '--install-root', installRoot], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /layout recognized/);
    assert(!fs.existsSync(installRoot));
    assert(!fs.existsSync(path.join(f.root, '.env.local')));
    assert.equal(fs.readFileSync(f.mcp, 'utf8'), original);
  } finally { f.clean(); }
});

test('Failed file installation rolls back source changes', async () => {
  const f = fixture();
  try {
    const original = fs.readFileSync(f.mcp, 'utf8');
    const blocked = f.put('blocked-parent', 'a file');
    await assert.rejects(applyPlan([{ file: f.mcp, content: 'changed' }, { file: path.join(blocked, 'child.ts'), content: 'fail' }]));
    assert.equal(fs.readFileSync(f.mcp, 'utf8'), original);
  } finally { f.clean(); }
});

test('Stable server mode is reversible on both T3 versions', async () => {
  for (const modern of [false, true]) {
    const f = fixture(modern);
    try {
      await applyPlan(stableServerPlan(f.root));
      const file = path.join(f.root, 'apps/server/package.json');
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).scripts.dev, 'node src/bin.ts');
      assert.equal(stableServerPlan(f.root).length, 0);
      await applyPlan(stableServerPlan(f.root, true));
      const result = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(result.scripts.dev, modern ? 'node scripts/dev.ts' : 'node --watch --watch-path=src --watch-path=../../packages --watch-path=package.json src/bin.ts');
      assert.equal(result.scripts.other, 'keep me');
    } finally { f.clean(); }
  }
});

test('Permission flags persist, revoke explicitly and reach every component', async () => {
  const saved = parseOptions(['--agent-mode']);
  const reused = parseOptions([], saved);
  const environment = componentEnvironment({ ...reused, dataHome: '/Users/Test Person/Library/T3 data', ngrokHost: 'test.ngrok-free.dev' }, { PATH: '/custom/bin' });
  for (const name of ['WRITE', 'EXEC', 'AGENT_TOOLS', 'SHELL']) assert.equal(environment[`T3_DIRECT_MCP_ENABLE_${name}`], '1');
  assert.equal(environment.T3CODE_HOME, '/Users/Test Person/Library/T3 data');
  assert.equal(environment.PATH, '/custom/bin');
  const revoked = parseOptions(['--read-only'], { enableShell: true, enableWrite: true });
  assert.equal(revoked.enableShell, false);
  assert.throws(() => parseOptions(['--agent-mode', '--disable-shell']), /conflicts/);
  assert.throws(() => parseOptions(['--enable-write', '--disable-write']), /Choose/);
  assert.throws(() => parseOptions(['--startup-timeout', '2']), /between/);
  assert.throws(() => parseOptions(['--ngrok-url', 'https://example.test/mcp']), /origin/);
  const f = fixture();
  try {
    f.put('.env.local', 'CUSTOM=value\nT3_DIRECT_MCP_ENABLE_WRITE=0\n');
    await applyPlan(environmentPlan(f.root, saved));
    const content = fs.readFileSync(path.join(f.root, '.env.local'), 'utf8');
    assert(content.includes('CUSTOM=value'));
    assert.equal(content.match(/T3_DIRECT_MCP_ENABLE_WRITE=/g)?.length, 1);
    assert.equal(environmentPlan(f.root, saved).length, 0);
    const signature = dependencySignature(f.root);
    f.put('pnpm-lock.yaml', 'new dependency versions');
    assert.notEqual(dependencySignature(f.root), signature);
  } finally { f.clean(); }
});

test('Cold-start waits and tunnel selection are bounded and reject unrelated tunnels', async () => {
  let clock = 0;
  const fake = { now: () => clock, pause: async (ms) => { clock += ms; } };
  assert.equal(await waitUntil(async () => clock >= 95000, 300, fake), true);
  clock = 0;
  assert.equal(await waitUntil(async () => false, 10, fake), false);
  assert(clock >= 10000);
  assert.equal(tunnelFrom({ tunnels: [{ public_url: 'https://fixture.ngrok-free.dev', config: { addr: 'http://localhost:5733' } }] }), 'https://fixture.ngrok-free.dev');
  assert.equal(tunnelFrom({ tunnels: [] }), null);
  assert.throws(() => tunnelFrom({ tunnels: [{ public_url: 'https://wrong.ngrok-free.dev', config: { addr: 'http://remote.test:5733' } }] }), /Another ngrok tunnel/);
});
