# ChatGPT Direct Developer MCP — T3 Code Overlay

> **Status: development overlay.** This extends a local T3 Code checkout with direct MCP execution and a bridge to its native tools. It is not a complete T3 distribution or a security-audited release. Local tests do not establish a working remote ChatGPT OAuth connection.

## macOS startup

Keep the whole overlay repository together, including `scripts/` and `overlay/`. From its folder in Terminal, run:

```bash
bash start-macos.sh --agent-mode
```

For an existing T3 checkout, add `--t3-path "$HOME/path/to/t3code"`. Otherwise the launcher reuses a sibling `t3code` folder or clones T3 from GitHub. It installs missing Vite+ using the official installer, installs missing Git/ngrok through Homebrew when available, applies the same legacy/current source adapters as Windows, installs dependencies, and typechecks before starting services. If Homebrew is absent and Git or ngrok is missing, it prints the installation step to complete first. Apple Command Line Tools must be installed for Git/native dependencies; run `xcode-select --install` if prompted. New ngrok accounts need their own authtoken, which the launcher asks for without echoing it.

The Mac launcher uses Node.js through Vite+; PowerShell and Python are not required. It runs the backend, web frontend and optional ngrok tunnel under one Terminal. Keep it open. Ctrl+C stops only process groups created by that launch; healthy existing services are reused.

After the first setup, run `bash start-macos.sh` to reuse saved permissions, or make the Finder entry executable and double-click it:

```bash
chmod +x start.command start-macos.sh
./start.command
```

`--agent-mode` enables writes, scripts, direct native tools and shell execution; `--read-only` revokes all four. Individual enable/disable switches, `--watch-server`, `--stable-server`, `--startup-timeout 600`, `--ngrok-url https://your-domain.ngrok.app`, and `--tunnel none` are available. The default service ports are backend 13773 and frontend 5733. Startup waits up to five minutes per service, including cold starts. Source/dependency changes require stopping the affected running services first. Neither repository is automatically pulled or merged on later starts.

Mac preferences live in `~/Library/Application Support/T3DirectMCP/macos-settings.json`. The launcher uses its own `t3-data/userdata` directory under that installation root, separate from an existing T3 desktop installation. Register your local projects in that server after browser pairing. `--install-root '/another/path'` relocates the preferences and data together; use the same option on subsequent commands.

To get a fresh ChatGPT sign-in code, open another Terminal in the overlay folder while it is running:

```bash
bash start-macos.sh --pair
```

This targets the Mac launcher's exact data directory. Paste the printed `Token:` into the ChatGPT OAuth approval page and choose Full access. Use the complete printed HTTPS Server URL ending in **`/mcp`**, not the bare ngrok domain. The ngrok MCP URL is also saved in `ChatGPT-MCP-URL.txt` under the installation root. Public OAuth discovery is checked without ngrok bypass headers; a warning means remote OAuth still needs attention.

Read-only source check, without installing packages or starting services (an existing Node.js/Vite+ runtime is required):

```bash
bash start-macos.sh --check-compatibility --t3-path '/path/to/t3code'
```

The portable installer has regression tests for both supported T3 layouts, source rollback, permissions, dependency caches and cold starts. `validate-macos.yml` also defines a native macOS startup/proxy/shutdown smoke using disposable state. Native Mac startup has not been executed on the Windows development machine; the workflow must run on macOS before treating it as a verified Mac release. Browser/device availability still depends on T3's host and project settings.

## T3 version compatibility

The installer detects T3's MCP layout instead of requiring one exact source string or version number. It supports the legacy transport used by T3 0.1.5 (`80a2351fcb`) and the registration-scoped transport in T3 0.1.11 (`ca81b7b97a`). Native tool visibility, SDK errors, strict arguments, Effect configuration and session IDs are adapted at the bridge boundary. Upstream permissions and feature settings still apply.

Check an existing checkout without installing software, changing source, or starting services:

```powershell
.\start.ps1 -CheckCompatibility
```

