import load from '../../data/load.json';
import queries from '../../data/queries.json';

export interface Latency {
  samples: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  p999: number | null;
}
export interface QueryResult extends Latency { ops: number }
export interface LoadResult extends Latency { overloaded: boolean; failed: number; cpu: number; memory: number }

export const names = {
  bareorm: 'BareORM',
  postgresjs: 'postgres.js',
  drizzle: 'Drizzle',
  prisma7: 'Prisma 7',
  prisma8: 'Prisma 8',
};
export type Client = keyof typeof names;
export const clients = Object.keys(names) as Client[];

export const tests = queries.results as Array<{ scenario: string; by: Record<Client, QueryResult> }>;
export const loads = load.results as Array<{ rate: number; by: Record<Client, LoadResult> }>;

export const count = (value: number) => value.toLocaleString('en-US');
export const ms = (value: number | null) =>
  value === null ? 'n/a' : `${value >= 100 ? count(Math.round(value)) : Number(value.toPrecision(2))} ms`;
