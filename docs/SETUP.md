# Laptop setup — ChatGPT Direct Developer MCP

> **Recommended Windows workflow:** Run [`start.ps1`](../start.ps1) from the checked-out overlay; [`bootstrap.ps1`](../bootstrap.ps1) installs the overlay automatically once the repository is publicly downloadable. The launcher copies the developer toolkit, patches `McpHttpServer.ts` imports/layers, fixes the Vite IPv4 proxy, installs dependencies and starts separate Node backend, Vite frontend and ngrok windows. The rest of this page describes the manual integration and troubleshooting path.

> **Server environment, independent of terminal:** `start.ps1` saves `enableWrite`/`enableScripts` and writes `T3_DIRECT_MCP_ENABLE_WRITE`/`T3_DIRECT_MCP_ENABLE_EXEC` into T3's root `.env.local` (a managed section). T3's `scripts/dev-runner.ts` loads this file and forwards the values to Node even if the user later types `vp run dev:server` in CMD, PowerShell or another terminal. The installer also explicitly sets both flags before its own Node backend launch. Enable both with `start.ps1 -EnableWrite -EnableScripts` (requires typed confirmation); use `-DisableScripts` or `-ReadOnly` to revoke. An explicitly set variable in the launching shell overrides `.env.local`; stop and restart the backend after permission changes. Script execution is high risk; use trusted project code in an isolated low-privilege environment.

> **ngrok:** Free authenticated ngrok accounts have an automatically assigned persistent dev domain. The launcher uses it and stores the public ChatGPT MCP URL in `%LOCALAPPDATA%\T3DirectMCP\ChatGPT-MCP-URL.txt`. For a chosen ngrok domain, run `start.ps1 -NgrokUrl 'https://your-reserved-domain.ngrok.app'`. OpenAI Secure MCP Tunnel is not yet implemented in the installer.

> **Stability:** Upstream `vp run dev:server` uses Node `--watch` on T3's source and packages. The installer now defaults to **stable no-watch mode** by patching the local checkout's `apps/server/package.json` dev command to `node src/bin.ts`. This preserves the ordinary `vp run dev:server` startup/environment path but avoids file-change process restarts during MCP sessions. Stop T3 before switching modes. Run `start.ps1 -WatchServer` for developer hot reload, or `start.ps1 -StableServer` to restore stability. The installer also checks file hashes and does not rewrite unchanged developer toolkit files.


