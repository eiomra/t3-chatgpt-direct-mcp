import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { overlayPlan, stableServerPlan, environmentPlan, applyPlan } from './compatibility.mjs';

const BACKEND = 13773;
const WEB = 5733;
const info = (message) => console.log(`[T3 Direct MCP] ${message}`);
const exists = fs.existsSync;
const json = (file, fallback) => exists(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value, { mode: 0o600 }); };
const digest = (parts) => crypto.createHash('sha256').update(parts.join('\0')).digest('hex');
const shellWord = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const resolvePath = (value) => path.resolve(value === '~' ? os.homedir() : value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value);

export const HELP = `T3 Direct MCP — macOS
Usage: bash start-macos.sh [options]
  --agent-mode                 Enable file writes, scripts, native tools and shell
  --read-only                  Revoke all four opt-ins
  --enable-write / --disable-write
  --enable-scripts / --disable-scripts
  --enable-agent-tools / --disable-agent-tools
  --enable-shell / --disable-shell
  --t3-path PATH               Existing T3 checkout; otherwise use a sibling or clone
  --install-root PATH          Settings/data directory (default: ~/Library/Application Support/T3DirectMCP)
  --overlay-path PATH          Overlay repository (default: this repository)
  --tunnel ngrok|none          Default: ngrok; 'none' is local access only
  --ngrok-url HTTPS_ORIGIN     Optional reserved ngrok origin
  --startup-timeout SECONDS    Readiness wait, 10–1800 (default: 300)
  --watch-server / --stable-server
  --skip-dependency-install    Require existing tools and T3 dependencies
  --check-compatibility        Read-only source preflight; no services or installs
  --pair                      Generate a new sign-in code for this launcher's data
  --help

Keep this Terminal open. Ctrl+C stops only services started by this launcher.
`;

export function parseOptions(args, saved = {}) {
  const options = { tunnel: 'ngrok', startupTimeout: 300, watchServer: false, enableWrite: false, enableScripts: false, enableAgentTools: false, enableShell: false, ...saved };
  const values = { '--install-root': 'installRoot', '--t3-path': 't3Path', '--overlay-path': 'overlayPath', '--tunnel': 'tunnel', '--ngrok-url': 'ngrokUrl', '--startup-timeout': 'startupTimeout' };
  const flags = { '--agent-mode': 'agentMode', '--read-only': 'readOnly', '--watch-server': 'watch', '--stable-server': 'stable', '--skip-dependency-install': 'skipDependencies', '--check-compatibility': 'check', '--pair': 'pair', '--help': 'help' };
  const permissions = { write: 'enableWrite', scripts: 'enableScripts', 'agent-tools': 'enableAgentTools', shell: 'enableShell' };
  const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    seen.add(argument);
    if (values[argument]) {
      if (index + 1 === args.length || args[index + 1].startsWith('--')) throw new Error(`Missing value for ${argument}.`);
      options[values[argument]] = args[++index];
    } else if (flags[argument]) options[flags[argument]] = true;
    else {
      const match = /^--(enable|disable)-(write|scripts|agent-tools|shell)$/.exec(argument);
      if (!match) throw new Error(`Unknown option: ${argument}. Use --help.`);
      options[permissions[match[2]]] = match[1] === 'enable';
    }
  }
  if ((options.watch && options.stable) || (options.check && options.pair)) throw new Error('Conflicting launcher options.');
  for (const name of Object.keys(permissions)) {
    if (seen.has(`--enable-${name}`) && seen.has(`--disable-${name}`)) throw new Error(`Choose enable or disable for ${name}.`);
  }
  if (options.agentMode && (options.readOnly || [...seen].some((arg) => arg.startsWith('--disable-')))) throw new Error('--agent-mode conflicts with permission-revoking options.');
  if (options.readOnly && [...seen].some((arg) => arg.startsWith('--enable-'))) throw new Error('--read-only conflicts with permission-enabling options.');
  if (options.agentMode || options.readOnly) for (const key of Object.values(permissions)) options[key] = Boolean(options.agentMode);
  if (options.watch || options.stable) options.watchServer = Boolean(options.watch);
  if (!['ngrok', 'none'].includes(options.tunnel)) throw new Error('--tunnel must be ngrok or none.');
  options.startupTimeout = Number(options.startupTimeout);
  if (!Number.isInteger(options.startupTimeout) || options.startupTimeout < 10 || options.startupTimeout > 1800) throw new Error('--startup-timeout must be between 10 and 1800 seconds.');
  if (options.ngrokUrl) {
    const url = new URL(options.ngrokUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('--ngrok-url must be an HTTPS origin without a path or credentials.');
    options.ngrokUrl = url.origin;
  }
  return options;
}

