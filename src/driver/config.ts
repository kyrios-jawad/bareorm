import type { ConnectionOptions as TlsOptions } from 'node:tls';
import type { DatabaseError } from './errors.js';
import type { TypeOptions } from './codec.js';

export interface DatabaseOptions {
  /** `postgres://user:password@host:5432/database?sslmode=require`. Other options override its parts. */
  connectionString?: string;
  /** Host name, IP address, or a directory holding the Unix socket. Default `PGHOST` or `localhost`. */
  host?: string;
  port?: number;
  user?: string;
  password?: string | (() => string | Promise<string>);
  database?: string;
  /** `true` verifies the server certificate. Pass TLS options for a private CA. */
  ssl?: boolean | TlsOptions;
  applicationName?: string;
  /** Session settings applied on connect, such as `{ statement_timeout: '5s' }`. */
  parameters?: Record<string, string>;
  /** Most connections open at once. Default 10. */
  max?: number;
  /** Close a connection unused for this long. Default 30 000 ms; 0 keeps it. */
  idleTimeoutMs?: number;
  /** Give up connecting after this long. Default 10 000 ms. */
  connectTimeoutMs?: number;
  /**
   * Most queries in flight on one connection once every connection is busy. Default 32.
   * Only waits behind recent plain `SELECT`s; `1` turns pipelining off.
   */
  pipeline?: number;
  /** Named prepared statements. Default `true`; use `false` behind PgBouncer in transaction mode. */
  prepare?: boolean;
  /** Prepared statements kept per connection. Default 500. */
  statementCacheSize?: number;
  types?: TypeOptions;
  /** SQL text before each query. Bound values are never passed. */
  onQuery?(sql: string): void;
  onNotice?(notice: DatabaseError): void;
}

export interface ResolvedConfig {
  host: string;
  port: number;
  user: string;
  password: string | (() => string | Promise<string>) | undefined;
  database: string;
  ssl: false | TlsOptions;
  parameters: Record<string, string>;
  max: number;
  idleTimeoutMs: number;
  connectTimeoutMs: number;
  pipeline: number;
  prepare: boolean;
  statementCacheSize: number;
  onNotice: ((notice: DatabaseError) => void) | undefined;
}

function sslFromMode(mode: string | null): boolean | TlsOptions | undefined {
  switch (mode) {
    case null:
      return undefined;
    case 'disable':
      return false;
    case 'no-verify':
      return { rejectUnauthorized: false };
    case 'prefer':
    case 'require':
    case 'verify-ca':
    case 'verify-full':
      return true;
    default:
      throw new Error(`Unsupported sslmode "${mode}"`);
  }
}

function positive(name: string, value: number, min = 1): number {
  if (!Number.isInteger(value) || value < min) throw new Error(`${name} must be an integer of at least ${min}`);
  return value;
}

export function resolveConfig(options: DatabaseOptions): ResolvedConfig {
  const env = process.env;
  const url = options.connectionString ? new URL(options.connectionString) : null;
  if (url && !/^postgres(ql)?:$/.test(url.protocol)) throw new Error('connectionString must start with postgres://');
  const query = url?.searchParams;
  const part = (value: string | undefined) => (value ? decodeURIComponent(value) : undefined);

  const user = options.user ?? part(url?.username) ?? env.PGUSER ?? env.USER ?? env.USERNAME ?? 'postgres';
  const ssl = options.ssl ?? sslFromMode(query?.get('sslmode') ?? env.PGSSLMODE ?? null) ?? false;
  const host = options.host ?? query?.get('host') ?? part(url?.hostname.replace(/^\[|\]$/g, '')) ?? env.PGHOST ?? 'localhost';
  const applicationName = options.applicationName ?? query?.get('application_name') ?? env.PGAPPNAME;

  return {
    host,
    port: options.port ?? Number(url?.port || env.PGPORT || 5432),
    user,
    password: options.password ?? part(url?.password) ?? env.PGPASSWORD,
    database: options.database ?? part(url?.pathname.slice(1)) ?? env.PGDATABASE ?? user,
    ssl: ssl === true ? {} : ssl,
    parameters: { ...(applicationName ? { application_name: applicationName } : {}), ...options.parameters },
    max: positive('max', options.max ?? 10),
    idleTimeoutMs: positive('idleTimeoutMs', options.idleTimeoutMs ?? 30_000, 0),
    connectTimeoutMs: positive('connectTimeoutMs', options.connectTimeoutMs ?? 10_000),
    pipeline: positive('pipeline', options.pipeline ?? 32),
    prepare: options.prepare ?? true,
    statementCacheSize: positive('statementCacheSize', options.statementCacheSize ?? 500),
    onNotice: options.onNotice,
  };
}
