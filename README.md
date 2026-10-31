# ChatGPT Direct Developer MCP — T3 Code Overlay

> **Status: pre-integration prototype.** This is an overlay intended for a private T3 Code checkout, **not** a complete T3 Code distribution and **not** a verified working ChatGPT app. Workspace unit tests pass locally; the overlay has NOT been compiled against the full upstream T3 Code repository or security audited.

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
ChatGPT model → OAuth/HTTPS MCP → T3 Code MCP server → restricted project files / Git / package scripts
```

## Included tools

- `dev_list_files` — list one directory in a registered project.
- `dev_read_file` — read UTF-8 text file ≤128 KiB, returns SHA-256.
- `dev_write_file` — create/replace text file ≤128 KiB using an expected SHA-256 (must opt in).
- `dev_run_script` — run only `test`, `build`, `lint`, `typecheck` from package.json (must opt in).
- `dev_git_diff` — read a capped local Git diff.
- `dev_git_status` — inspect Git changes.

The existing T3 `t3_project_list` / `t3_project_read` tools can discover projects. These tools do not launch agent threads.

## Architecture and integration

1. Clone upstream [T3 Code](https://github.com/pingdotgg/t3code) to a private local checkout; preserve the upstream MIT license and copyright notice.
2. Copy `overlay/apps/server/src/mcp/toolkits/developer/` into `apps/server/src/mcp/toolkits/developer/` in that checkout.
3. Follow `registration.txt` in that folder to register the toolkit in `McpHttpServer.ts`.
4. Build and test **against that exact upstream revision**. Resolve any API/type changes before enabling the tools.
5. Start with read-only OAuth access. To enable writes, explicitly set `T3_DIRECT_MCP_ENABLE_WRITE=1` on the server and approve full-access MCP client access. To enable project scripts, separately set `T3_DIRECT_MCP_ENABLE_EXEC=1`.
6. Configure T3 Connect and your ChatGPT custom MCP app if your ChatGPT workspace supports custom write-capable MCP apps. The MCP endpoint is `/mcp` and uses OAuth.

## Security boundaries

- All filesystem paths must be relative to a T3-registered project's workspace root.
- `..`, absolute paths, symlinks, secret file patterns, `.git`, `.ssh`, `node_modules`, generated output folders are denied by direct file tools.
- Writes require an explicit server opt-in and T3 MCP full-access authorization, plus a file hash precondition.
- No arbitrary `cmd` or `sh` execution is provided. Running package.json scripts can still execute arbitrary code **with the server account's privileges**; restrict to trusted repos and isolate the process using a low-privilege OS user/container.
- Tool output is capped. There is no automatic secret redaction of source files or Git diff; do not register projects containing secrets you are unwilling to expose to the chosen MCP client.
- Hard links, concurrent filesystem mutations, Windows junctions, malicious Git configs, child process cleanup, and runtime sandboxing need further hardening before production use.
- This patch is experimental. Do not expose a workstation directly over unauthenticated HTTP.

## Local tests

On Node.js 22+:

```bash
npm test
```

These test the workspace helper, not an end-to-end ChatGPT MCP connection.

## What still needs completing

- Compile/typecheck against the pinned T3 Code revision; test OAuth scopes and router registration.
- Add full end-to-end integration tests, per-project allowlisting and approval UI for risky scripts.
- Add robust process cancellation and OS sandboxing, Git diff secret filtering, audit logs and Windows coverage.
- Add backpressure and predictable tool-response sizes for long ChatGPT sessions.

## Upstream attribution

Designed as an overlay for [T3 Code](https://github.com/pingdotgg/t3code) (MIT license, copyright © 2026 T3 Tools Inc.). This package does not bundle upstream source; carry their LICENSE file in any derived distribution.