export function dependencySignature(root) {
  return digest([path.resolve(root), ...['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.pnpmfile.cjs', '.npmrc', 'apps/server/package.json'].flatMap((relative) => {
    const file = path.join(root, relative);
    return exists(file) ? [relative, fs.readFileSync(file)] : [];
  })]);
}

export function componentEnvironment(settings, original = process.env) {
  return { ...original, NODE_OPTIONS: `${original.NODE_OPTIONS ?? ''} --dns-result-order=ipv4first`.trim(), T3CODE_PORT_OFFSET: '0', T3CODE_PORT: String(BACKEND), T3CODE_NO_BROWSER: '1', T3CODE_HOME: settings.dataHome, T3CODE_DEV_ALLOWED_HOSTS: settings.ngrokHost ?? '',
    T3_DIRECT_MCP_ENABLE_WRITE: settings.enableWrite ? '1' : '0', T3_DIRECT_MCP_ENABLE_EXEC: settings.enableScripts ? '1' : '0', T3_DIRECT_MCP_ENABLE_AGENT_TOOLS: settings.enableAgentTools ? '1' : '0', T3_DIRECT_MCP_ENABLE_SHELL: settings.enableShell ? '1' : '0' };
}

function execute(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${command} ${args[0] ?? ''} failed (${signal ?? code}).`)));
  });
}
function tcp(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; socket.destroy(); resolve(value); } };
    socket.setTimeout(800, () => finish(false)); socket.once('connect', () => finish(true)); socket.once('error', () => finish(false));
  });
}
async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { Accept: 'application/json' } });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error(`Expected HTTP 200 JSON from ${url}; got ${response.status}.`);
  return response.json();
}
async function healthy(url) {
  try { const response = await fetch(url, { signal: AbortSignal.timeout(4000) }); await response.body?.cancel(); return response.ok; } catch { return false; }
}
export async function waitUntil(check, seconds, { now = Date.now, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), checkChildren = () => {} } = {}) {
  const deadline = now() + seconds * 1000;
  while (now() < deadline) { checkChildren(); if (await check()) return true; await pause(800); }
  return false;
}

export function tunnelFrom(data) {
  const tunnels = data.tunnels ?? [];
  const selected = tunnels.find((entry) => {
    if (!entry.public_url?.startsWith('https://')) return false;
    const address = String(entry.config?.addr ?? '').replace(/\/$/, '');
    try {
      const target = new URL(address.includes('://') ? address : `http://${/^\d+$/.test(address) ? 'localhost:' : ''}${address}`);
      return ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) && target.port === String(WEB);
    } catch { return false; }
  });
  if (!selected && tunnels.length) throw new Error('Another ngrok tunnel is running and is not forwarding local port 5733. Stop it before rerunning.');
  return selected ? new URL(selected.public_url).origin : null;
}
async function currentTunnel() {
  let data;
  try { data = await getJson('http://127.0.0.1:4040/api/tunnels'); } catch { return null; }
  return tunnelFrom(data);
}

