// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Owns bounded Node subprocess resources.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeStringDecoder from "node:string_decoder";
import { safeWorkspacePath, WorkspaceError } from "./workspace.ts";

const MAX_OUTPUT = 24 * 1024;
const MAX_JOBS = 64;
type Job = {
  owner: string;
  root: string;
  child: NodeChildProcess.ChildProcessWithoutNullStreams;
  output: string;
  offset: number;
  exitCode: number | null;
  status: "running" | "completed" | "failed" | "cancelled" | "timed_out";
  timer: ReturnType<typeof setTimeout>;
  closed: Promise<void>;
  isClosed: boolean;
};

export class DirectJobs {
  private readonly jobs = new Map<string, Job>();
  private disposed = false;
  private readonly platform: NodeJS.Platform;
  constructor(platform: NodeJS.Platform) {
    this.platform = platform;
  }

  async start(
    owner: string,
    root: string,
    command: string,
    relativePath = "",
    timeoutMs = 120_000,
  ) {
    if (this.disposed) throw new WorkspaceError("Command service is closed.");
    if (!command.trim() || command.length > 32_000 || command.includes("\0")) {
      throw new WorkspaceError("Command must contain 1 to 32000 characters without NUL.");
    }
    const cwd = await safeWorkspacePath(root, relativePath);
    if (this.disposed) throw new WorkspaceError("Command service is closed.");
    for (const [id, job] of this.jobs) {
      if (this.jobs.size < MAX_JOBS) break;
      if (job.status !== "running") this.jobs.delete(id);
    }
    if (
      this.jobs.size >= MAX_JOBS ||
      [...this.jobs.values()].filter((j) => j.owner === owner && j.status === "running").length >= 8
    ) {
      throw new WorkspaceError("Command limit reached; stop a running command first.");
    }
    const child =
      this.platform === "win32"
        ? NodeChildProcess.spawn(
            "powershell.exe",
            ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
            this.options(cwd),
          )
        : NodeChildProcess.spawn("/bin/sh", ["-c", command], this.options(cwd));
    const id = NodeCrypto.randomUUID();
    let finish!: () => void;
    const closed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const job: Job = {
      owner,
      root,
      child,
      output: "",
      offset: 0,
      exitCode: null,
      status: "running",
      closed,
      isClosed: false,
      timer: setTimeout(
        () => {
          job.status = "timed_out";
          void this.kill(job);
        },
        Math.max(1000, Math.min(timeoutMs, 3_600_000)),
      ),
    };
    this.jobs.set(id, job);
    const append = (text: string) => {
      job.output += text;
      if (job.output.length > MAX_OUTPUT) {
        const remove = job.output.length - MAX_OUTPUT;
        job.output = job.output.slice(remove);
        job.offset += remove;
      }
    };
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new NodeStringDecoder.StringDecoder("utf8");
      stream.on("data", (chunk: Buffer) => append(decoder.write(chunk)));
      stream.on("end", () => append(decoder.end()));
    }
    child.stdin.on("error", () => {});
    child.on("error", (error) => {
      append(error.message);
      job.status = "failed";
    });
    child.on("close", (code) => {
      job.isClosed = true;
      clearTimeout(job.timer);
      job.exitCode = code;
      if (job.status === "running") job.status = code === 0 ? "completed" : "failed";
      finish();
    });
    return this.read(owner, root, id);
  }

  private options(cwd: string) {
    // Do not pass the server's OAuth credentials or provider API keys to commands.
    const names = [
      "PATH",
      "Path",
      "HOME",
      "USERPROFILE",
      "SystemRoot",
      "TEMP",
      "TMP",
      "LOCALAPPDATA",
      "APPDATA",
      "COMSPEC",
      "PATHEXT",
    ];
    const env: NodeJS.ProcessEnv = { NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" };
    for (const name of names) if (process.env[name] !== undefined) env[name] = process.env[name];
    return { cwd, shell: false, windowsHide: true, detached: this.platform !== "win32", env };
  }

  private get(owner: string, root: string, id: string) {
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner || job.root !== root)
      throw new WorkspaceError("Command not found for this client and project.");
    return job;
  }

  read(owner: string, root: string, id: string, offset = 0) {
    const job = this.get(owner, root, id);
    const start = Math.max(job.offset, offset);
    return {
      commandId: id,
      status: job.status,
      exitCode: job.exitCode,
      output: job.output.slice(start - job.offset),
      nextOffset: job.offset + job.output.length,
      truncated: offset < job.offset,
    };
  }

  async wait(owner: string, root: string, id: string, offset = 0) {
    const job = this.get(owner, root, id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        job.closed,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 30_000);
        }),
      ]);
      return this.read(owner, root, id, offset);
    } finally {
      clearTimeout(timer);
    }
  }

  async input(owner: string, root: string, id: string, text: string, end = false) {
    const job = this.get(owner, root, id);
    if (job.status !== "running") throw new WorkspaceError("Command has finished.");
    if (text.length > 16_384) throw new WorkspaceError("Input exceeds 16 KiB.");
    await new Promise<void>((resolve, reject) => {
      job.child.stdin.write(text, (error) => (error ? reject(error) : resolve()));
    });
    if (end) job.child.stdin.end();
    return this.read(owner, root, id);
  }

  private async kill(job: Job) {
    const pid = job.child.pid;
    if (!pid) return;
    if (this.platform === "win32") {
      await new Promise<void>((resolve) => {
        const killer = NodeChildProcess.spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
        const timer = setTimeout(() => {
          killer.kill();
          job.child.kill("SIGKILL");
          resolve();
        }, 5_000);
        killer.on("error", () => {
          clearTimeout(timer);
          job.child.kill("SIGKILL");
          resolve();
        });
        killer.on("close", (code) => {
          clearTimeout(timer);
          if (code !== 0) job.child.kill("SIGKILL");
          resolve();
        });
      });
    } else {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        job.child.kill("SIGKILL");
      }
    }
  }

  async stop(owner: string, root: string, id: string) {
    const job = this.get(owner, root, id);
    if (!job.isClosed) {
      const before = job.status;
      if (job.status === "running") job.status = "cancelled";
      await this.kill(job);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          job.closed,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new WorkspaceError("Command tree did not close after cancellation.")),
              5_000,
            );
          }),
        ]);
      } catch (error) {
        job.status = before;
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
    return this.read(owner, root, id);
  }

  async close() {
    this.disposed = true;
    await Promise.all(
      [...this.jobs.entries()].map(([id, job]) => this.stop(job.owner, job.root, id)),
    );
    this.jobs.clear();
  }
}
