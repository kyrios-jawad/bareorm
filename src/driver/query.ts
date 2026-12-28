import type { RowDecoder } from './codec.js';

/** What a query resolves to. Picking it up front avoids an extra promise per layer. */
export const enum Shape {
  Result,
  Rows,
  First,
  Count,
}

/** Facts about one SQL text, shared by every connection in a pool. */
export interface Statement {
  readonly text: string;
  /** Parameter types declared by the caller, or none to let the server infer them. */
  readonly declared: readonly number[] | null;
  /** SELECT/INSERT/UPDATE/DELETE and similar, which can be prepared. */
  readonly preparable: boolean;
  /** A plain SELECT without row locks: cheap to queue behind. */
  readonly read: boolean;
  /** Parameter types, once any connection has learned them. */
  paramOids: number[] | null;
}

/** A statement prepared on one connection. */
export interface Prepared {
  readonly name: string;
  readonly head: Buffer;
  /** The server confirmed Parse. */
  parsed: boolean;
  /** Result columns are known, so rows can be requested in binary. */
  described: boolean;
  used: boolean;
  formats: Buffer | null;
  binary: RowDecoder | null;
  text: RowDecoder | null;
}

export class Query {
  rows: unknown[] = [];
  decode: RowDecoder | null = null;
  prepared: Prepared | null = null;
  /** Ran on a statement prepared earlier, so a stale plan is worth one retry. */
  reused = false;
  binary = false;
  retried = false;
  /** Only Parse and Describe; learns parameter types. */
  describeOnly = false;
  /** Resolve with the parameter types instead of running the statement. */
  probe = false;
  simple = false;
  tag = '';
  error: Error | null = null;

  constructor(
    readonly statement: Statement,
    readonly params: readonly unknown[],
    readonly shape: Shape,
    readonly resolve: (value: any) => void,
    readonly reject: (error: Error) => void,
  ) {}

  reset(): void {
    this.rows = [];
    this.decode = null;
    this.prepared = null;
    this.reused = this.binary = false;
    this.tag = '';
    this.error = null;
  }

  get rowCount(): number {
    const count = Number(this.tag.slice(this.tag.lastIndexOf(' ') + 1));
    return Number.isNaN(count) ? 0 : count;
  }

  settle(): void {
    if (this.error) {
      this.reject(this.error);
      return;
    }
    if (this.probe) {
      this.resolve(this.statement.paramOids);
      return;
    }
    switch (this.shape) {
      case Shape.Rows:
        return this.resolve(this.rows);
      case Shape.First:
        return this.resolve(this.rows.length ? this.rows[0] : null);
      case Shape.Count:
        return this.resolve(this.rowCount);
      default:
        return this.resolve({ rows: this.rows, rowCount: this.rowCount, command: this.tag.split(' ', 1)[0] });
    }
  }
}

const PREPARABLE = /^\s*(select|insert|update|delete|with|values|merge)\b/i;
const LOCKING = /\bfor\s+(update|share|no\s+key|key\s+share)\b/i;

export function describeStatement(text: string, declared: readonly number[] | null): Statement {
  if (text.includes('\0')) throw new Error('SQL text cannot contain a null byte');
  return {
    text,
    declared,
    // Several statements in one string can only run through the simple protocol.
    preparable: PREPARABLE.test(text) && !/;\s*\S/.test(text),
    read: /^\s*select\b/i.test(text) && !LOCKING.test(text),
    paramOids: null,
  };
}
