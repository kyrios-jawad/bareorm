import { describe, expect, it } from 'vitest';
import { BaseRepository, type DatabaseConnection } from '../../src/index.js';

interface Widget { id: number; name: string; meta: unknown; age: number; deleted_at: Date | null }

class WidgetRepository extends BaseRepository<Widget> {
  protected tableName = 'widgets';
  protected fillables = ['name', 'meta', 'age', 'deleted_at'];
}

/** A stand-in for a third-party driver that records what it is asked to run. */
function recorder(rows: unknown[] = [{ id: 1, _count: 3 }]) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const logged: string[] = [];
  const query = async (sql: string, values: unknown[] = []) => {
    calls.push({ sql, values });
    return { rows, rowCount: rows.length };
  };
  let released = 0;
  const db: DatabaseConnection = {
    query,
    pool: { connect: async () => ({ query, release: () => void released++ }) },
    onQuery: (sql) => logged.push(sql),
  };
  return { widgets: new WidgetRepository(db), calls, logged, sql: () => calls.map((call) => call.sql), released: () => released };
}

describe('statements on a third-party connection', () => {
  it('compiles filters', async () => {
    const { widgets, calls } = recorder();
    await widgets.findMany({
      where: {
        name: { startsWith: '50%_', mode: 'insensitive' },
        age: { gte: 18, not: 21, in: [18, 30] },
        deleted_at: null,
        id: undefined,
        OR: [{ name: 'a' }, { name: 'b', age: 1 }],
        NOT: { age: 99 },
      },
      orderBy: { age: { sort: 'desc', nulls: 'last' } },
      take: 10,
      skip: 20,
    });
    expect(calls[0]).toEqual({
      sql:
        'SELECT * FROM widgets WHERE name ILIKE $1 AND age >= $2 AND age <> $3 AND age IN ($4, $5) AND deleted_at IS NULL' +
        ' AND ((name = $6) OR (name = $7 AND age = $8)) AND NOT (age = $9)' +
        ' ORDER BY widgets.age DESC NULLS LAST LIMIT $10 OFFSET $11',
      values: ['50\\%\\_%', 18, 21, 18, 30, 'a', 'b', 1, 99, 10, 20],
    });
  });

  it('never reports bound values to onQuery', async () => {
    const { widgets, logged } = recorder();
    await widgets.findFirst({ where: { name: 'secret-value' } });
    expect(logged).toEqual(['SELECT * FROM widgets WHERE name = $1 LIMIT $2']);
  });

  it('sends objects as JSON text and leaves dates alone', async () => {
    const { widgets, calls } = recorder();
    const at = new Date(0);
    await widgets.create({ data: { name: 'Ada', meta: { n: 1 }, deleted_at: at } });
    expect(calls[0]!.values).toEqual(['Ada', '{"n":1}', at]);
  });

  it('refuses writes without a condition, and options it does not know', async () => {
    const { widgets, calls } = recorder();
    const required = 'WHERE conditions are required';
    await expect(widgets.deleteMany({ where: {} })).rejects.toThrow(required);
    await expect(widgets.deleteMany({ where: { id: undefined } })).rejects.toThrow(required);
    await expect(widgets.updateMany({ where: {}, data: { name: 'x' } })).rejects.toThrow(required);
    await expect(widgets.findUnique({ where: {} })).rejects.toThrow(required);
    // Calls written for 0.1 must fail loudly, not match every row.
    await expect(widgets.deleteMany({ id: 1 } as never)).rejects.toThrow('has no option "id"');
    await expect(widgets.count({ name: 'x' } as never)).rejects.toThrow('has no option "name"');
    await expect(widgets.findMany({ whree: {} } as never)).rejects.toThrow('has no option "whree"');
    expect(calls).toEqual([]);
  });

  it('rejects names that are not identifiers', async () => {
    const { widgets, calls } = recorder();
    const invalid = 'Invalid SQL identifier';
    await expect(widgets.findMany({ where: { 'id = 1; drop': 1 } as never })).rejects.toThrow(invalid);
    await expect(widgets.findMany({ orderBy: { 'id; drop': 'asc' } as never })).rejects.toThrow(invalid);
    await expect(widgets.findMany({ orderBy: { id: 'asc; drop' as 'asc' } })).rejects.toThrow('Invalid order direction');
    await expect(widgets.findMany({ select: { 'id, name': true } as never })).rejects.toThrow(invalid);
    await expect(widgets.call('fn(); drop table x; --')).rejects.toThrow(invalid);
    await expect(widgets.call('public.fn', [1], ['int; select 1'])).rejects.toThrow('Invalid SQL cast');
    expect(calls).toEqual([]);
  });

  it('nests transactions with savepoints on one client', async () => {
    const { widgets, sql, released } = recorder();
    await widgets.transaction(() => widgets.transaction(() => widgets.query('SELECT 1')));
    expect(sql()).toEqual(['BEGIN', 'SAVEPOINT sp_1', 'SELECT 1', 'RELEASE SAVEPOINT sp_1', 'COMMIT']);
    expect(released()).toBe(1);
  });

  it('rolls back a failed savepoint, then the transaction', async () => {
    const { widgets, sql, released } = recorder();
    const fail = async () => {
      throw new Error('nope');
    };
    await expect(widgets.transaction(() => widgets.transaction(fail))).rejects.toThrow('nope');
    expect(sql()).toEqual(['BEGIN', 'SAVEPOINT sp_1', 'ROLLBACK TO SAVEPOINT sp_1', 'ROLLBACK']);
    expect(released()).toBe(1);
  });
});
