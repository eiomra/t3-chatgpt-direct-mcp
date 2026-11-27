// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Durable client-driven work requests.
import * as FS from "node:fs/promises";
import * as Path from "node:path";
import * as Crypto from "node:crypto";
import { WorkspaceError } from "./workspace.ts";

export type WorkerSpec = { id: string; question: string; dependsOn?: readonly string[] | undefined };
export type Worker = {
  id: string;
  question: string;
  dependsOn: string[];
  status: "queued" | "claimed" | "completed" | "blocked" | "failed" | "cancelled";
  claimId: string | null;
  result: string;
  evidence: string[];
  artifacts: string[];
};
export type WorkerTeam = {
  version: 1;
  sessionId: string;
  projectId: string;
  goal: string;
  constraints: string[];
  plan: string[];
  revision: number;
  updatedAt: string;
  workers: Worker[];
};
export type WorkerInput = {
  action: "plan" | "next" | "report" | "status" | "cancel";
  expectedRevision?: number | undefined;
  constraints?: readonly string[] | undefined;
  plan?: readonly string[] | undefined;
  workers?: readonly WorkerSpec[] | undefined;
  workerId?: string | undefined;
  claimId?: string | undefined;
  status?: "completed" | "blocked" | "failed" | "queued" | undefined;
  result?: string | undefined;
  evidence?: readonly string[] | undefined;
  artifacts?: readonly string[] | undefined;
  autoAdvance?: boolean | undefined;
};
const fail = (message: string): never => { throw new WorkspaceError(message); };
const text = (value: string, max: number) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
const strings = (values: readonly string[], maxItems: number, maxLength: number) =>
  Array.isArray(values) && values.length <= maxItems && values.every((value) => text(value, maxLength));
const terminal = (worker: Worker) => ["completed", "failed", "cancelled"].includes(worker.status);
const activeOrReady = (team: WorkerTeam) => team.workers.find((worker) => worker.status === "claimed") ??
  team.workers.find((worker) => worker.status === "queued" && worker.dependsOn.every((id) => team.workers.find((dependency) => dependency.id === id)?.status === "completed"));
const dependenciesFor = (team: WorkerTeam | null, worker: Worker | null) => worker?.dependsOn.map((id) => {
  const dependency = team!.workers.find((value) => value.id === id)!;
  return { id, result: dependency.result.slice(0, 4000), evidence: dependency.evidence, artifacts: dependency.artifacts };
}) ?? [];

