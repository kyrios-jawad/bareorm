/** Result shape returned by `DatabaseConnection.query`. */
export interface DatabaseQueryResult {
  rows: any[];
  rowCount?: number | null;
}

/** Minimal pool client surface used for transactions. */
export interface DatabasePoolClient {
  query(query: string, params?: any[]): Promise<DatabaseQueryResult>;
  release(): void;
}

/**
 * Database adapter passed into {@link BaseRepository}.
 * A `pg` `Pool` wrapper (or any object with this shape) satisfies it.
 */
export interface DatabaseConnection {
  query(query: string, params?: any[]): Promise<DatabaseQueryResult>;
  pool: {
    connect(): Promise<DatabasePoolClient>;
  };
  /**
   * Called with the SQL text before each repository query.
   * Bound values are never passed; they can be credentials.
   */
  onQuery?(sql: string): void;
}

export interface TransactionOptions {
  isolation?: 'read committed' | 'repeatable read' | 'serializable';
  readOnly?: boolean;
  /** Runs the callback again after a deadlock or serialization failure, up to this many times in total. */
  attempts?: number;
}
