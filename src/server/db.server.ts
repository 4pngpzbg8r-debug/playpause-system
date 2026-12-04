// PLAYPAUSE database access layer for the hosted runtime.
//
// Two transports share one helper surface (rows/first/execute/withTransaction,
// `?` placeholders):
// - direct: postgres.js over SUPABASE_DB_URL when the runtime provides it
//   (sandbox/preview) — real transactions and row locks.
// - bridge: the published worker has no direct connection string, so queries
//   run through the service-role-only `pp_exec_sql` database function. Each
//   statement there commits on its own; uniqueness rules in the database still
//   guard against duplicates.
import postgres from 'postgres';

declare global {
  // eslint-disable-next-line no-var
  var __playpauseSql: postgres.Sql | undefined;
}

function directUrl(): string | undefined {
  if (process.env['PLAYPAUSE_DB_MODE'] === 'rpc') return undefined;
  return process.env['SUPABASE_DB_URL'] || undefined;
}

function connection(): postgres.Sql {
  if (!globalThis.__playpauseSql) {
    const url = directUrl();
    if (!url) throw new Error('PLAYPAUSE direct database connection is unavailable.');
    globalThis.__playpauseSql = postgres(url, {
      prepare: false,
      max: 8,
      idle_timeout: 20,
      connect_timeout: 15,
      onnotice: () => {},
    });
  }
  return globalThis.__playpauseSql;
}

export type SqlRow = Record<string, any>;

function toPositional(query: string): string {
  let index = 0;
  return query.replace(/\?/g, () => `$${++index}`);
}

function literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Invalid numeric query parameter.');
    return value < 0 ? `(${value})` : String(value);
  }
  if (typeof value === 'bigint') return value < 0n ? `(${value})` : String(value);
  let text: string;
  if (value instanceof Date) text = value.toISOString();
  else if (typeof value === 'object') text = JSON.stringify(value);
  else text = String(value);
  return `'${text.replace(/\u0000/g, '').replace(/'/g, "''")}'`;
}

function inline(query: string, values: unknown[]): string {
  let index = 0;
  return query.replace(/\?/g, () => literal(values[index++]));
}

async function bridge<T>(query: string, values: unknown[]): Promise<T[]> {
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const { data, error } = await (supabaseAdmin as any).rpc('pp_exec_sql', { query: inline(query, values) });
  if (error) throw Object.assign(new Error(error.message), { code: error.code, detail: error.details, hint: error.hint });
  return (Array.isArray(data) ? data : []) as T[];
}

async function run<T>(query: string, values: unknown[]): Promise<T[]> {
  if (directUrl()) return (await connection().unsafe(toPositional(query), values as any[])) as unknown as T[];
  return bridge<T>(query, values);
}

// Lazily-initialized connection; never read env at module load.
export const sql = new Proxy({} as postgres.Sql, {
  get(_, prop, receiver) {
    return Reflect.get(connection(), prop, receiver);
  },
});

export async function rows<T extends SqlRow = SqlRow>(query: string, values: unknown[] = []): Promise<T[]> {
  return run<T>(query, values);
}

export async function first<T extends SqlRow = SqlRow>(query: string, values: unknown[] = []): Promise<T | undefined> {
  return (await rows<T>(query, values))[0];
}

export async function execute(query: string, values: unknown[] = []): Promise<void> {
  await run(query, values);
}

export async function withTransaction<T>(work: (tx: TxConnection) => Promise<T>): Promise<T> {
  if (!directUrl()) {
    const bound: TxConnection = {
      rows: <R extends SqlRow = SqlRow>(q: string, v: unknown[] = []) => bridge<R>(q, v),
      first: async <R extends SqlRow = SqlRow>(q: string, v: unknown[] = []): Promise<R | undefined> => (await bridge<R>(q, v))[0],
      execute: async (q: string, v: unknown[] = []) => { await bridge(q, v); },
    };
    return work(bound);
  }
  return connection().begin(async (tx) => {
    const bound: TxConnection = {
      rows: <R extends SqlRow = SqlRow>(query: string, values: unknown[] = []) => tx.unsafe(toPositional(query), values as any[]) as Promise<R[]>,
      first: async <R extends SqlRow = SqlRow>(query: string, values: unknown[] = []): Promise<R | undefined> => ((await tx.unsafe(toPositional(query), values as any[])) as unknown as R[])[0],
      execute: async (query: string, values: unknown[] = []) => { await tx.unsafe(toPositional(query), values as any[]); },
    };
    return work(bound);
  }) as Promise<T>;
}

export interface TxConnection {
  rows: <R extends SqlRow = SqlRow>(query: string, values?: unknown[]) => Promise<R[]>;
  first: <R extends SqlRow = SqlRow>(query: string, values?: unknown[]) => Promise<R | undefined>;
  execute: (query: string, values?: unknown[]) => Promise<void>;
}

export function fromJson<T>(value: unknown, fallback: T): T {
  if (value && typeof value === 'object') return value as T;
  if (typeof value === 'string') {
    try { return JSON.parse(value) as T; } catch { return fallback; }
  }
  return fallback;
}