async function hiddenInput(prompt) {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) throw new Error('Run ngrok config add-authtoken in Terminal, then rerun the launcher.');
  process.stdout.write(prompt);
  readline.emitKeypressEvents(process.stdin); process.stdin.setRawMode(true); process.stdin.resume();
  try {
    return await new Promise((resolve, reject) => {
      let value = '';
      const keypress = (text, key = {}) => {
        if (key.name === 'return' || key.name === 'enter' || (key.ctrl && key.name === 'c')) {
          process.stdin.removeListener('keypress', keypress);
          if (key.ctrl) reject(new Error('Cancelled.')); else resolve(value);
        } else if (key.name === 'backspace') value = value.slice(0, -1);
        else if (text && !key.ctrl) value += text;
      };
      process.stdin.on('keypress', keypress);
    });
  } finally { process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); }
}
async function ensureNgrokAuth() {
  if (process.env.NGROK_AUTHTOKEN) return;
  const check = spawnSync('ngrok', ['config', 'check'], { encoding: 'utf8' });
  const filename = check.stdout?.match(/Valid configuration file at (.+)/)?.[1]?.trim();
  if (check.status === 0 && (!filename || (exists(filename) && /^\s*authtoken:\s*\S/m.test(fs.readFileSync(filename, 'utf8'))))) return;
  info('ngrok needs your account authtoken: https://dashboard.ngrok.com/get-started/your-authtoken');
  const token = (await hiddenInput('ngrok authtoken (hidden): ')).trim();
  if (!token) throw new Error('No ngrok authtoken entered.');
  // Capture config output so the secret can never be included in launcher errors.
  const result = spawnSync('ngrok', ['config', 'add-authtoken', token], { stdio: 'pipe' });
  if (result.status !== 0) throw new Error('ngrok could not save the authtoken. Configure it manually and rerun.');
}

