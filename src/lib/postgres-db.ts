import path from 'node:path';
import {validateHostingerConfig} from './hostinger-config';
import {executeAtomicBatch} from './postgres-atomic-batch';
import {executeUnscopedQuery,type SingleQueryConfig} from './postgres-unscoped-query';
import {executeAuthorizedEntityBatch, type EntityScope} from './postgres-entity-scope';
import {executePersonalReport,type ReportScope,type ReportCommand} from './postgres-report-scope';
import fs from 'node:fs';
import {executeCamsScopedTransaction,type CamsTransactionScope} from './postgres-cams-scope';
import {camsScopedRehearsalAllowed} from './cams-runtime-boundary';
import type { D1DB, D1Prepared } from './boq-auth';

function normalizeRow(row: Record<string, unknown> | undefined | null): Record<string, unknown> | null {
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'bigint') {
      out[k] = Number(v);
    } else if (typeof v === 'string' && /^-?\d+$/.test(v) && v.length <= 15 && (
      k === 'version' || k === 'active' || k === 'enabled' || k === 'tested_ok' || k === 'priority' ||
      k === 'sequence' || k === 'edit_seq' || k === 'flow_version' || k === 'chunk_count' || k === 'part' ||
      k === 'byte_length' || k === 'singleton' || k === 'present' || k === 'ok' || k === 'used' ||
      k === 'total' || k === 'pending' || k === 'active_users' || k === 'evaluations' || k === 'commit_ready' ||
      k === 'mandatory' || k === 'is_gap' || k === 'allowed' || k === 'sort_order' || k === 'qty' ||
      k === 'quantity' || k === 'capacity_units' || k === 'capacity_confirmed' || k === 'village_count' ||
      k === 'row_count' || k === 'province_count' || k === 'postal_count' || k === 'cadence_days' ||
      k === 'touch_count' || k === 'probability_pct' || k === 'notice_days' || k === 'attempts' || k === 'n' ||
      k === 'count' || k === 'qualified' || k === 'converted' || k === 'disqualified' || k === 'nurture' || k === 'overdue_nurture' || k === 'new_leads' || k === 'contacted' || k === 'won' || k === 'calls' || k === 'emails' || k === 'meetings' || k === 'follow_ups' || k === 'revision' || k.endsWith('_version') || k.endsWith('_cents') || k.endsWith('_idr') || k.endsWith('_count') || k.endsWith('_seq') || k.endsWith('_leads') || k.startsWith('total_') || k === 'rowid'
    )) {
      out[k] = Number(v);
    } else if (typeof v === 'boolean' && (k === 'used' || k === 'ok' || k === 'present')) {
      out[k] = v ? 1 : 0;
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function translateSQLiteToPostgres(sql: string): string {
  let idx = 0;
  let out = sql.replace(/\?/g, () => `$${++idx}`);
  out = out
    .replace(/\$(\d+)(\s+IS\s+(?:NOT\s+)?NULL\b)/gi, 'CAST($$$1 AS TEXT)$2')
    .replace(/\$(\d+)(\s*(?:=|!=|<>)\s*'(?:[^']|'')*')/gi, 'CAST($$$1 AS TEXT)$2')
    .replace(/\$(\d+)(\s*(?:=|!=|<>)\s*-?\d+(?:\.\d+)?\b)/gi, 'CAST($$$1 AS BIGINT)$2')
    .replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\s+([a-zA-Z0-9_"]+)\s*(\([^)]+\))?\s*VALUES\s*(\([^;]+\))/gi,
      'INSERT INTO $1 $2 VALUES $3 ON CONFLICT DO NOTHING')
    .replace(/\bround\s*\(\s*avg\s*\(\s*json_extract\s*\(([^)]+)\)\s*\)\s*,\s*(\d+)\s*\)/gi,
      'round(avg((json_extract($1))::numeric), $2)')
    .replace(/\bsum\s*\(\s*json_extract\s*\(([^)]+)\)\s*-\s*coalesce\s*\(\s*json_extract\s*\(([^)]+)\)\s*,\s*0\s*\)\s*\)/gi,
      'sum((json_extract($1))::numeric - coalesce((json_extract($2))::numeric, 0))')
    .replace(/\bsum\s*\(\s*json_extract\s*\(([^)]+)\)\s*\)/gi,
      'sum((json_extract($1))::numeric)');
  return out;
}

