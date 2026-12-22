import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { text as readAll } from 'node:stream/consumers';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** All file access of a command goes through this; failures surface as HostError (exit 3). */
export interface Host {
  readText(path: string): Promise<string>;
  /** Temp file in the same directory, fsync, rename. The target is untouched on any failure. */
  writeTextAtomic(path: string, text: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Nearest `name` in `from` or any ancestor directory. */
  findUp(name: string, from: string): Promise<string | undefined>;
  /** `path` as committed at Git revision `ref` (`git show <ref>:<path>`). */
  gitShow(ref: string, path: string): Promise<string>;
  /** All of stdin. Absent where stdin is not the user's (`stc mcp`: it is the protocol channel), so `-` is a usage error there. */
  readStdin?(): Promise<string>;
  cwd(): string;
  /** An environment variable (credentials for `stc import unity-catalog`). */
  env(name: string): string | undefined;
  /** HTTP for the Databricks SQL Statement API; tests replace it with recorded responses. */
  fetch: typeof fetch;
}

/** How stdin is named in diagnostics (`file`) and HostErrors. */
export const STDIN = '<stdin>';

/** Why `gitShow` failed, so a command can add its own hint. */
export type GitShowFailure = 'noGit' | 'notRepo' | 'unknownRef' | 'notInRef';

/** `message` never repeats the absolute path (output stays machine-independent); the shell adds a relative `file`. */
export class HostError extends Error {
  /** Becomes the diagnostic's `hint` (an actionable next step). */
  hint?: string;
  constructor(
    readonly path: string,
    cause: unknown,
    readonly gitFailure?: GitShowFailure,
  ) {
    const code = (cause as { code?: unknown } | null)?.code;
    super(typeof code === 'string' ? `I/O error ${code}` : String(cause), { cause });
  }
}

/**
 * A path-free message for a failed `git show <ref>:<file>`, from git's stderr. execFile's own error message
 * repeats the command line (with the absolute path), so it is never used.
 */
export function gitShowError(path: string, ref: string, e: unknown): HostError {
  const err = e as { code?: unknown; stderr?: unknown } | null;
  const stderr = typeof err?.stderr === 'string' ? err.stderr : '';
  const file = basename(path);
  if (err?.code === 'ENOENT') return new HostError(path, 'git is not installed or not on PATH', 'noGit');
  if (/not a git repository/i.test(stderr)) return new HostError(path, 'not in a Git repository', 'notRepo');
  if (/does not exist in|exists on disk, but not in/i.test(stderr)) return new HostError(path, `${file} is not in Git revision '${ref}'`, 'notInRef');
  if (/invalid object name|unknown revision|bad revision|ambiguous argument/i.test(stderr)) return new HostError(path, `unknown Git revision '${ref}'`, 'unknownRef');
  return new HostError(path, `git show ${ref}:${file} failed`);
}

export function createNodeHost(cwd: string = process.cwd()): Host {
  const exists = (p: string): Promise<boolean> => access(p).then(
    () => true,
    () => false,
  );
  return {
    cwd: () => cwd,
    env: (name) => process.env[name],
    fetch: (...a) => fetch(...a),
    exists,
    async readText(path) {
      try {
        return await readFile(path, 'utf8');
      } catch (e) {
        throw new HostError(path, e);
      }
    },
    async readStdin() {
      try {
        return await readAll(process.stdin);
      } catch (e) {
        throw new HostError(STDIN, e);
      }
    },
    async writeTextAtomic(path, text) {
      const tmp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
      try {
        await mkdir(dirname(path), { recursive: true });
        const fh = await open(tmp, 'wx');
        try {
          await fh.writeFile(text, 'utf8');
          await fh.sync();
        } finally {
          await fh.close();
        }
        await rename(tmp, path);
      } catch (e) {
        await rm(tmp, { force: true });
        throw new HostError(path, e);
      }
    },
    async findUp(name, from) {
      for (let dir = resolve(from); ; dir = dirname(dir)) {
        if (await exists(join(dir, name))) return join(dir, name);
        if (dirname(dir) === dir) return undefined;
      }
    },
    async gitShow(ref, path) {
      try {
        // `./` makes the path relative to -C; --end-of-options stops a ref like `--output=x` acting as a flag.
        return (await execFileAsync('git', ['-C', dirname(path), 'show', '--end-of-options', `${ref}:./${basename(path)}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout;
      } catch (e) {
        throw gitShowError(path, ref, e);
      }
    },
  };
}