export async function main(args = process.argv.slice(2)) {
  const requested = parseOptions(args);
  if (requested.help) { console.log(HELP); return; }
  const installRoot = resolvePath(requested.installRoot ?? path.join(os.homedir(), 'Library/Application Support/T3DirectMCP'));
  const settingsFile = path.join(installRoot, 'macos-settings.json');
  const previous = json(settingsFile, {});
  const options = parseOptions(args, previous);
  const overlayPath = resolvePath(options.overlayPath ?? fileURLToPath(new URL('..', import.meta.url)));
  const sibling = path.join(path.dirname(overlayPath), 't3code');
  const t3Path = resolvePath(options.t3Path ?? (exists(path.join(sibling, 'apps/server/package.json')) ? sibling : path.join(installRoot, 't3code')));
  const dataHome = path.join(installRoot, 't3-data');
  const settings = { t3Path, overlayPath, dataHome, tunnel: options.tunnel, ngrokUrl: options.ngrokUrl ?? '', ngrokHost: previous.ngrokHost ?? '', watchServer: options.watchServer, ...Object.fromEntries(['enableWrite', 'enableScripts', 'enableAgentTools', 'enableShell'].map((key) => [key, options[key]])) };
  if (options.check) {
    const plan = overlayPlan(t3Path, overlayPath);
    info(`T3 ${json(path.join(t3Path, 'apps/server/package.json')).version}: layout recognized; ${plan.length} files would change. No files were written.`);
    return;
  }
  if (process.platform !== 'darwin') throw new Error('This launcher is for macOS. Use start.ps1 on Windows.');
  if (options.pair) {
    if (!previous.t3Path || !await healthy(`http://127.0.0.1:${BACKEND}/.well-known/oauth-authorization-server`)) throw new Error('Start this Mac launcher first, then use --pair in another Terminal.');
    await execute('vp', ['exec', 'node', 'apps/server/src/bin.ts', 'auth', 'pairing', 'create', '--base-dir', dataHome, '--dev-url', `http://localhost:${WEB}`, '--ttl', '10m'], { cwd: t3Path, env: componentEnvironment(settings) });
    return;
  }
  if (settings.tunnel === 'ngrok' && spawnSync('ngrok', ['version'], { stdio: 'ignore' }).error?.code === 'ENOENT') {
    if (options.skipDependencies) throw new Error('ngrok is missing. Install it or choose --tunnel none.');
    if (spawnSync('brew', ['--version'], { stdio: 'ignore' }).status !== 0) throw new Error('Install ngrok from https://ngrok.com/download/mac-os or install Homebrew, then rerun.');
    info('Installing ngrok with Homebrew.');
    await execute('brew', ['install', 'ngrok']);
  }
  if (!exists(path.join(t3Path, '.git'))) {
    if (exists(t3Path)) throw new Error(`${t3Path} exists but is not a Git checkout. Choose --t3-path or --install-root.`);
    fs.mkdirSync(path.dirname(t3Path), { recursive: true });
    info(`Cloning T3 Code to ${t3Path}`);
    await execute('git', ['clone', '--', 'https://github.com/pingdotgg/t3code.git', t3Path]);
  }
  const backendRunning = await tcp(BACKEND);
  const webRunning = await tcp(WEB);
  const configurationChanged = ['t3Path', 'overlayPath', 'dataHome', 'enableWrite', 'enableScripts', 'enableAgentTools', 'enableShell', 'watchServer'].some((key) => settings[key] !== previous[key]);
  if (backendRunning && configurationChanged) throw new Error('Stop the running T3 backend before changing its checkout, data directory or permissions.');
  const plan = [...overlayPlan(t3Path, overlayPath), ...stableServerPlan(t3Path, settings.watchServer), ...environmentPlan(t3Path, settings)];
  await applyPlan(plan, { backendRunning, webRunning });
  info(`Overlay ready (${plan.length} files updated after preflight).`);
  const dependencies = dependencySignature(t3Path);
  const dependencyMarker = path.join(installRoot, 'macos-dependencies.txt');
  if (!exists(path.join(t3Path, 'node_modules')) || !exists(dependencyMarker) || fs.readFileSync(dependencyMarker, 'utf8') !== dependencies) {
    if (options.skipDependencies) {
      if (!exists(path.join(t3Path, 'node_modules'))) throw new Error('T3 dependencies are missing. Rerun without --skip-dependency-install.');
    } else {
      if (backendRunning || webRunning) throw new Error('Stop the backend and frontend before updating dependencies.');
      info('Installing T3 dependencies with Vite+.');
      await execute('vp', ['i', '--frozen-lockfile'], { cwd: t3Path });
      write(dependencyMarker, dependencies);
    }
  }
  const revision = spawnSync('git', ['-C', t3Path, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (revision.status !== 0) throw new Error('Cannot identify the T3 checkout revision.');
  const toolkit = path.join(t3Path, 'apps/server/src/mcp/toolkits/developer');
  const checkFiles = ['apps/server/src/mcp/McpHttpServer.ts', 'apps/server/src/mcp/threadAccess.ts', 'apps/web/vite.config.ts'].map((file) => path.join(t3Path, file));
  checkFiles.push(...fs.readdirSync(toolkit).filter((file) => file.endsWith('.ts')).sort().map((file) => path.join(toolkit, file)));
  const checkSignature = digest([dependencies, revision.stdout.trim(), ...checkFiles.map((file) => fs.readFileSync(file))]);
  const checkMarker = path.join(installRoot, 'macos-typechecked.txt');
  if (!exists(checkMarker) || fs.readFileSync(checkMarker, 'utf8') !== checkSignature) {
    info('Typechecking T3 and the overlay.');
    await execute('vp', ['run', '--filter', 't3', 'typecheck'], { cwd: t3Path });
    write(checkMarker, checkSignature);
  }
  write(settingsFile, JSON.stringify(settings, null, 2) + '\n');
  const owned = [];
  let stopping = false;
  let signalStop;
  const stopped = new Promise((resolve) => { signalStop = resolve; });
  const start = (name, command, argv, cwd, env) => {
    info(`Starting ${name}.`);
    const child = spawn(command, argv, { cwd, env, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
    const entry = { name, child, ended: false, error: null };
    entry.done = new Promise((resolve) => {
      child.once('error', (error) => { entry.ended = true; entry.error = error.message; resolve(); });
      child.once('exit', (code, signal) => { entry.ended = true; entry.error = `${signal ?? code}`; resolve(); });
    });
    owned.push(entry);
  };
  const checkChildren = () => {
    if (stopping) throw new Error('Stopped.');
    const failed = owned.find((entry) => entry.ended);
    if (failed) throw new Error(`${failed.name} exited (${failed.error}). Inspect its output above.`);
  };
  const cleanup = async () => {
    const killOwned = (signal) => { for (const { child } of owned) if (child.pid) { try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') console.error(error.message); } } };
    killOwned('SIGTERM');
    const groupLives = ({ child }) => {
      if (!child.pid) return false;
      try { process.kill(-child.pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
    };
    if (owned.length && !await waitUntil(() => !owned.some(groupLives), 5, { pause: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 100))) })) {
      killOwned('SIGKILL');
    }
  };
  const onSignal = () => { stopping = true; signalStop(); };
  process.on('SIGINT', onSignal); process.on('SIGTERM', onSignal);
  try {
    const backendUrl = `http://127.0.0.1:${BACKEND}/.well-known/oauth-authorization-server`;
    if (!await healthy(backendUrl)) {
      if (backendRunning) throw new Error(`Port ${BACKEND} is occupied by an unexpected service.`);
      start('server', 'vp', ['run', 'dev:server'], t3Path, componentEnvironment(settings));
      info(`Waiting up to ${options.startupTimeout}s for the backend; first starts can take several minutes.`);
      if (!await waitUntil(() => healthy(backendUrl), options.startupTimeout, { checkChildren })) throw new Error('Backend readiness timed out. Check its output and rerun with --startup-timeout 600 if needed.');
    }
    let publicOrigin = null;
    if (settings.tunnel === 'ngrok') {
      publicOrigin = await currentTunnel();
      if (!publicOrigin) {
        await ensureNgrokAuth();
        start('ngrok', 'ngrok', ['http', ...(settings.ngrokUrl ? ['--url', settings.ngrokUrl] : []), String(WEB), '--log', 'stdout'], t3Path, process.env);
        if (!await waitUntil(async () => { publicOrigin = await currentTunnel(); return Boolean(publicOrigin); }, 60, { checkChildren })) throw new Error('ngrok did not publish an HTTPS tunnel to port 5733.');
      }
      if (settings.ngrokUrl && publicOrigin !== settings.ngrokUrl) throw new Error('The running ngrok URL does not match --ngrok-url.');
      const hostname = new URL(publicOrigin).hostname;
      if (webRunning && hostname !== previous.ngrokHost) throw new Error('Restart the web frontend to load the new ngrok allowed host.');
      settings.ngrokHost = hostname;
      write(settingsFile, JSON.stringify(settings, null, 2) + '\n');
    }
    const webUrl = `http://127.0.0.1:${WEB}/connect-agent`;
    if (!await healthy(webUrl)) {
      if (webRunning) throw new Error(`Port ${WEB} is occupied by an unexpected service.`);
      start('web frontend', 'vp', ['run', 'dev:web'], t3Path, componentEnvironment(settings));
      if (!await waitUntil(() => healthy(webUrl), options.startupTimeout, { checkChildren })) throw new Error('Frontend readiness timed out. Check its output above.');
    }
    await getJson(`http://127.0.0.1:${WEB}/.well-known/oauth-protected-resource/mcp`);
    info(`Local T3: http://127.0.0.1:${WEB}/`);
    info(`Data: ${dataHome}/userdata`);
    info(`Agent permissions: write=${settings.enableWrite}, scripts=${settings.enableScripts}, native tools=${settings.enableAgentTools}, shell=${settings.enableShell}`);
    if (publicOrigin) {
      const mcpUrl = publicOrigin + '/mcp';
      write(path.join(installRoot, 'ChatGPT-MCP-URL.txt'), mcpUrl + '\n');
      info(`ChatGPT Server URL (include /mcp): ${mcpUrl}`);
      try {
        const resource = await getJson(publicOrigin + '/.well-known/oauth-protected-resource/mcp');
        const authorization = await getJson(publicOrigin + '/.well-known/oauth-authorization-server');
        if (resource.resource !== mcpUrl || !resource.authorization_servers?.includes(publicOrigin) || authorization.issuer !== publicOrigin) throw new Error('Discovery does not advertise the public HTTPS origin.');
        info('Public OAuth discovery verified.');
      } catch (error) { console.warn(`[T3 Direct MCP] Public OAuth is not verified: ${error.message}`); }
    }
    info('Finish local browser pairing using the server pairing URL above. In ChatGPT use OAuth and Full access.');
    info(`For a fresh sign-in code, open another Terminal in this overlay and run: bash start-macos.sh --pair --install-root ${shellWord(installRoot)}`);
    if (owned.length) {
      info('Services ready. Keep this Terminal open; Ctrl+C stops the services it started.');
      await Promise.race([stopped, ...owned.map((entry) => entry.done.then(() => { if (!stopping) throw new Error(`${entry.name} stopped. Inspect its output above.`); }))]);
    } else info('All services were already running; no existing processes were changed.');
  } catch (error) {
    if (!stopping) throw error;
  } finally {
    await cleanup(); process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => { console.error(`[T3 Direct MCP] ${error.message}`); process.exitCode = 1; });
}
