/**
 * Direct-development workspace helpers. No model calls, no shell invocation here.
 * The caller MUST supply a root obtained from a registered T3 project.
 * All paths are relative to that root. Symbolic links and common secret/build
 * paths are denied. An OS sandbox is still recommended for untrusted projects.
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node helper; migrate to Effect later.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node helper; migrate to Effect later.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node helper; migrate to Effect later.
import * as NodePath from "node:path";

export class WorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceError";
  }
}

const BLOCKED_SEGMENTS = new Set([
  ".git",
  ".ssh",
  ".aws",
  ".config",
  ".npmrc",
  ".pypirc",
  "node_modules",
  ".next",
  ".turbo",
  "dist",
  "build",
  "coverage",
  ".venv",
  "venv",
]);
const SECRET_FILE_RE =
  /^(?:\.env(?:\..*)?|id_(?:rsa|ed25519)|credentials(?:\.[^.]*)?|.*\.(?:pem|p12|pfx|key))$/i;
const MAX_FILE_BYTES = 128 * 1024;
const MAX_WRITE_BYTES = 128 * 1024;

export const sha256 = (s: string) => NodeCrypto.createHash("sha256").update(s, "utf8").digest("hex");

function segmentsOf(relativePath: string): string[] {
  if (!relativePath || relativePath === ".") return [];
  if (
    relativePath.includes("\0") ||
    NodePath.isAbsolute(relativePath) ||
    NodePath.win32.isAbsolute(relativePath)
  ) {
    throw new WorkspaceError("Only relative workspace paths are allowed.");
  }
  const segments = relativePath.replaceAll("\\", "/").split("/");
  if (
    segments.some(
      (s) => !s || s === "." || s === ".." || BLOCKED_SEGMENTS.has(s) || SECRET_FILE_RE.test(s),
    )
  ) {
    throw new WorkspaceError("Invalid, secret, or excluded workspace NodePath.");
  }
  return segments;
}

export async function safeWorkspacePath(
  root: string,
  relativePath = "",
  opts: { allowMissingLeaf?: boolean } = {},
) {
  const base = await NodeFSP.realpath(root);
  const segments = segmentsOf(relativePath);
  const target = NodePath.resolve(base, ...segments);
  const relative = NodePath.relative(base, target);
  if (relative.startsWith("..") || NodePath.isAbsolute(relative)) {
    throw new WorkspaceError("Workspace path escapes the project root.");
  }
  // Reject symlinks/junctions rather than following them, including intermediate components.
  let cursor = base;
  for (let i = 0; i < segments.length; i++) {
    cursor = NodePath.join(cursor, segments[i]!);
    try {
      const st = await NodeFSP.lstat(cursor);
      if (st.isSymbolicLink()) throw new WorkspaceError("Symbolic links are not accessible.");
      if (i < segments.length - 1 && !st.isDirectory()) {
        throw new WorkspaceError("A parent workspace path is not a directory.");
      }
    } catch (e) {
      if (
        (e as NodeJS.ErrnoException).code === "ENOENT" &&
        opts.allowMissingLeaf &&
        i === segments.length - 1
      )
        return target;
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
  const stat = await NodeFSP.stat(dir);
  if (!stat.isDirectory()) throw new WorkspaceError("Path is not a directory.");
  const entries = (await NodeFSP.readdir(dir, { withFileTypes: true }))
    .filter(
      (e) => !BLOCKED_SEGMENTS.has(e.name) && !SECRET_FILE_RE.test(e.name) && !e.isSymbolicLink(),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    entries: entries.slice(0, maxEntries).map((e) => ({
      name: e.name,
      kind: e.isDirectory()
        ? ("directory" as const)
        : e.isFile()
          ? ("file" as const)
          : ("other" as const),
    })),
    truncated: entries.length > maxEntries,
  };
}

export async function readWorkspaceFile(root: string, relativePath: string) {
  if (!segmentsOf(relativePath).length) throw new WorkspaceError("A file path is required.");
  const filename = await safeWorkspacePath(root, relativePath);
  const st = await NodeFSP.stat(filename);
  if (!st.isFile() || st.size > MAX_FILE_BYTES)
    throw new WorkspaceError("File must be a regular text file of at most 128 KiB.");
  const buffer = await NodeFSP.readFile(filename);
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
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES)
    throw new WorkspaceError("File exceeds 128 KiB limit.");
  const filename = await safeWorkspacePath(root, relativePath, { allowMissingLeaf: true });
  let oldSha: string | null = null;
  try {
    oldSha = (await readWorkspaceFile(root, relativePath)).sha256;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (oldSha !== expectedSha256)
    throw new WorkspaceError("File changed or already exists; read it again before editing.");
  const parent = NodePath.dirname(filename);
  // Revalidate parent immediately before writing; no creation of arbitrary directory chains.
  await safeWorkspacePath(
    root,
    NodePath.dirname(relativePath) === "." ? "" : NodePath.dirname(relativePath),
  );
  const temp = NodePath.join(parent, `.t3-mcp-${NodeCrypto.randomUUID()}.tmp`);
  try {
    await NodeFSP.writeFile(temp, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, filename);
  } finally {
    await NodeFSP.rm(temp, { force: true }).catch(() => undefined);
  }
  return {
    path: relativePath,
    sha256: sha256(content),
    bytes: Buffer.byteLength(content, "utf8"),
    created: oldSha === null,
  };
}

export async function patchWorkspaceFile(
  root: string,
  relativePath: string,
  oldText: string,
  newText: string,
  expectedSha256: string,
) {
  if (!oldText) throw new WorkspaceError("oldText must not be empty.");
  const current = await readWorkspaceFile(root, relativePath);
  if (current.sha256 !== expectedSha256)
    throw new WorkspaceError("File changed; read it again before editing.");
  const index = current.content.indexOf(oldText);
  if (index < 0) throw new WorkspaceError("oldText not found in target file.");
  if (current.content.indexOf(oldText, index + 1) >= 0)
    throw new WorkspaceError("Ambiguous patch; include more surrounding context.");
  return writeWorkspaceFile(
    root,
    relativePath,
    current.content.slice(0, index) + newText + current.content.slice(index + oldText.length),
    expectedSha256,
  );
}

/** Bounded literal source search using the same exclusions as direct reads. */
export async function searchWorkspace(
  root: string,
  query: string,
  relativePath = "",
  maxMatches = 100,
) {
  if (!query || query.length > 1000 || /[\r\n\0]/.test(query))
    throw new WorkspaceError("query must be a single line of 1 to 1000 characters.");
  if (!Number.isInteger(maxMatches) || maxMatches < 1 || maxMatches > 200)
    throw new WorkspaceError("maxMatches must be between 1 and 200.");
  await safeWorkspacePath(root, relativePath);
  const queue = [relativePath];
  const matches: { path: string; line: number; text: string }[] = [];
  let visited = 0;
  let skipped = 0;
  let truncated = false;
  while (queue.length) {
    if (++visited > 5000) {
      truncated = true;
      break;
    }
    const relative = queue.shift()!;
    const filename = await safeWorkspacePath(root, relative);
    if ((await NodeFSP.stat(filename)).isDirectory()) {
      const listing = await listWorkspaceFiles(root, relative, 500);
      truncated ||= listing.truncated;
      for (const entry of listing.entries)
        if (entry.kind !== "other") queue.push(relative ? `${relative}/${entry.name}` : entry.name);
      continue;
    }
    let content: string;
    try {
      content = (await readWorkspaceFile(root, relative)).content;
    } catch (error) {
      if (error instanceof WorkspaceError || error instanceof TypeError) {
        skipped++;
        continue;
      }
      throw error;
    }
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      if (!lines[index]!.includes(query)) continue;
      if (matches.length >= maxMatches) return { matches, truncated: true, skipped };
      matches.push({ path: relative, line: index + 1, text: lines[index]!.slice(0, 2000) });
    }
  }
  return { matches, truncated, skipped };
}
