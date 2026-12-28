import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { ConnectionError, createDatabase, DatabaseError, table } from '../../src/index.js';
import { scratch, url } from '../support/database.js';

const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting');
};

describe.skipIf(!url)('driver', () => {
  let ctx: Awaited<ReturnType<typeof scratch>>;
  beforeAll(async () => {
    ctx = await scratch('bare_driver');
  });
  afterAll(() => ctx?.drop());

  it('decodes every common type exactly as pg does, in text and in binary', async () => {
    const values = [
      `true, false, null::bool`,
      `1::int2, '-32768'::int2, 32767::int2, '-1'::int2`,
      `'-2147483648'::int4, 2147483647::int4, 0::int4`,
      `9223372036854775807::int8, '-5'::int8, 4294967295::oid`,
      `0.1::float4, '-1.5e10'::float8, 'NaN'::float8, 'Infinity'::float8, 0.1::float8`,
      `123456789012345678901234567890.123456789::numeric, 'NaN'::numeric`,
      `'héllo ✓ 🎉'::text, ''::text, 'x'::char(5), 'v'::varchar(10), repeat('ü', 100)`,
      `'2024-02-29 12:34:56.789123+05'::timestamptz, '1969-12-31 23:59:59.9995+00'::timestamptz, '0044-03-15 00:00:00+00 BC'::timestamptz`,
      `'9999-12-31 23:59:59.999999+00'::timestamptz, 'infinity'::timestamptz, '-infinity'::timestamptz, '1500-01-01 00:00:00+00'::timestamptz`,
      `'2024-07-01 01:02:03.004'::timestamp, '1900-01-01 00:00:00'::timestamp, 'infinity'::timestamp`,
      `'2024-02-29'::date, '0001-01-01'::date, '1999-12-31'::date`,
      `'{"a":[1,2,{"b":null}]}'::json, '[1,"x"]'::jsonb, 'null'::jsonb`,
      `'\\x00ff10'::bytea, ''::bytea`,
      `'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'::uuid, '10:11:12'::time, '127.0.0.1'::inet`,
      `array[1,null,3], array['a','b "q" \\ {x}',null,'NULL',''], '{}'::int[], array[[1,2],[3,4]], array[true,false]`,
      `array['2024-01-01 00:00:00+00'::timestamptz], array['{"a":1}'::jsonb], array['\\x01'::bytea]`,
    ];
    const db = ctx.native({ max: 1 });
    const zone = (await ctx.admin.query('show timezone')).rows[0].TimeZone;
    for (const list of values) {
      const sql = `SELECT ${list.split(/, (?![^(\[{]*[)\]}])/).map((v, i) => `${v} AS c${i}`).join(', ')}`;
      const expected = (await ctx.admin.query(sql)).rows;
      expect((await db.query(sql)).rows, `text ${zone}: ${list}`).toEqual(expected);
      expect((await db.query(sql)).rows, `binary ${zone}: ${list}`).toEqual(expected);
    }
  });

  it('round-trips values, choosing arrays or JSON from the column type', async () => {
    const db = ctx.native();
    await db.query('CREATE TABLE vals (id int, t text, b bytea, j jsonb, ia int[], ta text[], ts timestamptz, big int8, ja jsonb[])');
    const at = new Date('2024-05-06T07:08:09.123Z');
    const row = {
      id: 1, t: 'quote \' " \\ ünï 🎉', b: Buffer.from([0, 1, 255]), j: [1, { a: 'x' }], ia: [1, null, 3],
      ta: ['a,b', '"q"', '\\', '', null, 'NULL'], ts: at, big: 2n ** 60n, ja: [{ a: 1 }, [1, 2]],
    };
    await db.insert(table<any>('vals')).values(row);
    const [read] = await db.select().from(table<any>('vals'));
    expect(read).toEqual({ ...row, big: String(2n ** 60n) });
    const huge = 'ß'.repeat(300_000);
    expect((await db.query('SELECT $1::text AS a, $2::text AS b', [huge, 'z'])).rows).toEqual([{ a: huge, b: 'z' }]);
    await expect(db.query('SELECT $1::timestamptz', [new Date(NaN)])).rejects.toThrow('Invalid Date');
    await expect(db.query('SELECT 1 \0')).rejects.toThrow('null byte');
    expect((await db.query('SELECT 1 AS ok')).rows).toEqual([{ ok: 1 }]);
  });

  it('reads results far larger than its buffer', async () => {
    const db = ctx.native({ max: 1 });
    const sql = `SELECT i, repeat(chr(97 + i % 26), (i * 7919) % 5000) AS s FROM generate_series(1, 5000) i`;
    for (let pass = 0; pass < 2; pass++) {
      const { rows, rowCount } = await db.query(sql);
      expect(rowCount).toBe(5000);
      expect(rows.every((r: any, k: number) => r.i === k + 1 && r.s === String.fromCharCode(97 + (r.i % 26)).repeat((r.i * 7919) % 5000))).toBe(true);
    }
  });

  it('answers concurrent queries correctly when some fail', async () => {
    const db = ctx.native({ max: 3 });
    const results = await Promise.allSettled(
      Array.from({ length: 500 }, (_, i) =>
        i % 7 === 0 ? db.query('SELECT 1 / $1::int AS n', [0]) : i % 11 === 0 ? db.query('SELECT nope') : db.query('SELECT $1::int AS n', [i]),
      ),
    );
    results.forEach((result, i) => {
      if (i % 7 === 0) expect(result).toMatchObject({ status: 'rejected', reason: { code: '22012' } });
      else if (i % 11 === 0) expect(result).toMatchObject({ status: 'rejected', reason: { code: '42703' } });
      else expect(result).toMatchObject({ value: { rows: [{ n: i }] } });
    });
    // The last connection may still be opening when fast queries are done.
    await until(async () => db.stats.idle === db.stats.total);
    expect(db.stats.waiting).toBe(0);
  });

  it('reports errors with the fields pg reports', async () => {
    const db = ctx.native();
    await db.query('CREATE TABLE uniq (email text UNIQUE)');
    await db.insert(table<{ email: string }>('uniq')).values({ email: 'a' });
    const error = await db.insert(table<{ email: string }>('uniq')).values({ email: 'a' }).catch((e) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect(error).toMatchObject({ code: '23505', constraint: 'uniq_email_key', table: 'uniq', severity: 'ERROR' });
    expect(error.query).toContain('INSERT INTO uniq');
  });

  it('survives schema changes under prepared statements', async () => {
    const db = ctx.native({ max: 1 });
    await db.query('CREATE TABLE evolving (a int)');
    await db.query('INSERT INTO evolving VALUES (1)');
    const read = () => db.query('SELECT * FROM evolving WHERE a = $1', [1]).then((r) => r.rows);
    await read();
    expect(await read()).toEqual([{ a: 1 }]);
    await db.query(`ALTER TABLE evolving ADD b text DEFAULT 'x'`);
    expect(await read()).toEqual([{ a: 1, b: 'x' }]);
    await read();
    await db.query('ALTER TABLE evolving ALTER a TYPE text');
    expect(await read()).toEqual([{ a: '1', b: 'x' }]);
    await db.query('DISCARD ALL');
    await db.query('SET search_path = bare_driver');
    expect(await Promise.all([read(), read()])).toHaveLength(2);
  });

  it('evicts prepared statements and works without them', async () => {
    const small = ctx.native({ max: 1, statementCacheSize: 2 });
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < 5; i++) expect((await small.query(`SELECT ${i} + $1::int AS n`, [1])).rows).toEqual([{ n: i + 1 }]);
    }
    expect((await small.query('SELECT count(*)::int AS n FROM pg_prepared_statements')).rows[0].n).toBeLessThanOrEqual(2);
    const plain = ctx.native({ max: 1, prepare: false });
    for (let i = 0; i < 3; i++) expect((await plain.query('SELECT $1::int[] AS n', [[i, 2]])).rows).toEqual([{ n: [i, 2] }]);
    expect((await plain.query('SELECT count(*)::int AS n FROM pg_prepared_statements')).rows).toEqual([{ n: 0 }]);
  });

  it('runs several statements at once, and never turns a column name into code', async () => {
    const db = ctx.native();
    expect((await db.query('SELECT 1 AS a; SELECT 2 AS b')).rows).toEqual([{ b: 2 }]);
    const { rows } = await db.query(`SELECT 1 AS "__proto__", 2 AS "a""];throw 1//", 3 AS "x\n'"`);
    expect(Object.keys(rows[0])).toEqual(['__proto__', 'a"];throw 1//', "x\n'"]);
    expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype);
    await expect(db.query('COPY (SELECT 1) TO STDOUT')).resolves.toBeDefined();
    await db.query('CREATE TABLE copy_target (a int)');
    await expect(db.query('COPY copy_target FROM STDIN')).rejects.toThrow();
    expect((await db.query('SELECT 1 AS a')).rows).toEqual([{ a: 1 }]);
  });

  it('honours custom type options', async () => {
    const db = ctx.native({ types: { bigint: 'number', numeric: 'number', parsers: { 1082: (text) => text } } });
    for (let i = 0; i < 2; i++) {
      expect((await db.query(`SELECT 5::int8 AS a, 1.5::numeric AS b, '2024-01-02'::date AS c, array[7::int8] AS d`)).rows).toEqual([
        { a: 5, b: 1.5, c: '2024-01-02', d: [7] },
      ]);
    }
  });

  it('fails fast when it cannot connect, and never hammers the server', async () => {
    const refused = createDatabase({ host: '127.0.0.1', port: 1, max: 2 });
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => refused.query('SELECT 1')));
    expect(results.every((r) => r.status === 'rejected' && r.reason instanceof ConnectionError)).toBe(true);
    await refused.close();
    const denied = createDatabase({ connectionString: url, password: 'wrong' });
    await expect(denied.query('SELECT 1')).rejects.toMatchObject({ code: '28P01' });
    await denied.close();
  });

  it('recovers when the server drops a connection mid-query', async () => {
    const db = ctx.native({ max: 1 });
    const pid = (await db.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const lost = db.query('SELECT pg_sleep(30)').catch((e) => e);
    const queued = db.pool.connect();
    await until(async () => (await ctx.admin.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event = $2', [pid, 'PgSleep'])).rowCount === 1);
    await ctx.admin.query('SELECT pg_terminate_backend($1)', [pid]);
    expect(await lost).toBeInstanceOf(Error);
    (await queued).release();
    expect((await db.query('SELECT 1 AS ok')).rows).toEqual([{ ok: 1 }]);
  });

  it('does not queue behind a write that waits for a lock', async () => {
    const db = ctx.native({ max: 2 });
    await db.query('CREATE TABLE locked (id int PRIMARY KEY, n int); INSERT INTO locked VALUES (1, 0)');
    const blocker = new pg.Client({ connectionString: url });
    await blocker.connect();
    await blocker.query('BEGIN; UPDATE bare_driver.locked SET n = 1');
    const write = db.query('UPDATE locked SET n = n + 1 WHERE id = $1', [1]);
    const reads = await Promise.all(Array.from({ length: 20 }, () => db.query('SELECT n FROM locked')));
    expect(reads.every((r) => r.rows[0].n === 0)).toBe(true);
    await blocker.query('COMMIT');
    await blocker.end();
    expect((await write).rowCount).toBe(1);
  });

  it('never leaks a transaction left open on a shared connection', async () => {
    const db = ctx.native({ max: 1 });
    await db.query('CREATE TABLE leak (id int)');
    await db.query('BEGIN').catch(() => undefined);
    await db.query('INSERT INTO leak VALUES (1)');
    const client = await db.pool.connect();
    await client.query('BEGIN');
    await client.query('INSERT INTO leak VALUES (2)');
    client.release();
    await expect(client.query('SELECT 1')).rejects.toThrow('released');
    expect((await db.query('SELECT id FROM leak')).rows).toEqual([{ id: 1 }]);
  });

  it('finishes queued work before closing', async () => {
    const db = ctx.native({ max: 2 });
    const work = Array.from({ length: 50 }, (_, i) => db.query('SELECT $1::int AS n', [i]));
    const closing = db.close();
    expect((await Promise.all(work)).map((r) => r.rows[0].n)).toEqual(Array.from({ length: 50 }, (_, i) => i));
    await closing;
    await expect(db.query('SELECT 1')).rejects.toThrow('closed');
  });
});
