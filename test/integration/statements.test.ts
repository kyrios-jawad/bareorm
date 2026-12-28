import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import {
  alias, and, arrayContains, asc, avg, count, type Database, desc, eq, exists, gt, inArray, isNull, like, max, not, notInArray, or, sql, sum, table,
} from '../../src/index.js';
import { scratch, url } from '../support/database.js';
import { CommentRepository, createTables, type Post, PostRepository, RoleRepository, seed, type User, UserRepository } from '../support/models.js';

const users = table<User>('users');
const posts = table(PostRepository);

describe.skipIf(!url)('SQL statements', () => {
  let ctx: Awaited<ReturnType<typeof scratch>>;
  let db: Database;

  beforeAll(async () => {
    ctx = await scratch('bare_statements');
    db = ctx.native();
    await createTables(db);
  });
  afterAll(() => ctx?.drop());
  beforeEach(() => seed(db));

  it('selects', async () => {
    expect(await db.select().from(users).where(eq(users.id, 1))).toMatchObject([{ id: 1, name: 'Ada' }]);
    const rows = await db
      .select({ who: users.name, next: sql<number>`${users.age} + ${1}` })
      .from(users)
      .where(or(and(gt(users.age, 20), like(users.name, 'A%')), isNull(users.email)))
      .orderBy(desc(users.age))
      .limit(5);
    expect(rows).toEqual([{ who: 'Cyd', next: 51 }, { who: 'Ada', next: 37 }]);
    expectTypeOf(rows).toEqualTypeOf<Array<{ who: string; next: number }>>();
    expect(await db.selectDistinct({ user_id: posts.user_id }).from(posts).orderBy(asc(posts.user_id)).offset(1)).toEqual([{ user_id: 2 }]);
    expect(await db.select({ id: users.id }).from(users).where(undefined)).toHaveLength(3);
    expect(await db.$count(users, not(eq(users.id, 1)))).toBe(2);
    expect(() => eq(users.email, null as never)).toThrow('isNull()');
  });

  it('joins on a condition, or through a declared relation', async () => {
    const titles = { name: users.name, title: posts.title };
    const explicit = await db.select(titles).from(users).innerJoin(posts, eq(posts.user_id, users.id)).orderBy(posts.id);
    expect(explicit).toEqual([{ name: 'Ada', title: 'A1' }, { name: 'Ada', title: 'A2' }, { name: 'Bob', title: 'B1' }]);
    expect(await db.select(titles).from(UserRepository).innerJoin(PostRepository).orderBy(posts.id)).toEqual(explicit);
    // Only PostRepository declares this link, so it is read backwards.
    expect(await db.select().from(CommentRepository).innerJoin(PostRepository).where(eq(posts.title, 'B1'))).toEqual([{ id: 3, post_id: 3, body: 'c3' }]);
    const roles = table(RoleRepository);
    const viaPivot = db.select({ name: users.name }).from(UserRepository).innerJoin(RoleRepository).where(eq(roles.name, 'editor'));
    expect(await viaPivot.orderBy(users.id)).toEqual([{ name: 'Ada' }, { name: 'Bob' }]);

    const outer = await db.select(titles).from(users).leftJoin(posts, eq(posts.user_id, users.id)).where(isNull(posts.id));
    expect(outer).toEqual([{ name: 'Cyd', title: null }]);
    expectTypeOf(outer).toEqualTypeOf<Array<{ name: string; title: string | null }>>();
    const boss = alias(users, 'boss');
    expect(await db.select({ name: users.name, boss: boss.name }).from(users).innerJoin(boss, eq(boss.id, users.manager_id)).orderBy(users.id)).toEqual([
      { name: 'Bob', boss: 'Ada' }, { name: 'Cyd', boss: 'Ada' },
    ]);
    expect(await db.select({ n: count() }).from(users).crossJoin(posts)).toEqual([{ n: 9 }]);
    expect(() => db.select().from(UserRepository).innerJoin(UserRepository)).toThrow('Several relations');
    expect(() => db.select().from(UserRepository).innerJoin(CommentRepository)).toThrow('No relation links');
  });

  it('groups and uses subqueries', async () => {
    const totals = await db
      .select({ user: posts.user_id, n: count(), views: sum(posts.views), mean: avg(posts.views), top: max(posts.views) })
      .from(posts)
      .groupBy(posts.user_id)
      .having(gt(count(), 1));
    expect(totals).toEqual([{ user: 1, n: 2, views: '15', mean: '7.5000000000000000', top: 10 }]);
    const authors = db.select({ id: posts.user_id }).from(posts);
    expect(await db.select({ name: users.name }).from(users).where(notInArray(users.id, authors))).toEqual([{ name: 'Cyd' }]);
    const own = db.select({ one: sql`1` }).from(posts).where(eq(posts.user_id, users.id));
    expect(await db.select({ name: users.name }).from(users).where(and(exists(own), inArray(users.id, [2, 3])))).toEqual([{ name: 'Bob' }]);
    expect(await db.select().from(users).where(inArray(users.id, []))).toEqual([]);
  });

  it('writes', async () => {
    expect(await db.insert(posts).values({ title: 'X', user_id: 3 }).returning({ id: posts.id })).toEqual([{ id: 4 }]);
    expect(await db.insert(posts).values([{ title: 'Y' }, { title: 'Z' }])).toEqual({ rowCount: 2 });
    expect(await db.update(posts).set({ views: sql`${posts.views} * 3` }).where(eq(posts.id, 1)).returning()).toMatchObject([{ views: 30 }]);
    expect(await db.update(users).set({ meta: [1, 2] }).where(eq(users.id, 1)).returning({ meta: users.meta })).toEqual([{ meta: [1, 2] }]);
    expect(await db.delete(posts).where(gt(posts.id, 4))).toEqual({ rowCount: 2 });
    await expect(db.delete(posts).execute()).rejects.toThrow('WHERE conditions are required');
    await expect(db.update(posts).set({ views: 0 }).where(undefined)).rejects.toThrow('WHERE conditions are required');
    expect(await db.delete(posts).where(sql`true`)).toEqual({ rowCount: 4 });
  });

  it('resolves insert conflicts, for one row and many', async () => {
    const rows = [{ name: 'Ada!', email: 'ada@x' }, { name: 'Fay', email: 'fay@x' }];
    for (const values of [rows[0]!, rows]) {
      const result = await db.insert(users).values(values)
        .onConflictDoUpdate({ target: users.email, set: { name: sql`excluded.name`, age: 77 } }).returning();
      expect(result[0]).toMatchObject({ id: 1, name: 'Ada!', age: 77 });
    }
    expect(await db.insert(users).values(rows).onConflictDoNothing()).toEqual({ rowCount: 0 });
    expect(await db.insert(users).values(rows).onConflictDoNothing({ target: users.email })).toEqual({ rowCount: 0 });
  });

  it('streams, locks, and shares transactions with repositories', async () => {
    const ids: number[] = [];
    for await (const row of db.select({ id: users.id }).from(users).orderBy(users.id).iterator(2)) ids.push(row.id);
    expect(ids).toEqual([1, 2, 3]);
    const repository = new UserRepository(db);
    const failed = db.transaction(async (tx) => {
      await tx.select().from(users).where(eq(users.id, 1)).for('update', { skipLocked: true });
      const other = await ctx.native().select().from(users).for('update', { skipLocked: true });
      expect(other.map((user) => user.id).sort()).toEqual([2, 3]);
      await repository.create({ data: { name: 'temp' } });
      expect(await tx.$count(users)).toBe(4);
      throw new Error('undo');
    });
    await expect(failed).rejects.toThrow('undo');
    expect(await db.$count(users)).toBe(3);
  });

  it('reports a transaction PostgreSQL rolled back', async () => {
    const swallowed = db.transaction(async (tx) => {
      await tx.query('SELECT nope').catch(() => undefined);
    });
    await expect(swallowed).rejects.toThrow('was rolled back');
  });

  it('binds interpolated values and exposes named repositories', async () => {
    const evil = `'; DROP TABLE users; --`;
    expect((await db.execute(sql`SELECT ${evil} AS v, ${users.name} FROM ${sql.raw('users')} WHERE ${eq(users.id, 1)}`)).rows).toEqual([{ v: evil, name: 'Ada' }]);
    expect((await db.execute<{ ok: boolean }>(sql`SELECT ${arrayContains(sql<number[]>`ARRAY[1, 2]`, [1])} AS ok`)).rows).toEqual([{ ok: true }]);
    const named = ctx.native({}, { user: UserRepository, post: PostRepository });
    expect(await named.user.findUnique({ where: { id: 1 }, include: { posts: true } })).toMatchObject({ name: 'Ada', posts: [{}, {}] });
    expect(() => ctx.native({}, { select: UserRepository })).toThrow('already part of Database');
    const typed = () => db.select().from(PostRepository);
    expectTypeOf(typed).returns.resolves.items.toEqualTypeOf<Post>();
  });
});