> **Direct native tools:** See [Full native T3 tool access](../README.md#full-native-t3-tool-access-from-mcp). Stop the backend and run `start.ps1 -EnableAgentTools -EnableShell` to install the native tool bridge and command lifecycle. The installer also persists `T3_DIRECT_MCP_ENABLE_AGENT_TOOLS` and `T3_DIRECT_MCP_ENABLE_SHELL`. Both default off and require full-access OAuth. The native bridge needs an additional caller-context integration; copying the developer folder and the original six-tool registration alone is no longer a complete install. Use the launcher to apply it safely.

> **Important:** This remains a development overlay rather than a standalone T3 distribution. Integration tests use simulated hosts; verify actual browser/device availability and the remote OAuth connection separately.

## Product access prerequisite

As of October 2026, OpenAI's help documentation states that **write-capable custom MCP apps in ChatGPT are available to Business and Enterprise/Edu workspaces**; personal Plus does not have full custom MCP write support. You can test this server locally on Plus but cannot assume normal ChatGPT Plus will be able to invoke its write tools. See: https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-connectors-in-chatgpt.

## 1. Install prerequisites

- Git and VS Code
- Vite+ (`vp`), which installs the Node version pinned by T3 Code
- A way to authenticate Git with your private repository (GitHub CLI `gh auth login` or an existing configured Git credential manager)

Install `vp` from https://viteplus.dev/ (review the installer first if preferred):

macOS/Linux terminal:
```bash
curl -fsSL https://vite.plus | bash
```

Windows PowerShell:
```powershell
irm https://vite.plus/ps1 | iex
```

Open a new shell and verify `vp --version`.

## 2. Clone upstream and your private overlay

In a common parent folder:

```bash
git clone https://github.com/pingdotgg/t3code.git t3code
git clone https://github.com/eiomra/t3-chatgpt-direct-mcp.git t3-mcp-overlay
```

The upstream `t3code` checkout is where the running server will come from. Do not expect `npx t3@latest` or the stock T3 installer to include the overlay.

## 3. Run the overlay's unit tests

```bash
cd t3-mcp-overlay
npm test
cd ..
```

This tests local workspace and process helpers **only**, not T3 integration or OAuth.

## 4. Copy the overlay into the T3 server

macOS/Linux:
```bash
cp -R t3-mcp-overlay/overlay/apps/server/src/mcp/toolkits/developer \
  t3code/apps/server/src/mcp/toolkits/
```

Windows PowerShell:
```powershell
Copy-Item -Recurse -Force ".\t3-mcp-overlay\overlay\apps\server\src\mcp\toolkits\developer" ".\t3code\apps\server\src\mcp\toolkits\developer"
```

Open `t3code` in VS Code and edit `apps/server/src/mcp/McpHttpServer.ts`.

Add imports alongside other toolkit imports:

```ts
import { DeveloperToolkit } from "./toolkits/developer/tools.ts";
import * as DeveloperHandlers from "./toolkits/developer/handlers.ts";
```

Near other `toolkitRegistration(...)` layer definitions:

```ts
const layerDeveloperToolkit = toolkitRegistration(DeveloperToolkit, DeveloperHandlers.layer);
```

In `export const layerTools = Layer.mergeAll(...)`, add `layerDeveloperToolkit` as one argument.

For reference, see `overlay/apps/server/src/mcp/toolkits/developer/registration.txt`. Retain the original MIT license notice for T3 Code.

## 5. Install T3 dependencies and compile

From the `t3code` directory:

```bash
vp i
vp run --filter t3 typecheck
vp run check:changed
```

**Stop and fix any compiler/test errors before enabling the tools.** These commands are not proof the overlay works if they fail. Upstream source may have changed since this prototype was authored.

Start the development server:
```bash
vp run dev
```

Open the pairing URL printed by the dev runner, not just its bare origin. Register a disposable/trusted project folder through the T3 interface.

The built-in T3 coding-agent provider is not required for *direct* MCP tools, but normal agent threads still need a provider. Do not launch an agent thread when testing ChatGPT-as-the-only-model.

## 6. Test MCP locally first

The T3 server's MCP endpoint is the **server** origin followed by `/mcp`, e.g. `http://localhost:<printed-port>/mcp`. Don't assume a fixed port; read startup output. Use a supported OAuth-aware MCP client/inspector. The public MCP Inspector is `npx @modelcontextprotocol/inspector@latest`.

Use a read-only connection first and confirm `dev_list_files`, `dev_read_file`, `dev_git_status`, `dev_git_diff` appear and return results. Tests must use an actual registered project ID.

The tools `dev_write_file` and `dev_run_script` require both a full-access authorized MCP client and explicit server-side opt-in. While starting the server, set flags only after deciding the associated project is safe:

macOS/Linux:
```bash
T3_DIRECT_MCP_ENABLE_WRITE=1 T3_DIRECT_MCP_ENABLE_EXEC=1 vp run dev
```

Windows PowerShell:
```powershell
$env:T3_DIRECT_MCP_ENABLE_WRITE="1"
$env:T3_DIRECT_MCP_ENABLE_EXEC="1"
vp run dev
```

**Caution:** package.json scripts can execute arbitrary code. Use a low-privilege user/container and a disposable project for early testing; this prototype has not had a security audit. Prefer to enable writes first and leave exec off until later.

## 7. Remote use / connecting ChatGPT

T3 Code documents **T3 Connect** and `/mcp` OAuth for outside agents: https://github.com/pingdotgg/t3code/blob/main/docs/user/outside-agents.md. For a hosted ChatGPT app, use a reachable HTTPS endpoint, not a local `localhost` URL. An unmodified global `t3 connect` installation will not run our patched dev server automatically.

Alternatively, **OpenAI Secure MCP Tunnel** can forward a private MCP server to supported OpenAI products without opening an inbound port: https://developers.openai.com/api/docs/guides/secure-mcp-tunnels . It requires a Platform tunnel and API credential and is independently subject to the ChatGPT workspace custom-MCP access rules. Verify how OAuth metadata and the authorization callback are reachable through your chosen tunnel; the tunnel does not automatically host an otherwise private OAuth authorization server.

In an eligible ChatGPT workspace, create a custom MCP app in ChatGPT Plugins, supply the HTTPS endpoint (or select a configured Secure MCP Tunnel), set OAuth where required, approve the sign-in, and review tool permissions. See https://developers.openai.com/api/docs/guides/custom-mcp-server.

## 8. Verify end-to-end

Start with a disposable project and ask the MCP client to list a file, read it, make a small change with `expectedSha256`, run an allowed test script, and check the diff. Confirm each tool result yourself before granting access to real codebases.

Never configure `T3_DIRECT_MCP_ENABLE_WRITE=1` or `T3_DIRECT_MCP_ENABLE_EXEC=1` on a publicly exposed, unaudited server.

## Next engineering work

- Fix any upstream T3 compatibility/type-check failures.
- Add per-project allowlists, real approvals, rate limits, structured audit logs, explicit process cancellation, and hardening against hard links/symlink races/Windows junctions.
- Test authentication and permission enforcement under concurrent requests.
- Package a customized T3 server before treating it as a daily driver.
