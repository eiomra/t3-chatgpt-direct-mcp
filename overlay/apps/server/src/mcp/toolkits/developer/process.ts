/** Restricted diagnostics. There is deliberately no arbitrary shell tool. */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node process helper; migrate to Effect later.
import { spawn } from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node process helper; migrate to Effect later.
import * as fs from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node process helper; migrate to Effect later.
import * as path from "node:path";
import { safeWorkspacePath, WorkspaceError } from "./workspace.ts";

const MAX_OUTPUT = 24 * 1024;
const SCRIPT_NAMES = ["test", "build", "lint", "typecheck"] as const;
export type ScriptName = (typeof SCRIPT_NAMES)[number];

function execute(bin: string, args: string[], cwd: string, timeoutMs = 90_000): Promise<{
  exitCode: number | null; output: string; truncated: boolean; timedOut: boolean;
}> {
  return new Promise((resolve, reject) => {
    let output = "";
    let truncated = false;
    let timedOut = false;
    const subprocess = spawn(bin, args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        CI: "1",
        NO_COLOR: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    let settled = false;
    const append = (chunk: Buffer) => {
      if (output.length >= MAX_OUTPUT) { truncated = true; return; }
      const text = chunk.toString("utf8");
      if (output.length + text.length > MAX_OUTPUT) truncated = true;
      output += text.slice(0, MAX_OUTPUT - output.length);
    };
    subprocess.stdout?.on("data", append);
    subprocess.stderr?.on("data", append);
    // @effect-diagnostics-next-line globalTimers:off -- bounded subprocess helper.
    const timer = setTimeout(() => {
      timedOut = true;
      subprocess.kill("SIGKILL");
    }, Math.max(1000, Math.min(timeoutMs, 120_000)));
    subprocess.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    subprocess.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: code, output, truncated, timedOut });
    });
  });
}

export async function runProjectScript(root: string, script: ScriptName) {
  if (!SCRIPT_NAMES.includes(script)) throw new WorkspaceError("Script not allowlisted.");
  const project = await safeWorkspacePath(root);
  const pkgPath = await safeWorkspacePath(project, "package.json");
  const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8")) as { scripts?: Record<string, string> };
  if (!Object.hasOwn(pkg.scripts ?? {}, script)) throw new WorkspaceError(`Project has no ${script} script.`);
  let manager = "npm";
  if (await fs.stat(path.join(project, "pnpm-lock.yaml")).then(() => true, () => false)) manager = "pnpm";
  else if (await fs.stat(path.join(project, "yarn.lock")).then(() => true, () => false)) manager = "yarn";
  // Commands run as the machine's user; the npm script itself may invoke arbitrary code.
  // Users should explicitly opt in via environment flags and a least-privileged OS account.
  // Windows does not reliably spawn .cmd wrappers with shell:false.
  // Both manager and script come from closed allowlists, not user strings.
  return process.platform === "win32"
    ? execute("cmd.exe", ["/d", "/s", "/c", `${manager} run ${script}`], project)
    : execute(manager, ["run", script], project);
}

export async function getGitDiff(root: string) {
  const project = await safeWorkspacePath(root);
  // The command uses fixed args, no shell, and disables external diff helpers.
  return execute("git", ["--no-pager", "-c", "core.pager=cat", "diff", "--no-ext-diff", "--", "."], project, 15_000);
}

export async function getGitStatus(root: string) {
  const project = await safeWorkspacePath(root);
  return execute("git", ["--no-pager", "status", "--short", "--untracked-files=normal"], project, 15_000);
}