Supply `-T3Path 'C:\path\to\t3code'` to check another checkout. This is a source preflight; it does not replace compilation or runtime tests. The normal launcher prepares the whole patch before writing, rejects unknown layouts without partially patching T3, and avoids rewriting unchanged files. Dependency and typecheck caches are invalidated when the checkout, upstream revision or dependency inputs change. The stable server toggle supports both the old watch command and the newer `scripts/dev.ts` launcher.

After updating T3 from GitHub, stop its services and run this overlay's `start.ps1` again. Keep local overlay modifications backed up before a Git update; the launcher does not merge Git branches or silently update either repository. The compatibility workflow checks the legacy revision and upstream `main` when overlay code changes, and can be run manually after T3 changes. Future internal API changes may need another adapter update; compatibility with every past or future version cannot be guaranteed. New tools remain discoverable but require direct-execution policy review.

## First startup on a fresh computer

The first backend start can take several minutes. The launcher waits up to five minutes for both the backend and frontend, and continues as soon as each responds. Increase this with `./start.ps1 -StartupTimeoutSeconds 600` if needed. If a previous launcher stopped waiting while its server later reached `Listening`, rerun `start.ps1`; it reuses the healthy server and continues starting the remaining services.

TypeScript lines marked `suggestion` are informational; compilation errors still stop setup. A missing Rust resource monitor disables process telemetry, and a failed Claude CLI probe concerns that provider. Neither is required for direct MCP file, terminal or browser tools. Complete the browser pairing URL from the server window once the frontend on port 5733 is ready, then complete the MCP OAuth approval.

## Use T3 as ChatGPT's coding-agent workspace

### Direct task execution is the default in agent mode

The current ChatGPT model is the executor for research, browsing, file management and coding. A configured Codex/Claude provider is not required. Start with `dev_agent_start({projectId, goal})`, then keep using terminal, file and browser tools until the deliverable is saved and verified. A new workspace or a `Starting` thread is not completed work, and checkpoints do not keep a model running after the chat turn ends.

For cached catalogs, `t3_thread_launch({projectId, title, message})` now creates that direct workspace when agent tools are enabled: omit `modelSelection`. Explicit `mcp-direct` / `external-mcp` selection and `options.direct` remain compatible. Native agents already inside T3 threads, and servers with direct agent tools disabled, retain their native launch behavior.

An outside client naming a separate provider must now set `modelSelection.options.allowProviderLaunch=true`. Use that option only when the user explicitly requests another provider agent; it is removed before forwarding to the provider. Requests to “use T3 agent tools” or “continue working” should use the current chat's direct tool loop.

After updating the overlay, stop and restart its services with `start.ps1 -AgentMode` on Windows or `bash start-macos.sh --agent-mode` on Mac, then refresh the ChatGPT app's tools/instructions. For an existing research task, ask: **“Use the T3 direct tools yourself. Resume from the saved files/checkpoint, verify sources, and progressively write the requested results. Continue until the deliverable is complete or report a concrete blocker. Do not launch another model.”** Preserve the task's original constraints, including any restriction against submitting applications or contacting people.

### ChatGPT as the coordinator and worker provider

In agent mode, `orchestrator_capabilities`, `dev_capabilities` and `dev_agent_start` identify the current connected model as provider `mcp-direct` / model `external-mcp`. ChatGPT supplies the reasoning and tool loop. This provider supports a durable **client-driven worker queue**, separate from native background provider runs. It does not need a Codex or Claude login.

1. Start `dev_agent_start({projectId, goal})` and keep its `sessionId`.
2. Call `dev_agent_workers({sessionId, action:"plan", constraints:["Do not submit applications"], plan:["Verify sources", "Review results"], workers:[{id:"search", question:"Find and verify eligible listings"}, {id:"review", question:"Cross-check saved evidence", dependsOn:["search"]}]})`.
3. Call `action:"next"`. The returned worker question, goal, constraints and dependency results are the model's next work request. Perform the actual browser/file/terminal work and progressively save findings.
4. Call `action:"report"` with `workerId`, `claimId`, queue `expectedRevision`, `status:"completed"`, `result`, `evidence` and saved `artifacts`. Use `blocked` for a concrete blocker or question; other ready workers remain usable. Retry a blocked worker by reporting `status:"queued"` with its current claim and revision.
5. Repeat next/work/report, then synthesize and verify the final deliverable. Queue and agent checkpoint revisions are separate. The checkpoint rejects completion while worker questions remain unfinished.

