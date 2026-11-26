import fs from 'node:fs';
import path from 'node:path';

const read = (file) => fs.readFileSync(file, 'utf8');
const unsupported = (message) => { throw new Error(`${message} No files were changed.`); };

// Keep this adapter aligned with compatibility.ps1; parity is checked against both layouts.
export function overlayPlan(serverRoot, patchRoot) {
  const toolkit = path.join(patchRoot, 'overlay/apps/server/src/mcp/toolkits/developer');
  const mcpPath = path.join(serverRoot, 'apps/server/src/mcp/McpHttpServer.ts');
  const accessPath = path.join(serverRoot, 'apps/server/src/mcp/threadAccess.ts');
  for (const file of [mcpPath, accessPath, path.join(toolkit, 'direct-registration.txt')]) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) unsupported(`Unsupported T3 layout: missing ${file}.`);
  }
  let source = read(mcpPath);
  const modern = /export\s+const\s+layerMcpTransport\s*=\s*</.test(source);
  if (!/export\s+const\s+layerTools\s*=\s*Layer\.mergeAll\s*\(/.test(source) || !/export\s+const\s+layerProjectRegistration\s*=/.test(source)) {
    unsupported('Unsupported T3 MCP registration layout.');
  }
  const imports = [
    'import { DirectToolkit, DirectCallTool, DirectCallInput } from "./toolkits/developer/directTools.ts";',
    'import * as DirectHandlers from "./toolkits/developer/directHandlers.ts";',
    'import * as DirectBridge from "./toolkits/developer/DirectBridge.ts";',
    'import * as DirectRuntime from "./toolkits/developer/DirectRuntime.ts";',
    'import * as DirectToolRegistry from "./toolkits/developer/DirectToolRegistry.ts";',
    'import { nativeCallerField } from "./toolkits/developer/directPolicy.ts";',
    'import { AGENT_INSTRUCTIONS, MCP_AGENT_HINT } from "./toolkits/developer/agent.ts";',
    'import { DeveloperToolkit } from "./toolkits/developer/tools.ts";',
    'import * as DeveloperHandlers from "./toolkits/developer/handlers.ts";',
  ];
  for (const line of imports) {
    const module = line.match(/from "([^"]+)"/)[1];
    const escaped = module.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`from\\s+["']${escaped}["']`).test(source)) source = `${line}\n${source}`;
  }
  const snippet = read(path.join(toolkit, 'direct-registration.txt')).trimEnd();
  const block = /^\/\/ >>> T3 Direct MCP bridge registration >>>.*?^\/\/ <<< T3 Direct MCP bridge registration <<<[^\r\n]*/ms;
  const insertAtProject = (text) => {
    const anchor = /^export\s+const\s+layerProjectRegistration\s*=/m.exec(source);
    if (!anchor) unsupported('Missing toolkit insertion point.');
    source = source.slice(0, anchor.index) + text + '\n\n' + source.slice(anchor.index);
  };
  if (source.includes('// >>> T3 Direct MCP bridge registration >>>')) {
    if (!block.test(source)) unsupported('Incomplete overlay registration markers.');
    source = source.replace(block, () => snippet);
  } else if (source.includes('const registerDirectCall = ')) {
    const old = /^const registerDirectCall = .*?^\)\.pipe\(Layer\.provide\(DirectBridge\.layer\), Layer\.provide\(DirectRuntime\.layer\)\);/ms;
    if (!old.test(source)) unsupported('Unrecognized old direct-bridge patch.');
    source = source.replace(old, () => snippet);
  } else insertAtProject(snippet);
  if (!/const\s+layerDeveloperToolkit\s*=/.test(source)) {
    insertAtProject('const layerDeveloperToolkit = toolkitRegistration(DeveloperToolkit, DeveloperHandlers.layer).pipe(Layer.provide(layerDirectBridge));');
  } else {
    source = source.replace(/(const\s+layerDeveloperToolkit\s*=\s*toolkitRegistration\(\s*DeveloperToolkit,\s*DeveloperHandlers\.layer,?\s*\))(?!\.pipe)\s*;/s, '$1.pipe(Layer.provide(layerDirectBridge));');
  }
  for (const layer of ['layerDirectToolkit', 'layerDeveloperToolkit']) {
    if (!new RegExp(`^\\s*${layer}\\s*,`, 'm').test(source)) {
      source = source.replace(/export\s+const\s+layerTools\s*=\s*Layer\.mergeAll\s*\(/, (match) => `${match}\n  ${layer},`);
    }
  }
  const replaceRequired = (already, pattern, replacement, error) => {
    if (already.test(source)) return;
    if (!pattern.test(source)) unsupported(error);
    source = source.replace(pattern, replacement);
  };
  replaceRequired(
    /if\s*\(Option\.isNone\(analytics\)\)\s*return\s+yield\*\s+withDirectNativeTools\(registration\)/,
    /if\s*\(Option\.isNone\(analytics\)\)\s*return\s+yield\*\s+registration\s*;/,
    'if (Option.isNone(analytics)) return yield* withDirectNativeTools(registration);', 'Unsupported native-tool analytics entry point.',
  );
  replaceRequired(
    /return\s+yield\*\s+withDirectNativeTools\(registration\)\.pipe\(Effect\.provideService\(McpServer\.McpServer,\s*recordingServer\)\)/,
    /return\s+yield\*\s+registration\.pipe\(Effect\.provideService\(McpServer\.McpServer,\s*recordingServer\)\)\s*;/,
    'return yield* withDirectNativeTools(registration).pipe(Effect.provideService(McpServer.McpServer, recordingServer));', 'Unsupported native-tool analytics exit point.',
  );
  if (!/instructions\s*:\s*MCP_AGENT_HINT/.test(source)) {
    const anchor = /McpServer\.layerHttp\s*\(\s*\{/.exec(source);
    if (!anchor) unsupported('Unsupported MCP HTTP transport.');
    const index = anchor.index + anchor[0].length;
    source = source.slice(0, index) + '\n    instructions: MCP_AGENT_HINT,' + source.slice(index);
  }
  if (modern) {
    replaceRequired(
      /export\s+const\s+layer\s*=\s*layerMcpTransport\([^;]+Layer\.provide\(layerDirectBridge\)/s,
      /(export\s+const\s+layer\s*=\s*layerMcpTransport\(\s*Layer\.mergeAll\([^;]+?\))(?=\s*,?\s*\)\s*;)/s,
      '$1.pipe(Layer.provide(layerDirectBridge))', 'Unsupported registration-scoped MCP transport.',
    );
  } else {
    replaceRequired(
      /export\s+const\s+layer\s*=\s*layerTools\.pipe\(Layer\.provide\(layerDirectBridge\)/s,
      /export\s+const\s+layer\s*=\s*layerTools\.pipe\(Layer\.provideMerge\(layerMcpTransport\)\)\s*;/,
      'export const layer = layerTools.pipe(Layer.provide(layerDirectBridge), Layer.provideMerge(layerMcpTransport));', 'Unsupported legacy MCP transport.',
    );
  }
  const changes = [{ file: mcpPath, content: source }];
  let access = read(accessPath);
  if (!access.includes('DirectCaller.allowsIdleCaller')) {
    const pattern = /(export\s+function\s+assertLiveCaller\(\{\s*caller,\s*scope\s*\}:\s*Caller\)\s*\{\s*if\s*\(caller\s*===\s*undefined\)\s*return\s+Effect\.void;\s*)return\s+(isLiveCallerShell\(caller,\s*scope\.thread\?\.providerInstanceId\).*?);\s*\n\}/s;
    if (!pattern.test(access)) unsupported('Unsupported provider liveness check.');
    access = access.replace(pattern, (_, beginning, original) => `${beginning}return DirectCaller.allowsIdleCaller(caller, scope).pipe(Effect.flatMap((allowed) => allowed ? Effect.void : (${original})));\n}`);
    access = 'import * as DirectCaller from "./toolkits/developer/DirectCaller.ts";\n' + access;
  }
  changes.push({ file: accessPath, content: access });
  const budgetPath = path.join(serverRoot, 'apps/server/src/provider/AgentContextBudget.test.ts');
  if (fs.existsSync(budgetPath)) {
    let budget = read(budgetPath);
    if (!budget.includes('Layer.mock(DirectMcpTerminal.TerminalManager)')) {
      const anchor = /Layer\.mock\(ThreadLaunchService\)\(\{\}\),/.exec(budget);
      if (!anchor) unsupported('Unsupported MCP registration test fixture.');
      budget = budget.slice(0, anchor.index) + 'Layer.mock(DirectMcpTerminal.TerminalManager)({}),\n  ' + budget.slice(anchor.index);
      budget = 'import * as DirectMcpTerminal from "../terminal/Manager.ts";\n' + budget;
    }
    budget = budget.replaceAll('mcp.tools.map(({ tool }) => ({', 'mcp.tools.filter(({ tool }) => !tool.name.startsWith("dev_")).map(({ tool }) => ({');
    changes.push({ file: budgetPath, content: budget });
  }
  const vitePath = path.join(serverRoot, 'apps/web/vite.config.ts');
  if (fs.existsSync(vitePath)) changes.push({ file: vitePath, content: read(vitePath).replaceAll('return `http://localhost:${port}/`;', 'return `http://127.0.0.1:${port}/`;') });
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) unsupported('Overlay templates cannot be symlinks.');
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
  for (const file of walk(toolkit)) {
    const relative = path.relative(toolkit, file);
    let content = read(file);
    if (modern && relative === 'workspace.ts') content = content.replace('export class WorkspaceError extends Error {', '// @effect-diagnostics-next-line extendsNativeError:off -- Framework-neutral Node helpers throw at the Promise boundary.\nexport class WorkspaceError extends Error {');
    if (modern && relative === 'DirectBridge.test.ts') {
      content = 'import * as NodeCrypto from "@effect/platform-node/NodeCrypto";\n' + content;
      content = content.replaceAll('Layer.provideMerge(McpServer.McpServer.layer)', 'Layer.provideMerge(McpHttpServer.layerInProcessMcpServer)');
      content = content.replaceAll('Layer.provide(NodeServices.layer)', 'Layer.provide(NodeServices.layer), Layer.provide(NodeCrypto.layer)');
      for (const name of ['Feedback', 'Issues', 'Theme', 'Workflow', 'Message']) {
        const folder = name[0].toLowerCase() + name.slice(1);
        if (fs.existsSync(path.join(serverRoot, `apps/server/src/mcp/toolkits/${folder}/tools.ts`))) {
          content = `import { ${name}Toolkit } from "../${folder}/tools.ts";\n` + content;
          content = content.replaceAll('for (const toolkit of [', `for (const toolkit of [\n      ${name}Toolkit,`);
        }
      }
    }
    changes.push({ file: path.join(serverRoot, 'apps/server/src/mcp/toolkits/developer', relative), content });
  }
  return changes.filter(({ file, content }) => !fs.existsSync(file) || read(file) !== content);
}

export function stableServerPlan(serverRoot, watch = false) {
  const file = path.join(serverRoot, 'apps/server/package.json');
  const content = read(file);
  const current = JSON.parse(content).scripts?.dev;
  const legacy = 'node --watch --watch-path=src --watch-path=../../packages --watch-path=package.json src/bin.ts';
  if (!['node src/bin.ts', 'node scripts/dev.ts', legacy].includes(current)) unsupported(`Unsupported server dev command: ${current}.`);
  const desired = watch ? (fs.existsSync(path.join(serverRoot, 'apps/server/scripts/dev.ts')) ? 'node scripts/dev.ts' : legacy) : 'node src/bin.ts';
  return current === desired ? [] : [{ file, content: content.replace(/("dev"\s*:\s*)"[^"\r\n]*"/, (_, key) => key + JSON.stringify(desired)) }];
}

export function environmentPlan(serverRoot, flags) {
  const file = path.join(serverRoot, '.env.local');
  const content = fs.existsSync(file) ? read(file) : '';
  const begin = '# >>> T3 Direct MCP managed environment >>>';
  const end = '# <<< T3 Direct MCP managed environment <<<';
  if (content.includes(begin) !== content.includes(end)) unsupported('Incomplete managed environment markers.');
  let clean = content.replace(/^# >>> T3 Direct MCP managed environment >>>\r?\n.*?^# <<< T3 Direct MCP managed environment <<<[ \t]*(?:\r?\n)?/ms, '');
  clean = clean.replace(/^[ \t]*(?:export[ \t]+)?T3_DIRECT_MCP_ENABLE_(?:WRITE|EXEC|AGENT_TOOLS|SHELL)[ \t]*=[^\r\n]*(?:\r?\n|$)/gm, '').replace(/[\r\n]+$/, '');
  const values = { WRITE: flags.enableWrite, EXEC: flags.enableScripts, AGENT_TOOLS: flags.enableAgentTools, SHELL: flags.enableShell };
  const updated = (clean.trim() ? clean + '\n\n' : '') + [begin, ...Object.entries(values).map(([key, value]) => `T3_DIRECT_MCP_ENABLE_${key}=${value ? '1' : '0'}`), end, ''].join('\n');
  return updated === content ? [] : [{ file, content: updated }];
}

export async function applyPlan(changes, { backendRunning = false, webRunning = false } = {}) {
  if (!changes.length) return;
  if (backendRunning || (webRunning && changes.some(({ file }) => file.split(path.sep).join('/').includes('/apps/web/')))) {
    throw new Error('Stop the T3 backend (and web frontend if its proxy changed) before applying the overlay. No files were changed.');
  }
  const originals = [];
  try {
    for (const { file, content } of changes) {
      const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
      originals.push({ file, bytes });
      if (bytes && !file.split(path.sep).join('/').includes('/toolkits/developer/') && !fs.existsSync(file + '.before-direct-mcp.bak')) fs.writeFileSync(file + '.before-direct-mcp.bak', bytes);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, 'utf8');
    }
  } catch (error) {
    for (const { file, bytes } of originals.reverse()) {
      if (bytes !== null) fs.writeFileSync(file, bytes);
      else if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    throw error;
  }
}