export class WorkerStore {
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly directory: string;
  constructor(directory: string) { this.directory = directory; }
  private file(sessionId: string) {
    return Path.join(this.directory, `${Crypto.createHash("sha256").update(sessionId).digest("hex")}.json`);
  }
  async read(sessionId: string, projectId: string): Promise<WorkerTeam | null> {
    let raw: string;
    try { raw = await FS.readFile(this.file(sessionId), "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    const team = JSON.parse(raw) as WorkerTeam;
    if (team.version !== 1 || team.sessionId !== sessionId || team.projectId !== projectId ||
        !Number.isSafeInteger(team.revision) || team.revision < 1 || !Array.isArray(team.workers) || team.workers.length > 64)
      return fail("Worker queue does not belong to this session/project or is invalid.");
    return team;
  }
  private async save(team: WorkerTeam) {
    await FS.mkdir(this.directory, { recursive: true });
    const file = this.file(team.sessionId);
    const temporary = `${file}.${Crypto.randomUUID()}.tmp`;
    try {
      await FS.writeFile(temporary, JSON.stringify(team), { encoding: "utf8", flag: "wx", mode: 0o600 });
      await FS.rename(temporary, file);
    } finally { await FS.rm(temporary, { force: true }); }
    return team;
  }
  private exclusive<A>(sessionId: string, run: () => Promise<A>): Promise<A> {
    const previous = this.pending.get(sessionId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(run);
    this.pending.set(sessionId, next);
    return next.finally(() => { if (this.pending.get(sessionId) === next) this.pending.delete(sessionId); });
  }
  execute(sessionId: string, projectId: string, goal: string, input: WorkerInput) {
    return this.exclusive(sessionId, async () => {
      let team = await this.read(sessionId, projectId);
      if (input.action === "status") {
        const worker = team?.workers.find((w) => w.id === input.workerId) ?? null;
        if (input.workerId !== undefined && !worker) return fail("Worker not found in this session.");
        return { team, worker };
      }
      if (input.action === "plan") {
        const plan = input.plan ?? [];
        const constraints = input.constraints ?? team?.constraints ?? [];
        const specs = input.workers ?? [];
        if (!text(goal, 16000) || !strings(plan, 50, 2000) || plan.length === 0 ||
            !strings(constraints, 20, 2000) || specs.length === 0 || specs.length > 64)
          return fail("Plan requires the session's goal, a nonempty plan, constraints and 1–64 worker questions.");
        if (team && (team.goal !== goal || JSON.stringify(team.constraints) !== JSON.stringify(constraints)))
          return fail("Keep the original goal and constraints. Use another session for a different task.");
        const workers = team ? [...team.workers] : [];
        const incomingIds = new Set<string>();
        for (const spec of specs) {
          if (!/^[a-zA-Z0-9_-]{1,80}$/.test(spec.id) || incomingIds.has(spec.id) || !text(spec.question, 8000) ||
              !strings(spec.dependsOn ?? [], 16, 80)) return fail("Use unique worker IDs, bounded questions and dependency IDs.");
          incomingIds.add(spec.id);
          const dependsOn = [...new Set(spec.dependsOn ?? [])];
          const old = workers.find((worker) => worker.id === spec.id);
          if (old && (old.question !== spec.question || JSON.stringify(old.dependsOn) !== JSON.stringify(dependsOn)))
            return fail("An existing worker question cannot be replaced; use a new worker ID.");
          if (!old) workers.push({ id: spec.id, question: spec.question, dependsOn, status: "queued", claimId: null, result: "", evidence: [], artifacts: [] });
        }
        if (workers.length > 64) return fail("A session supports at most 64 workers.");
        const visited = new Set<string>();
        const visiting = new Set<string>();
        const visit = (id: string): void => {
          if (visited.has(id)) return;
          if (visiting.has(id)) return fail("Worker dependencies contain a cycle.");
          const worker = workers.find((value) => value.id === id);
          if (!worker) return fail("A worker dependency does not exist.");
          visiting.add(id); worker.dependsOn.forEach(visit); visiting.delete(id); visited.add(id);
        };
        workers.forEach((worker) => visit(worker.id));
        if (team && workers.length === team.workers.length && JSON.stringify(team.plan) === JSON.stringify(plan))
          return { team, worker: null };
        if (team && input.expectedRevision !== team.revision) return fail("Worker queue changed; read status and use its expectedRevision.");
        if (!team && input.expectedRevision !== undefined && input.expectedRevision !== 0) return fail("New queues start at expectedRevision=0.");
        team = await this.save({ version: 1, sessionId, projectId, goal, constraints: [...constraints], plan: [...plan], workers,
          revision: (team?.revision ?? 0) + 1, updatedAt: new Date().toISOString() });
        return { team, worker: null };
      }
      if (!team) return fail("Create a plan and worker questions first with action=plan.");
      const selected = input.workerId === undefined ? undefined : team.workers.find((w) => w.id === input.workerId);
      if (input.workerId !== undefined && !selected) return fail("Worker not found in this session.");
      if (input.action === "next") {
        const worker = selected ?? activeOrReady(team);
        if (!worker || worker.status === "claimed") return { team, worker: worker ?? null };
        if (worker.status !== "queued" || worker.dependsOn.some((id) => team.workers.find((d) => d.id === id)?.status !== "completed"))
          return fail("Worker is not ready. Complete dependencies or explicitly retry a blocked worker first.");
        if (input.expectedRevision !== undefined && input.expectedRevision !== team.revision) return fail("Worker queue changed; read status first.");
        worker.status = "claimed"; worker.claimId = Crypto.randomUUID();
        team.revision++; team.updatedAt = new Date().toISOString();
        return { team: await this.save(team), worker };
      }
      if (input.action === "report") {
        if (!selected || !input.status || !text(input.result ?? "", 16000) ||
            !strings(input.evidence ?? [], 40, 2000) || !strings(input.artifacts ?? [], 40, 1000))
          return fail("Report requires workerId, claimId, status and a result; include evidence and saved artifact paths.");
        if (selected.claimId === input.claimId && selected.status === input.status && selected.result === input.result &&
            JSON.stringify(selected.evidence) === JSON.stringify(input.evidence ?? []) && JSON.stringify(selected.artifacts) === JSON.stringify(input.artifacts ?? []))
          return { team, worker: selected };
        if (!input.claimId || selected.claimId !== input.claimId || (selected.status !== "claimed" && selected.status !== "blocked" && !(selected.status === "failed" && input.status === "queued")))
          return fail("Worker claim is not active. Read status before reporting or retrying.");
        if (input.expectedRevision !== team.revision) return fail("Worker queue changed; read status and use its expectedRevision.");
        selected.status = input.status; selected.result = input.result!;
        selected.evidence = [...input.evidence ?? []]; selected.artifacts = [...input.artifacts ?? []];
        if (input.status === "queued") selected.claimId = null;
        if (input.autoAdvance !== false && input.status !== "queued") {
          const next = activeOrReady(team);
          if (next?.status === "queued") { next.status = "claimed"; next.claimId = Crypto.randomUUID(); }
        }
      } else if (input.action === "cancel") {
        if (input.expectedRevision !== team.revision) return fail("Worker queue changed; read status and use its expectedRevision.");
        const targets = selected ? [selected] : team.workers;
        for (const worker of targets) if (!terminal(worker)) { worker.status = "cancelled"; worker.claimId = null; }
      } else return fail("Unsupported worker action.");
      team.revision++; team.updatedAt = new Date().toISOString();
      return { team: await this.save(team), worker: selected ?? null };
    });
  }
}

export function workerView(team: WorkerTeam | null, worker: Worker | null) {
  const completed = team !== null && team.workers.length > 0 && team.workers.every((value) => value.status === "completed");
  const readyWorkerIds = team?.workers.filter((value) => value.status === "queued" &&
    value.dependsOn.every((id) => team.workers.find((dependency) => dependency.id === id)?.status === "completed")).map((value) => value.id) ?? [];
  const claimed = team?.workers.some((value) => value.status === "claimed") ?? false;
  const phase = !team ? "planning" : completed ? "synthesis" : claimed || readyWorkerIds.length > 0 ? "work" : "blocked";
  const target = worker?.status === "claimed" ? worker : team ? activeOrReady(team) ?? null : null;
  const action = !team ? "plan" : completed ? "synthesize" : target?.status === "claimed" ? "execute" : target ? "claim" : "resolve-blocker";
  return {
    providerInstanceId: "mcp-direct", executor: "current-mcp-model", executionMode: "client-driven",
    independentBackgroundAgent: false, isolatedModelContexts: false,
    phase,
    continuation: {
      action,
      remaining: team?.workers.filter((value) => value.status !== "completed").length ?? 0,
      worker: target && { id: target.id, question: target.question, status: target.status, claimId: target.claimId },
      dependencies: dependenciesFor(team, target),
      claimCall: action === "claim" && team && target ? { tool: "dev_agent_workers", arguments: { sessionId: team.sessionId, action: "next", workerId: target.id } } : null,
      reportAfterWork: action === "execute" && team && target ? {
        tool: "dev_agent_workers", arguments: { sessionId: team.sessionId, action: "report", workerId: target.id, claimId: target.claimId, expectedRevision: team.revision },
        requiredFields: ["status", "result", "evidence", "artifacts"],
      } : null,
    },
    readyWorkerIds,
    team: team && {
      sessionId: team.sessionId, goal: team.goal, constraints: team.constraints, plan: team.plan,
      revision: team.revision, updatedAt: team.updatedAt,
      completed,
      workers: team.workers.map(({ id, status, dependsOn }) => ({ id, status, dependsOn })),
    },
    worker,
    dependencies: dependenciesFor(team, worker),
    next: (phase === "blocked" ? "No worker is ready. Inspect and resolve the concrete dependency blockers, retry when possible, or report the blocker. Do not poll for a model that is not running. " :
      phase === "synthesis" ? "All worker reports are complete. Synthesize and verify the final saved deliverable before completing the agent checkpoint. " :
      phase === "planning" ? "Create the plan and worker questions, then start the authorized work. " :
      "Work remains. Follow continuation: execute its claimed worker question with real tools, or use claimCall first if action=claim. Report verified results using reportAfterWork; the response hands you the next question automatically. During task execution, continue these handoffs instead of ending with an assignment table or one worker's status. Lack of independent parallel models does not block your own tool work. ") +
      "You are the connected model provider and coordinator. Preserve the goal, constraints and the user's latest instructions, including requests to pause or only report status. A claim is a work request for you, not a separate running model. Inspect status with workerId for full dependency results. Cancellation changes this queue only; stop commands/tabs separately.",
  };
}