`action:"status"` returns a compact queue; include `workerId` to read that worker's full question/result. Claims and results survive server restarts. Repeated next calls resume the existing claim; use `workerId` to select a different ready question. A plan can append new worker IDs with its current `expectedRevision`, retaining the original goal/constraints. `action:"cancel"` cancels one worker or the queue and requires its current revision. Stop any commands or tabs separately. Up to 64 workers and dependency ordering are supported. Work records stay under T3's state directory, outside the project files.

These are distinct saved work requests executed by the connected model in its current conversation. They are **not isolated model sessions, automatically running parallel agents, or a native T3 provider adapter**. Creating questions does not execute them. The queue does not send a new ChatGPT message or keep the model alive after a chat turn ends; server-initiated generation needs an actually supported model channel and adapter. Existing native providers and `delegate_task` retain their independent-run workflow. If that delegation is unavailable, ChatGPT should continue its own worker loop rather than stop.

After restarting the updated overlay and refreshing ChatGPT's tools, ask: **"Act as the connected model provider and coordinator. Create a plan and worker questions with dev_agent_workers, execute them yourself with T3 tools, report verified results, and continue until the final deliverable is saved. Preserve the original task restrictions."** Cached catalogs can call `dev_agent_workers` through the existing `t3_thread_launch` `options.direct` route.

### Continue after each worker report

`report` now atomically claims the next ready question unless `autoAdvance:false` is supplied. The response keeps the reported `worker` for compatibility and adds `continuation`: `execute` carries the next question, dependencies and `reportAfterWork` arguments; `claim` carries `claimCall` when work is ready but not claimed; `synthesize` means combine and verify the final deliverable; `resolve-blocker` means no question can progress. Keep the queue revision from the latest response. Repeating an identical report does not claim another worker or overwrite newer progress. A blocked/failed question hands off independent ready work; unresolved dependencies remain blocked.

During task execution, ChatGPT should follow these handoffs instead of ending after an assignment table or a single result. Absence of independent parallel models does not prevent the current model from doing the remaining questions. Existing saved queues need no migration: resume with status/next. This supplies the next work request in the tool result; it cannot force ChatGPT to keep its turn open or start another turn. The user can request a pause or status-only response at any point.

### Model transport is separate from tool transport

Client identity and negotiated capabilities are read from both legacy sessions and newer request-scoped transports. The cached-tool shim supports an initialized MCP `2025-06-18` request without changing its negotiated capabilities. For other request-scoped protocol versions, refresh the catalog and use dedicated tools; the shim rejects rather than inventing a different protocol or reverse model channel.

`dev_capabilities` reports `modelTransport` from the connected client's negotiated MCP capabilities. An HTTP/SSE connection and a working terminal/browser do not establish that T3 can request model generations. If `sampling` is false, the connection has not advertised `sampling/createMessage`, and the server must not attempt reverse model requests. If it is true, an actual round-trip and a native T3 provider adapter are still needed. The existing direct workspace is not such a provider adapter; its progress checkpoints do not create native T3 runs.


Start with `./start.ps1 -AgentMode` (stop the backend before updating). This selects the existing write, script, native-tool and shell opt-ins; first-time execution confirmations still apply. Browser and device access retain T3's project settings. The server sends default agent guidance in the MCP initialize response, offers the `t3-coding-agent` MCP prompt, and returns the full operating prompt from `dev_agent_start`. Clients choose whether to display or use MCP prompts; the tool result also carries the instructions.

Ask ChatGPT: **Use T3 as my coding agent. Start an agent workspace for this project, inspect the repository, implement the change, run checks, review the diff and verify the page in the browser when relevant.**

