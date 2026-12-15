import { homedir } from 'node:os';
import { join } from 'node:path';
import type { UcRow } from '@stc/generators';
import type { Host } from './host.js';

/** A Databricks SQL Statement API failure (exit 3). Messages never carry the token. */
export class UcError extends Error {}

export interface DatabricksAuth {
  /** Workspace URL, no trailing slash. */
  url: string;
  token: string;
}

/** `[profile]` sections of a Databricks CLI config file; `#`/`;` comment lines are skipped. */
function ini(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let cur: Record<string, string> | undefined;
  for (const line of text.split(/\r?\n/)) {
    const sec = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    const kv = /^\s*([\w-]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (sec) out[sec[1]!.trim()] = cur = {};
    else if (kv && cur) cur[kv[1]!] = kv[2]!;
  }
  return out;
}

/**
 * Databricks CLI conventions: DATABRICKS_HOST / DATABRICKS_TOKEN, else `host` / `token` of the
 * DATABRICKS_CONFIG_PROFILE profile (default DEFAULT) in DATABRICKS_CONFIG_FILE (default ~/.databrickscfg).
 * A string is the usage message when none are found.
 * shortcut: personal access tokens only, no OAuth/Azure auth types; add them if a user needs them.
 */
export async function databricksAuth(host: Host): Promise<DatabricksAuth | string> {
  let url = host.env('DATABRICKS_HOST');
  let token = host.env('DATABRICKS_TOKEN');
  if (!url || !token) {
    const file = host.env('DATABRICKS_CONFIG_FILE') ?? join(homedir(), '.databrickscfg');
    const profile = (await host.exists(file)) ? ini(await host.readText(file))[host.env('DATABRICKS_CONFIG_PROFILE') ?? 'DEFAULT'] : undefined;
    url ||= profile?.host;
    token ||= profile?.token;
  }
  if (!url || !token)
    return 'No Databricks credentials: set DATABRICKS_HOST and DATABRICKS_TOKEN, or host and token in a ~/.databrickscfg profile (DATABRICKS_CONFIG_PROFILE, default DEFAULT).';
  return { url: (/^https?:\/\//.test(url) ? url : `https://${url}`).replace(/\/+$/, ''), token };
}

interface Chunk {
  data_array?: (string | null)[][];
  next_chunk_internal_link?: string;
}
interface StatementResponse {
  statement_id?: string;
  status?: { state?: string; error?: { message?: string } };
  manifest?: { schema?: { columns?: { name: string }[] } };
  result?: Chunk;
}

/** Runs one statement on a SQL warehouse via the SQL Statement API and returns its rows by column name. */
export async function runStatement(host: Host, auth: DatabricksAuth, warehouse: string, statement: string, parameters: { name: string; value: string }[]): Promise<UcRow[]> {
  const call = async <T>(path: string, body?: object): Promise<T> => {
    let res: Response;
    try {
      res = await host.fetch(`${auth.url}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }),
      });
    } catch (e) {
      throw new UcError(`Databricks SQL Statement API unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    const json = (await res.json().catch(() => undefined)) as (T & { message?: string }) | undefined;
    if (!res.ok || json === undefined) throw new UcError(`Databricks SQL Statement API: HTTP ${res.status}${json?.message ? `: ${json.message}` : ''}`);
    return json;
  };
  let r = await call<StatementResponse>('/api/2.0/sql/statements', { warehouse_id: warehouse, statement, parameters, wait_timeout: '30s', format: 'JSON_ARRAY', disposition: 'INLINE' });
  while ((r.status?.state === 'PENDING' || r.status?.state === 'RUNNING') && r.statement_id) {
    await new Promise((ok) => setTimeout(ok, 1000));
    r = await call<StatementResponse>(`/api/2.0/sql/statements/${encodeURIComponent(r.statement_id)}`);
  }
  if (r.status?.state !== 'SUCCEEDED') throw new UcError(`Statement ${r.status?.state ?? 'failed'}: ${r.status?.error?.message ?? 'no message'}`);
  const names = (r.manifest?.schema?.columns ?? []).map((c) => c.name);
  const rows: (string | null)[][] = [];
  for (let chunk = r.result; chunk; chunk = chunk.next_chunk_internal_link ? await call<Chunk>(chunk.next_chunk_internal_link) : undefined) rows.push(...(chunk.data_array ?? []));
  return rows.map((v) => Object.fromEntries(names.map((n, i) => [n, v[i] ?? null])));
}