type ScopedQuery=(sql:string,args?:unknown[])=>Promise<{rows:Record<string,unknown>[];rowCount?:number|null}>;
type QueryExecutor = {
  camsScope?: <T>(scope:CamsTransactionScope,expected:CamsTransactionScope,authorize:(query:ScopedQuery)=>Promise<boolean>,work:(query:ScopedQuery)=>Promise<T>)=>Promise<T>;
  personalReport?: (scope:ReportScope,command:ReportCommand)=>Promise<{rows:Record<string,unknown>[];rowCount?:number|null}>;
  entityBatch?: (scope:EntityScope, statements:{sql:string;args:unknown[]}[])=>Promise<{rows:Record<string,unknown>[];rowCount?:number|null}[]>;
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
  exec(sql: string): Promise<unknown>;
  batch(statements: { sql: string; args: unknown[] }[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }[]>;
};

const globalPg = globalThis as unknown as {
  __rticorePgExecutorPromiseV3?: Promise<QueryExecutor> | null;
};

async function ensureSchema(exec: QueryExecutor, schemaSQL: string): Promise<void> {
  if (!schemaSQL) return;
  try {
    const check = await exec.query('SELECT COUNT(*) AS n FROM rticore_members');
    const count = Number(check.rows?.[0]?.n ?? 0);
    if (count > 0) return;
  } catch {
    // Table does not exist yet; apply full schema
  }
  await exec.exec(schemaSQL);
}

async function createExecutor(): Promise<QueryExecutor> {
  const hostinger = process.env.RTICORE_RUNTIME === 'hostinger';
  const camsRehearsalRequested = process.env.CAMS_FINANCE_SCOPED_REHEARSAL === 'true';
  if(camsRehearsalRequested&&!camsScopedRehearsalAllowed(process.env))throw Error('CAMS_SCOPED_REHEARSAL_UNAVAILABLE');
  const pgUrl = hostinger ? validateHostingerConfig(process.env).toString() : process.env.DATABASE_URL || process.env.POSTGRES_URL;

  if (pgUrl) {
    const schemaPath = path.join(process.cwd(), 'rticore_postgresql_schema.sql');
    const schemaSQL = fs.existsSync(schemaPath) ? fs.readFileSync(schemaPath, 'utf8') : '';
    type PgPool = {
      query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
      query(config: SingleQueryConfig): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
      connect(): Promise<{query: PgPool['query']; release(error?: Error):void}>;
    };
    // A literal require lets Next.js trace the native PostgreSQL driver into standalone output.
    // Keep the package server-external and load only on the PostgreSQL execution path.
    const pgMod = require('pg') as {
      Pool: new (opts: { connectionString: string; ssl?: { rejectUnauthorized: boolean }; connectionTimeoutMillis?: number; max?: number }) => PgPool;
    };
    const pool = new pgMod.Pool({ connectionString: pgUrl, ...(hostinger ? {ssl: {rejectUnauthorized:true}, connectionTimeoutMillis:10000, max:5} : {}) });
    const exec: QueryExecutor = {
      camsScope: (scope,expected,authorize,work) => executeCamsScopedTransaction(pool,scope,expected,authorize,work),
      query: (text, params) => hostinger || camsRehearsalRequested ? executeUnscopedQuery(pool,text,params) : pool.query(text,params),
      exec: (sql) => { if(hostinger || camsRehearsalRequested)throw Error('HOSTED_UNSCOPED_EXEC_DISABLED'); return pool.query(sql); },
      batch: (statements) => executeAtomicBatch(pool,statements),
      entityBatch: (scope,statements) => executeAuthorizedEntityBatch(pool,scope,statements),
      personalReport: (scope,command) => executePersonalReport(pool,scope,command),
    };
    // Hosted schema changes are operator-controlled, not request-time DDL.
    if(hostinger){
      await exec.query('SELECT 1 FROM rticore_members LIMIT 1');
      return exec;
    }
    // Disposable rehearsal runs against the reviewed, pre-migrated CI schema.
    // Never replay generated legacy triggers here: that would overwrite native guards (0056).
    if(camsRehearsalRequested){
      const id=await exec.query('SELECT current_database() AS db,current_user AS role,session_user AS login');
      if(id.rows.length!==1||id.rows[0].db!=='cams_docking_ci'||id.rows[0].role!=='cams_ci'||id.rows[0].login!=='cams_ci')throw Error('CAMS_SCOPED_REHEARSAL_UNAVAILABLE');
      await exec.query('SELECT 1 FROM rticore_members LIMIT 1');
      return exec;
    }
    await ensureSchema(exec, schemaSQL);
    // Business-rule triggers generated from the SQLite migrations; idempotent.
    const triggersPath = path.join(process.cwd(), 'rticore_postgresql_triggers.sql');
    if (fs.existsSync(triggersPath)) await exec.exec(fs.readFileSync(triggersPath, 'utf8'));
    return exec;
  }

  if(process.env.RTICORE_RUNTIME==='hostinger')throw Error('External PostgreSQL is mandatory');
  type WorkerResponse = {
    id: number;
    ok: boolean;
    rows?: Record<string, unknown>[];
    rowCount?: number;
    batchResults?: { rows: Record<string, unknown>[]; rowCount?: number }[];
    error?: string;
  };
  type NodeWorker = {
    postMessage(msg: unknown): void;
    on(event: 'message', cb: (msg: WorkerResponse) => void): void;
    on(event: 'error', cb: (err: Error) => void): void;
  };
  type WorkerThreadsMod = {
    Worker: new (filename: string, options?: { workerData?: unknown }) => NodeWorker;
  };

  const proc = process as unknown as { getBuiltinModule?: (id: string) => unknown };
  const wt = (proc.getBuiltinModule?.('node:worker_threads') ||
    (await import(/* webpackIgnore: true */ 'node:worker_threads' as string))) as WorkerThreadsMod;

  const root = process.cwd();
  const dataDir = process.env.PGLITE_DATA_DIR || path.join(root, '.pgdata');
  const workerPath = path.join(root, 'scripts', 'postgres-worker.mjs');
  const worker = new wt.Worker(workerPath, { workerData: { root, dataDir } });

  let seq = 0;
  const pending = new Map<number, { resolve: (v: WorkerResponse) => void; reject: (e: Error) => void }>();

  worker.on('message', (msg: WorkerResponse) => {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) entry.resolve(msg);
    else entry.reject(new Error(msg.error || 'PostgreSQL worker error'));
  });

  worker.on('error', (err: Error) => {
    for (const [, entry] of pending) entry.reject(err);
    pending.clear();
  });

  const callWorker = (payload: Record<string, unknown>): Promise<WorkerResponse> =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, ...payload });
    });

  return {
    query: async (sql, params) => {
      const res = await callWorker({ type: 'query', sql, params });
      return { rows: res.rows || [], rowCount: res.rowCount ?? 0 };
    },
    exec: async (sql) => {
      await callWorker({ type: 'exec', sql });
    },
    batch: async (statements) => {
      const res = await callWorker({ type: 'batch', statements });
      return res.batchResults || [];
    },
  };
}