Call `dev_agent_start({projectId,goal})`. Keep its `sessionId` and checkpoint revision. Resume with `dev_agent_start({projectId,sessionId})`; inspect progress with `dev_agent_status`, then save `status`, `summary` and `plan` through `dev_agent_update` with `expectedRevision`. Checkpoints survive server restarts and concurrent updates reject stale revisions. They record the external model's progress; they do not create native provider turns or keep a model running after ChatGPT stops.

- Source: `dev_search`, `dev_read_file`, `dev_patch_file` (unique match plus SHA-256), `dev_write_file`, `dev_git_status`, `dev_git_diff`. Pass `sessionId` to operate in a direct session's current worktree.
- Commands: `dev_command` and `dev_command_control` for asynchronous commands with explicit exit codes, incremental output, stdin and cancellation.
- Interactive terminal: `dev_terminal({sessionId,terminalId:"shell",action:"open"})` uses T3's existing persistent PTY. `input` sends literal `text` (include `\r` to submit), `read` returns a bounded history snapshot, `resize` sets `cols`/`rows`, and `close` shuts it down. Shell state persists until close/server shutdown; terminal history is managed by T3. Read and close remain available after shell execution is revoked, while OAuth ownership still applies. A PTY's exit code is the shell's exit code; use the command tools to establish individual command success.
- Browser: native `preview_*` tools work after workspace selection, including server-side tabs. Keep the returned tab ID and respect control ownership. Devices use their host requirements and the bound CLI returned by `device_open`.
- Other features: discover installed tools with `dev_tool_list(name)` and invoke native tools or `dev_tool_call`. Provider-required operations retain their native provider requirements. OS desktop control is not supplied by a browser session.

### Older cached connector catalogs

Refresh/reconnect the connector to obtain the new tools. While its old catalog is cached, `t3_thread_launch` supports a compatible entry point without another model:

```json
{"projectId":"PROJECT_ID","title":"Coding agent","message":"Implement the requested change and verify it","modelSelection":{"instanceId":"mcp-direct","model":"external-mcp"}}
```

The response returns the same agent instructions, effective permissions, session ID and checkpoint. Missing direct tools can be called through the existing `modelSelection.options` field:

```json
{"projectId":"PROJECT_ID","title":"Agent command","modelSelection":{"instanceId":"mcp-direct","model":"external-mcp","options":{"sessionId":"SESSION_ID","direct":{"tool":"dev_command","arguments":{"command":"git status --short"}}}}}
```

Use this route for `dev_command_control`, `dev_terminal`, checkpoint and source tools as well. Supply their normal arguments; project/session IDs are pinned to the selected workspace. Native browser tools remain callable by their own names. The compatibility entry point does not bypass OAuth, execution opt-ins, ownership or provider guards. Command launches are not idempotent: after a lost response, inspect state before rerunning work.

## Full native T3 tool access from MCP

The controlling MCP client can discover the entire installed T3 tool catalog and execute native operations without starting a Codex, Claude or other provider turn. This includes browser automation and screenshots, recordings, preview tabs, HTML previews, device discovery/control, attachments, project management, thread management, worktrees and pull-request operations. Existing T3 services enforce their own feature settings, host availability, ownership and credentials. New upstream tools appear in discovery but require policy review before direct execution.

Enable the native bridge and general commands after stopping the backend:

```powershell
.\start.ps1 -EnableAgentTools -EnableShell
```

The launcher confirms and saves these separate opt-ins. `-DisableAgentTools` and `-DisableShell` revoke them; `-ReadOnly` revokes every opt-in. Existing write/script settings do not automatically enable either new permission. Restart the backend after changing permissions, then refresh the MCP client's tool list. For manual starts, set `T3_DIRECT_MCP_ENABLE_AGENT_TOOLS=1` and/or `T3_DIRECT_MCP_ENABLE_SHELL=1`. Both require full-access OAuth; native direct sessions also reject plan mode, narrowed modes and peer-link credentials.

