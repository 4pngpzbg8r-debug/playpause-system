// PLAYPAUSE database access layer for the hosted runtime.
//
// The original desktop build ran on MySQL through a small pool helper
// (rows/first/withTransaction) with `?` placeholders. The hosted runtime uses
// PostgreSQL through the platform-provided pooled connection string, so this
// module reproduces the same helper surface: question-mark placeholders are
// converted to $n parameters, and withTransaction maps onto a real SQL
// transaction so row locks (FOR UPDATE) and atomic multi-statement operations
// keep their original guarantees.
import postgres from 'postgres';

declare global {
  // eslint-disable-next-line no-var
  var __playpauseSql: postgres.Sql | undefined;
}

function connection(): postgres.Sql {
  if (!globalThis.__playpauseSql) {
    const url = process.env['SUPABASE_DB_URL'];
    if (!url) throw new Error('PLAYPAUSE database connection is unavailable.');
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

// Lazily-initialized connection. The published runtime injects env vars at
// request time, so the URL must never be read while the module is loading —
// a top-level `connection()` call crashes the worker before any request.
export const sql = new Proxy({} as postgres.Sql, {
  get(_, prop, receiver) {
    return Reflect.get(connection(), prop, receiver);
  },
});

export async function rows<T extends SqlRow = SqlRow>(query: string, values: unknown[] = []): Promise<T[]> {
  return (await connection().unsafe(toPositional(query), values as any[])) as unknown as T[];
}

export async function first<T extends SqlRow = SqlRow>(query: string, values: unknown[] = []): Promise<T | undefined> {
  return (await rows<T>(query, values))[0];
}

export async function execute(query: string, values: unknown[] = []): Promise<void> {
  await connection().unsafe(toPositional(query), values as any[]);
}

export async function withTransaction<T>(work: (tx: TxConnection) => Promise<T>): Promise<T> {
  return connection().begin(async (tx) => {
    const bound: TxConnection = {
      rows: <R extends SqlRow>(query: string, values: unknown[] = []) => tx.unsafe(toPositional(query), values as any[]) as Promise<R[]>,
      first: async <R extends SqlRow>(query: string, values: unknown[] = []) => ((await tx.unsafe(toPositional(query), values as any[])) as unknown as R[])[0],
      execute: async (query: string, values: unknown[] = []) => { await tx.unsafe(toPositional(query), values as any[]); },
    };
    return work(bound);
  });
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
