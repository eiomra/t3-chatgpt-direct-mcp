/**
 * Direct-development workspace helpers. No model calls, no shell invocation here.
 * The caller MUST supply a root obtained from a registered T3 project.
 * All paths are relative to that root. Symbolic links and common secret/build
 * paths are denied. An OS sandbox is still recommended for untrusted projects.
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- pure Node helper; pending Effect migration.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node helper; migrate to Effect later.
import { createHash, randomUUID } from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- pure Node helper; pending Effect migration.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node helper; migrate to Effect later.
import * as fs from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- pure Node helper; pending Effect migration.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node helper; migrate to Effect later.
import * as path from "node:path";

export class WorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceError";
  }
}

const BLOCKED_SEGMENTS = new Set([
  ".git", ".ssh", ".aws", ".config", ".npmrc", ".pypirc", "node_modules",
  ".next", ".turbo", "dist", "build", "coverage", ".venv", "venv",
]);
const SECRET_FILE_RE = /^(?:\.env(?:\..*)?|id_(?:rsa|ed25519)|credentials(?:\.[^.]*)?|.*\.(?:pem|p12|pfx|key))$/i;
const MAX_FILE_BYTES = 128 * 1024;
const MAX_WRITE_BYTES = 128 * 1024;

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

function segmentsOf(relativePath: string): string[] {
  if (!relativePath || relativePath === ".") return [];
  if (relativePath.includes("\0") || path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    throw new WorkspaceError("Only relative workspace paths are allowed.");
  }
  const segments = relativePath.replaceAll("\\", "/").split("/");
  if (segments.some((s) => !s || s === "." || s === ".." || BLOCKED_SEGMENTS.has(s) || SECRET_FILE_RE.test(s))) {
    throw new WorkspaceError("Invalid, secret, or excluded workspace path.");
  }
  return segments;
}

export async function safeWorkspacePath(root: string, relativePath = "", opts: { allowMissingLeaf?: boolean } = {}) {
  const base = await fs.realpath(root);
  const segments = segmentsOf(relativePath);
  const target = path.resolve(base, ...segments);
  const relative = path.relative(base, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new WorkspaceError("Workspace path escapes the project root.");
  }
  // Reject symlinks/junctions rather than following them, including intermediate components.
  let cursor = base;
  for (let i = 0; i < segments.length; i++) {
    cursor = path.join(cursor, segments[i]!);
    try {
      const st = await fs.lstat(cursor);
      if (st.isSymbolicLink()) throw new WorkspaceError("Symbolic links are not accessible.");
      if (i < segments.length - 1 && !st.isDirectory()) {
        throw new WorkspaceError("A parent workspace path is not a directory.");
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT" && opts.allowMissingLeaf && i === segments.length - 1) return target;
      throw e;
    }
  }
  return target;
}

export async function listWorkspaceFiles(root: string, relativePath = "", maxEntries = 150) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 500) {
    throw new WorkspaceError("maxEntries must be between 1 and 500.");
  }
  const dir = await safeWorkspacePath(root, relativePath);
  const stat = await fs.stat(dir);
  if (!stat.isDirectory()) throw new WorkspaceError("Path is not a directory.");
  const entries = (await fs.readdir(dir, { withFileTypes: true }))
    .filter((e) => !BLOCKED_SEGMENTS.has(e.name) && !SECRET_FILE_RE.test(e.name) && !e.isSymbolicLink())
    .sort((a, b) => a.name.localeCompare(b.name));
  return { entries: entries.slice(0, maxEntries).map((e) => ({
    name: e.name,
    kind: e.isDirectory() ? "directory" as const : e.isFile() ? "file" as const : "other" as const,
  })), truncated: entries.length > maxEntries };
}

export async function readWorkspaceFile(root: string, relativePath: string) {
  if (!segmentsOf(relativePath).length) throw new WorkspaceError("A file path is required.");
  const filename = await safeWorkspacePath(root, relativePath);
  const st = await fs.stat(filename);
  if (!st.isFile() || st.size > MAX_FILE_BYTES) throw new WorkspaceError("File must be a regular text file of at most 128 KiB.");
  const buffer = await fs.readFile(filename);
  if (buffer.includes(0)) throw new WorkspaceError("Binary files are not supported.");
  const content = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  return { path: relativePath, content, sha256: sha256(content), bytes: buffer.length };
}

/**
 * expectedSha256 is mandatory: null means create only; a hash means overwrite
 * only if the version read by ChatGPT is still current.
 * The atomic rename avoids following a final-component symlink during write.
 */
export async function writeWorkspaceFile(
  root: string,
  relativePath: string,
  content: string,
  expectedSha256: string | null,
) {
  if (!segmentsOf(relativePath).length) throw new WorkspaceError("A file path is required.");
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) throw new WorkspaceError("File exceeds 128 KiB limit.");
  const filename = await safeWorkspacePath(root, relativePath, { allowMissingLeaf: true });
  let oldSha: string | null = null;
  try {
    oldSha = (await readWorkspaceFile(root, relativePath)).sha256;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (oldSha !== expectedSha256) throw new WorkspaceError("File changed or already exists; read it again before editing.");
  const parent = path.dirname(filename);
  // Revalidate parent immediately before writing; no creation of arbitrary directory chains.
  await safeWorkspacePath(root, path.dirname(relativePath) === "." ? "" : path.dirname(relativePath));
  const temp = path.join(parent, `.t3-mcp-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await fs.rename(temp, filename);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => undefined);
  }
  return { path: relativePath, sha256: sha256(content), bytes: Buffer.byteLength(content, "utf8"), created: oldSha === null };
}