1. Call `dev_capabilities` and select a registered project.
2. Call `dev_tool_list` to discover tools. `dev_tool_list({name:"preview_open"})` returns its exact input schema.
3. Call `dev_session({projectId:"..."})`. This creates and selects a provider-free workspace for your OAuth authorization. Keep the returned `sessionId`.
4. Call `preview_open({url:"https://example.com"})` directly. Browser, preview, HTML, device, and worktree tools use the selected workspace. Pass `directSessionId` to target a specific workspace across concurrent chats or after a backend restart. `dev_tool_call` remains available with its explicit `sessionId` and preserves native MCP images and errors.

If the connector still lists 72 tools, select the workspace through its existing `t3_thread_launch` tool. Supply `projectId`, `title`, and `modelSelection: {instanceId:"mcp-direct",model:"external-mcp"}`. Omit `message` and other launch options. The returned `threadId` is a direct session, and subsequent native calls use it. Supply the same `clientRequestId` when retrying a launch to reuse that workspace.

Sessions belong to the OAuth authorization that created them. Reauthorizing the connector needs a new session. T3 browser profiles retain their normal login behavior and native tab ownership. Browser access and device access must also be enabled in T3's effective project settings. Devices still require a supported host; this does not add iOS simulators to Windows. Native `html_render` returns a T3 attachment reference; outside clients do not inherit T3's inline viewer.

`dev_command` starts an asynchronous PowerShell command on Windows or `sh` command elsewhere, rooted in the registered project. `dev_command_control` supports `read`, `wait`, `input` and `stop`; `wait` waits up to 30 seconds. Output is a bounded 24 Ki-character tail with incremental offsets, and commands expire after a configurable timeout (2 minutes by default, at most 1 hour). Input uses pipes, not a PTY. Shell access has the OS user's privileges and can access paths outside the project; the starting-directory check is not a sandbox.

Every native tool is discoverable. To use `delegate_task`, `task_status`, `task_cancel`, `create_threads`, `t3_background_wait`, or `request_secret` from an external client, call it by name with `providerThreadId` for an active top-level T3 thread. These calls retain the selected thread's runtime mode, provider requirements, and approvals. Use `t3_thread_launch` or `t3_thread_send` when you intend to start a provider turn. A provider-free workspace supports worktree handoff without a continuation prompt, disabled schedules, thread forks and transfer status, and inspection of pending requests and queues. Provider work and future provider wakeups use the native tool names.

For a connector whose cached schema omits `providerThreadId`, start a provider turn with `t3_thread_launch` from that connector. Native provider tools can use the most recent local provider run launched by that OAuth authorization while the same run remains active. Explicit IDs take precedence when available.

## One-command Windows installation

The supported entry point is now **in this repository**: [`bootstrap.ps1`](bootstrap.ps1) downloads the overlay to `%LOCALAPPDATA%\T3DirectMCP`; [`start.ps1`](start.ps1) installs and starts the local services.

**After this repository (or an equivalent release) is made publicly downloadable**, run **one PowerShell command** on a new Windows computer:

```powershell
irm https://raw.githubusercontent.com/eiomra/t3-chatgpt-direct-mcp/main/bootstrap.ps1 | iex
```

Use the same command on subsequent launches. It reuses the installed files and processes. Always inspect remote PowerShell scripts before executing them, especially on business workstations. **The repository is currently private**, so the public command is not yet usable by unauthenticated Business users; publishing a verified release or changing repository visibility is a separate owner decision.

For the existing developer checkout (private repo), first pull the latest overlay and run its script:

```powershell
git -C "$HOME\Desktop\projects\t3-mcp-overlay" pull; & "$HOME\Desktop\projects\t3-mcp-overlay\start.ps1"
```

The launcher detects the sibling `t3code` checkout when present. It installs missing Git/Vite+/ngrok tools when supported by winget, syncs the developer toolkit, patches T3's MCP registration and IPv4 Vite proxy, installs dependencies, typechecks, and starts the backend/web/ngrok in separate windows. On a new ngrok account it prompts for the ngrok auth token (never paste this token into chat). Then the user must complete T3 pairing, register their local project and approve OAuth in ChatGPT Business. These account authorizations cannot safely be bypassed.

