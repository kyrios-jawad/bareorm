/** An error reported by PostgreSQL. Field names match `pg`, so existing `error.code` checks keep working. */
export class DatabaseError extends Error {
  /** SQLSTATE, for example `23505` for a unique violation. */
  code?: string;
  severity?: string;
  detail?: string;
  hint?: string;
  position?: string;
  where?: string;
  schema?: string;
  table?: string;
  column?: string;
  dataType?: string;
  constraint?: string;
  routine?: string;
  /** SQL text of the failed statement. Bound values are never attached. */
  query?: string;

  constructor(message: string) {
    super(message);
    this.name = 'DatabaseError';
  }
}

/** The connection could not be opened, or was lost while a query was running. */
export class ConnectionError extends Error {
  constructor(
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ConnectionError';
  }
}

const FIELDS: Record<string, keyof DatabaseError> = {
  V: 'severity',
  C: 'code',
  D: 'detail',
  H: 'hint',
  P: 'position',
  W: 'where',
  s: 'schema',
  t: 'table',
  c: 'column',
  d: 'dataType',
  n: 'constraint',
  R: 'routine',
};

/** Reads an ErrorResponse or NoticeResponse body. */
export function parseErrorFields(b: Buffer, p: number, end: number): DatabaseError {
  const error = new DatabaseError('');
  while (p < end && b[p] !== 0) {
    const key = String.fromCharCode(b[p]!);
    const stop = b.indexOf(0, p + 1);
    const value = b.toString('utf8', p + 1, stop);
    if (key === 'M') error.message = value;
    else if (FIELDS[key]) (error as unknown as Record<string, string>)[FIELDS[key]] = value;
    p = stop + 1;
  }
  return error;
}