function getExecutor(): Promise<QueryExecutor> {
  if (!globalPg.__rticorePgExecutorPromiseV3) {
    globalPg.__rticorePgExecutorPromiseV3 = createExecutor().catch((err) => {
      globalPg.__rticorePgExecutorPromiseV3 = null;
      throw err;
    });
  }
  return globalPg.__rticorePgExecutorPromiseV3;
}

class PostgresPrepared implements D1Prepared {
  public readonly sql: string;
  public args: (string | number | null)[] = [];

  constructor(sql: string, args: (string | number | null)[] = [], private readonly scopedQuery?:ScopedQuery) {
    this.sql = sql;
    this.args = args;
  }

  bind(...args: (string | number | null)[]): D1Prepared {
    return new PostgresPrepared(this.sql, args,this.scopedQuery);
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }> {
    const query=this.scopedQuery??(await getExecutor()).query;
    const pgSql = translateSQLiteToPostgres(this.sql);
    const res = await query(pgSql, this.args);
    const results = res.rows.map((r) => normalizeRow(r) as T);
    return { results, success: true };
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const query=this.scopedQuery??(await getExecutor()).query;
    const pgSql = translateSQLiteToPostgres(this.sql);
    const res = await query(pgSql, this.args);
    if (!res.rows.length) return null;
    const row = normalizeRow(res.rows[0]);
    if (column !== undefined) return (row ? row[column] : null) as T | null;
    return row as T;
  }