### Windows Vite+ dependency installation (`vp` not found in pnpm `prepare`)

The installer handles a Windows PATH mismatch where `vp i` starts correctly from PowerShell, but pnpm's CMD lifecycle script fails with:

`'vp' is not recognized as an internal or external command` (during `vp config --no-agent`).

It now refreshes PATH without repeatedly duplicating machine/user directories and creates a local `node_modules\.bin\vp.cmd` launcher plus a persistent `%LOCALAPPDATA%\T3DirectMCP\bin\vp.cmd` fallback pointing to the installed Vite+ executable. It checks that `cmd.exe` can run `vp --version` before `vp i`, and leaves dependency-install scripts enabled (no `--ignore-scripts` bypass).

A failed install does not create the `dependencies-installed.txt` success marker. Re-run the **same installer command** after pulling the latest overlay to retry. First-run write and script choices may be requested again if the previous run failed before settings were saved. For diagnostics:

```powershell
Get-Command vp -All
cmd.exe /d /c "where vp"
cmd.exe /d /c "vp --version"
```

The repository also includes `tests/windows-launcher-vp-path.ps1`, a Windows regression test for CMD lookup, persistent shims, and repeated PATH initialization.

On first run it **asks whether to allow file writes** (default: no) and, if writes are allowed, whether to enable project-script execution (default: no). The installer saves permissions for the next launch. You can explicitly enable both in the launcher:

```powershell
& .\start.ps1 -EnableWrite -EnableScripts
```

You must type `ENABLE SCRIPTS` to confirm first-time execution. To turn off the ability to execute project scripts, run `start.ps1 -DisableScripts`; to revoke both write and execution permissions, run `start.ps1 -ReadOnly`. **Stop the running Node backend first whenever permissions change**—environment variables cannot be applied retroactively to a running server. The launcher detects this and refuses an unsafe stale process. ChatGPT must additionally be authorized for **Full access** through T3 OAuth.

The installer **also persists both flags into T3 Code's own gitignored `.env.local` file** as a marked, managed block. T3's `scripts/dev-runner.ts` already loads `.env.local` before launching Node, so it doesn't matter whether the server is started from PowerShell, CMD, Windows Terminal or a terminal inside an IDE. For example, after running the installer with both flags enabled:

```powershell
cd C:\path\to\t3code
vp run dev:server
```

The Node server will inherit `T3_DIRECT_MCP_ENABLE_WRITE=1` and `T3_DIRECT_MCP_ENABLE_EXEC=1` without manually setting `$env:` in that terminal. The installer additionally exports both variables inside the dedicated server launcher process to ensure its own launches use the saved permissions. **Explicit environment variables already defined in a shell override `.env.local`**; clear stale overrides before directly invoking `vp run dev:server`. If the user revokes permissions via `-ReadOnly` or `-DisableScripts`, the installer updates the managed values to `0`, but the running Node server must still be restarted.

The launcher copies and synchronizes the developer toolkit folder, inserts missing `DeveloperToolkit`/`DeveloperHandlers` imports independently, registers its layer and ensures inclusion in `layerTools`. **Unchanged toolkit files are no longer rewritten** on repeat runs, avoiding unnecessary restart events. Existing unrelated `.env.local` entries are preserved; the installer makes a one-time backup before editing an existing env file.

### Connection stability: backend runs without Node watch by default

**Important:** Upstream T3's `vp run dev:server` uses `node --watch --watch-path=src --watch-path=../../packages ... src/bin.ts`. Every watch-triggered restart can interrupt active remote MCP requests. The installer therefore changes **only the installed T3 checkout's** `apps/server/package.json` dev script to `node src/bin.ts`. The usual `vp run dev:server` command still works, with all server environment variables inherited as before, but edits to T3 backend code require a **manual server restart**. The launcher backs up the original package file, refuses unfamiliar upstream dev-script changes and won't modify the backend while it is running.

To explicitly re-enable upstream development hot reload:

