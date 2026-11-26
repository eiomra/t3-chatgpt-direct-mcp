# Repository setup and next steps

## GitHub repository

This overlay is tracked at the private repository `eiomra/t3-chatgpt-direct-mcp`. The repository contains an integration prototype, not a complete fork of T3 Code. Avoid uploading local configuration files, credentials, or environment secrets.

## Local upstream integration

The upstream project is https://github.com/pingdotgg/t3code. The patch targets the server under `apps/server/src/mcp`. It does not bundle third-party upstream source. Retain their MIT LICENSE and copyright if distributing a fork.

1. Clone a pinned T3 Code revision using Git on your machine.
2. Use `start.ps1` to synchronize the developer toolkit and native bridge.
3. Enable direct native tools with `-EnableAgentTools`, and general commands separately with `-EnableShell`; restart the backend when permissions change.
4. Run upstream type checking, tests and MCP tool-invocation integration tests.
5. Restrict T3 to selected registered projects. Start with read-only authentication.
6. Review and enable `T3_DIRECT_MCP_ENABLE_WRITE=1` for direct file writes and `T3_DIRECT_MCP_ENABLE_EXEC=1` for the four package scripts. Native tools and general commands use the separate `AGENT_TOOLS` and `SHELL` opt-ins.
7. Test OAuth client access over T3 Connect before trying to use ChatGPT. Custom MCP write support is gated by ChatGPT workspace/product availability.

## Security work required before real development use

- Sandboxed OS account/container, per-project permission grants, command-approval UI, secrets filtering.
- Robust child-process group cancellation and Windows support.
- Mandatory audit logs, rate limits, idempotency on write tool calls, concurrent write serialization.
- End-to-end testing of T3's OAuth access limits and HTTP routing.