  async run(): Promise<{ success: boolean; meta?: { changes: number; last_row_id: number } }> {
    const query=this.scopedQuery??(await getExecutor()).query;
    const pgSql = translateSQLiteToPostgres(this.sql);
    const res = await query(pgSql, this.args);
    return { success: true, meta: { changes: res.rowCount ?? 0, last_row_id: 0 } };
  }
}

export class PostgresD1Adapter implements D1DB {
  prepare(query: string): D1Prepared {
    return new PostgresPrepared(query);
  }

  async batch(statements: D1Prepared[]): Promise<unknown[]> {
    const exec = await getExecutor();
    const mapped = statements.map((stmt) => {
      const s = stmt as PostgresPrepared;
      return { sql: translateSQLiteToPostgres(s.sql), args: s.args };
    });
    const results = await exec.batch(mapped);
    return results.map((res) => ({
      success: true,
      results: (res.rows || []).map(normalizeRow),
      meta: { changes: res.rowCount ?? 0, last_row_id: 0 },
    }));
  }
}

export function getLocalPostgresDB(): D1DB {
  return new PostgresD1Adapter();
}

/** Native business IAM only. Explicit opt-in by a reviewed server-owned service.
 * No fallback to unscoped execution or SQLite/PGlite. All statements are bound
 * to the same authorized transaction. Never accept SQL from request payloads.
 */
export async function executeNativeEntityBatch(scope:EntityScope,statements:{sql:string;args:unknown[]}[]){
  if(process.env.RTICORE_RUNTIME!=='hostinger'||process.env.RTICORE_AUTH_MODE!=='business')throw Error('NATIVE_ENTITY_SCOPE_UNAVAILABLE');
  const exec=await getExecutor();
  if(!exec.entityBatch)throw Error('NATIVE_ENTITY_SCOPE_UNAVAILABLE');
  return (await exec.entityBatch(scope,statements)).map(res=>({rows:res.rows.map(normalizeRow),rowCount:res.rowCount??0}));
}

export async function executeNativePersonalReport(scope:ReportScope,command:ReportCommand){
 if(process.env.RTICORE_RUNTIME!=='hostinger'||process.env.RTICORE_AUTH_MODE!=='business')throw Error('NATIVE_REPORT_SCOPE_UNAVAILABLE');
 const exec=await getExecutor();
 if(!exec.personalReport)throw Error('NATIVE_REPORT_SCOPE_UNAVAILABLE');
 const result=await exec.personalReport(scope,command);
 return {results:result.rows.map(normalizeRow),success:true};
}

/** Disposable scoped rehearsal adapter: no fallback to unscoped or worker execution. */
export async function executeLocalCamsRehearsal<T>(scope:CamsTransactionScope,authorize:(query:ScopedQuery)=>Promise<boolean>,work:(db:D1DB)=>Promise<T>){
 if(!camsScopedRehearsalAllowed(process.env))throw Error('CAMS_SCOPED_REHEARSAL_UNAVAILABLE');
 const expected={tenant:'defendit360',source:process.env.CAMS_FINANCE_SOURCE_TENANT_ID??'',entity:process.env.CAMS_FINANCE_LEGAL_ENTITY_ID??''};
 const exec=await getExecutor();
 if(!exec.camsScope)throw Error('CAMS_SCOPED_REHEARSAL_UNAVAILABLE');
 return exec.camsScope(scope,expected,async query=>{
  const id=await query('SELECT current_database() AS db,current_user AS role,session_user AS login');
  if(id.rows.length!==1||id.rows[0].db!=='cams_docking_ci'||id.rows[0].role!=='cams_ci'||id.rows[0].login!=='cams_ci')return false;
  return authorize(query);
 },query=>work({
  prepare:sql=>new PostgresPrepared(sql,[],query),
  async batch(){throw Error('CAMS_SCOPED_BATCH_UNAVAILABLE');}
 }));
}