```powershell
& .\start.ps1 -WatchServer
```

To return to a stable backend:

```powershell
& .\start.ps1 -StableServer
```

**Stop the existing Node backend before toggling either mode.** Stable mode is the default for new installs, and the selected mode is remembered across launches. This mitigates **watcher-triggered** disconnects; it does not guarantee connectivity through other layers such as ngrok, OAuth sessions, network conditions or ChatGPT's MCP connector. The Windows CI workflow includes a reversible/idempotent script-patch test.



### ngrok: persistent address, no repeated ChatGPT setup

An authenticated **free ngrok account already has a persistent dev domain**. Running `ngrok http 5733` automatically reuses it on subsequent launches (see [ngrok Free plan docs](https://ngrok.com/docs/pricing-limits/free-plan-limits)). The launcher discovers this URL, adds its hostname to Vite's host allowlist, verifies the public OAuth metadata and saves the MCP URL to `%LOCALAPPDATA%\T3DirectMCP\ChatGPT-MCP-URL.txt` while copying it to the clipboard.

For a specific ngrok reserved/custom URL (available on qualifying paid plans), supply an explicit origin once:

```powershell
& .\start.ps1 -NgrokUrl 'https://your-domain.ngrok.app'
```

That URL is remembered for later runs. If the hostname unexpectedly changes, the launcher warns that you may need to update ChatGPT and requires the frontend to be restarted before accepting the new host. If you use a different ngrok account, its assigned free dev domain will also be different.

### Public OAuth discovery warning after successful startup

A working backend and Vite frontend are not enough to prove the external ChatGPT OAuth flow. The launcher validates both public discovery endpoints:

```text
https://YOUR-NGROK-DOMAIN/.well-known/oauth-protected-resource/mcp
https://YOUR-NGROK-DOMAIN/.well-known/oauth-authorization-server
```

For the first response, `resource` must be the public `https://.../mcp` URL. The second response must advertise the public HTTPS `issuer` and OAuth endpoints. A previous launcher accessed `$metadata.resource` unconditionally, causing a misleading PowerShell StrictMode error when ngrok or Vite returned HTML rather than the expected JSON.

The updated launcher checks `Content-Type`, reports a short response preview for unexpected HTML, checks the required metadata fields and tries a **diagnostic-only** fallback with the `ngrok-skip-browser-warning` header. A fallback-only success **does not** establish that ordinary browsers or ChatGPT OAuth approval work; it shows the normal request may be blocked by ngrok's browser warning.

Use the following commands without any special ngrok bypass headers to verify the real public response:

```powershell
curl.exe -i https://YOUR-NGROK-DOMAIN/.well-known/oauth-protected-resource/mcp
curl.exe -i https://YOUR-NGROK-DOMAIN/.well-known/oauth-authorization-server
```

Both must return HTTP 200 with JSON advertising the **public** HTTPS origin. If you receive HTML, check whether it's the ngrok browser warning page or the Vite SPA fallback before reconnecting ChatGPT. The fix is in `start.ps1` and includes an offline PowerShell regression test in `tests/windows-launcher-oauth.ps1`.


**Security:** npm scripts can execute arbitrary code with the Windows user's privileges, even when ChatGPT invokes them remotely. Do not enable execution for untrusted projects or deploy this as a public production service without sandboxing, project allowlists, security review and audit logging. Each business installs its own T3 server and connects to its own registered local projects.

OpenAI Secure MCP Tunnel is an alternative private transport, but it is not yet integrated and verified with T3's browser-based OAuth approval page in this launcher. This remains a development installer, not a signed distribution-ready desktop app.

## Goal

Use normal ChatGPT as the only model. The T3 Code MCP endpoint is an authenticated tool server on the laptop. It does not launch Codex/Claude/OpenCode for development tasks.

```
MCP client model → OAuth/HTTPS MCP → T3 services / browser / devices / workspaces / files / commands
```

## Included tools

- `dev_list_files` — list one directory in a registered project.
- `dev_read_file` — read UTF-8 text file ≤128 KiB, returns SHA-256.
- `dev_write_file` — create/replace text file ≤128 KiB using an expected SHA-256 (must opt in).
- `dev_run_script` — run only `test`, `build`, `lint`, `typecheck` from package.json (must opt in).
- `dev_git_diff` — read a capped local Git diff.
- `dev_git_status` — inspect Git changes.
- `dev_capabilities` — report direct execution permissions.
- `dev_tool_list` — discover all installed native tool schemas and direct-mode support.
- `dev_session` — create a provider-free workspace context.
- `dev_tool_call` — execute a native T3 tool and preserve its MCP response.
- `dev_command` / `dev_command_control` — start, inspect, wait, feed and cancel shell commands.

The existing T3 `t3_project_list` / `t3_project_read` tools can discover projects. These tools do not launch agent threads.

## Architecture and integration

1. Clone upstream [T3 Code](https://github.com/pingdotgg/t3code) to a private local checkout; preserve the upstream MIT license and copyright notice.
2. Run `start.ps1 -T3Path 'C:\path\to\t3code'` to synchronize the toolkit and install the native bridge.
3. The installer registers both toolkits and adds a narrowly scoped direct-caller exception; provider credentials retain their original liveness checks. The registration fragment is maintained in `direct-registration.txt`.
4. Build and test **against that exact upstream revision**. Resolve any API/type changes before enabling the tools.
5. Start with read-only OAuth access. To enable writes, explicitly set `T3_DIRECT_MCP_ENABLE_WRITE=1` on the server and approve full-access MCP client access. To enable project scripts, separately set `T3_DIRECT_MCP_ENABLE_EXEC=1`.
6. Configure T3 Connect and your ChatGPT custom MCP app if your ChatGPT workspace supports custom write-capable MCP apps. The MCP endpoint is `/mcp` and uses OAuth.

## Security boundaries

- Direct file-tool paths must be relative to a T3-registered project's workspace root.
- `..`, absolute paths, symlinks, secret file patterns, `.git`, `.ssh`, `node_modules`, generated output folders are denied by direct file tools. Native T3 tools retain their own path policies; general shell execution has the OS user's access.
- Writes require an explicit server opt-in and T3 MCP full-access authorization, plus a file hash precondition.
- Arbitrary shell execution is available only through the separate shell opt-in and full-access OAuth. Native direct tools also have their own broad opt-in. Both have the server account's privileges; restrict to trusted clients and workspaces.
- Tool output is capped. There is no automatic secret redaction of source files or Git diff; do not register projects containing secrets you are unwilling to expose to the chosen MCP client.
- Hard links, concurrent filesystem mutations, Windows junctions, malicious Git configs, child process cleanup, and runtime sandboxing need further hardening before production use.
- This patch is experimental. Do not expose a workstation directly over unauthenticated HTTP.

## Local tests

On Node.js 22+:

```bash
npm test
```

These test the workspace, process lifecycle and direct-mode policy helpers. After installing into T3, run the focused integration tests:

```powershell
vp test run apps/server/src/mcp/toolkits/developer/DirectBridge.test.ts apps/server/src/mcp/McpToolAccess.test.ts apps/server/src/mcp/threadAccess.test.ts
vp run --filter t3 typecheck
```

The integration tests exercise production MCP registration, provider-free sessions, native browser calls, image passthrough, OAuth limits and session ownership. They use a simulated browser host; they do not establish an end-to-end remote ChatGPT connection or validate a physical device.

## What still needs completing

- Revalidate against each upstream revision and test the real remote OAuth connection.
- Add full end-to-end integration tests, per-project allowlisting and approval UI for risky scripts.
- Add robust process cancellation and OS sandboxing, Git diff secret filtering, audit logs and Windows coverage.
- Add backpressure and predictable tool-response sizes for long ChatGPT sessions.

## Upstream attribution

Designed as an overlay for [T3 Code](https://github.com/pingdotgg/t3code) (MIT license, copyright © 2026 T3 Tools Inc.). This package does not bundle upstream source; carry their LICENSE file in any derived distribution.
