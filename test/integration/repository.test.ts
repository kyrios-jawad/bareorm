import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { BaseRepository, type DatabaseConnection, RecordNotFoundError, type Where } from '../../src/index.js';
import { scratch, url } from '../support/database.js';
import { createTables, type Post, PostRepository, seed, type User, UserRepository } from '../support/models.js';

describe.skipIf(!url).each(['native', 'viaPg'] as const)('repositories on the %s connection', (kind) => {
  let ctx: Awaited<ReturnType<typeof scratch>>;
  let db: DatabaseConnection;
  let users: UserRepository;
  let posts: PostRepository;

  beforeAll(async () => {
    ctx = await scratch(`bare_repo_${kind.toLowerCase()}`);
    db = ctx[kind]();
    users = new UserRepository(db);
    posts = new PostRepository(db);
    await createTables(db);
  });
  afterAll(() => ctx?.drop());
  beforeEach(() => seed(db));

  const names = async (where: Where<User, any>) =>
    (await users.findMany({ where, orderBy: { id: 'asc' } })).map((user) => user.name);

  it('finds', async () => {
    expect(await users.findUnique({ where: { id: 1 } })).toMatchObject({ name: 'Ada' });
    expect(await users.findUnique({ where: { email: 'bob@x' }, select: { name: true } })).toEqual({ name: 'Bob' });
    expect(await users.findUnique({ where: { id: 9 } })).toBeNull();
    expect(await users.findFirst({ orderBy: { age: 'desc' } })).toMatchObject({ name: 'Cyd' });
    await expect(users.findUniqueOrThrow({ where: { id: 9 } })).rejects.toBeInstanceOf(RecordNotFoundError);
    await expect(users.findFirstOrThrow({ where: { name: 'Zed' } })).rejects.toThrow('No matching row in "users"');
    const page = await users.findMany({ orderBy: [{ email: { sort: 'asc', nulls: 'first' } }], take: 2, skip: 1 });
    expect(page.map((user) => user.name)).toEqual(['Ada', 'Bob']);
  });

  it('filters by column', async () => {
    expect(await names({ age: { gt: 20 }, name: { startsWith: 'a', mode: 'insensitive' } })).toEqual(['Ada']);
    expect(await names({ OR: [{ age: { gt: 40 } }, { name: 'Bob' }] })).toEqual(['Bob', 'Cyd']);
    expect(await names({ email: null })).toEqual(['Cyd']);
    expect(await names({ email: { not: null } })).toEqual(['Ada', 'Bob']);
    expect(await names({ NOT: { id: { in: [1, 2] } } })).toEqual(['Cyd']);
    expect(await names({ id: { in: [] } })).toEqual([]);
    expect(await names({ id: { notIn: [] } })).toEqual(['Ada', 'Bob', 'Cyd']);
    expect(await names({ OR: [] })).toEqual([]);
    expect(await names({ age: { not: { lt: 40 } } })).toEqual(['Cyd']);
    expect(await names({ name: { equals: 'ADA', mode: 'insensitive' } })).toEqual(['Ada']);
    expect(await names({ name: { contains: '%' } })).toEqual([]);
  });

  it('filters by relation', async () => {
    expect(await names({ posts: { some: { views: { gt: 4 } } } })).toEqual(['Ada']);
    expect(await names({ posts: { none: {} } })).toEqual(['Cyd']);
    expect(await names({ posts: { every: { views: { gt: 4 } } } })).toEqual(['Ada', 'Cyd']);
    expect(await names({ posts: { every: {} } })).toEqual(['Ada', 'Bob', 'Cyd']);
    expect(await names({ manager: { name: 'Ada' } })).toEqual(['Bob', 'Cyd']);
    expect(await names({ manager: { isNot: { name: 'Ada' } } })).toEqual(['Ada']);
    expect(await names({ profile: null })).toEqual(['Bob', 'Cyd']);
    expect(await names({ roles: { some: { name: 'admin' } } })).toEqual(['Ada']);
    expect(await names({ posts: { some: { comments: { some: { body: 'c3' } } } } })).toEqual(['Bob']);
  });

  it('includes relations', async () => {
    const [ada, bob, cyd] = await users.findMany({
      include: { posts: { orderBy: { id: 'asc' } }, profile: true, roles: { orderBy: { id: 'asc' } }, manager: true, _count: true },
      orderBy: { id: 'asc' },
    });
    expect(ada!.posts.map((post) => post.title)).toEqual(['A1', 'A2']);
    expect(ada!.profile).toMatchObject({ bio: 'math' });
    expect(ada!.roles).toEqual([{ id: 1, name: 'admin', pivot_level: 9 }, { id: 2, name: 'editor', pivot_level: 3 }]);
    expect(ada!._count).toEqual({ posts: 2, profile: 1, roles: 2, manager: 0, reports: 2 });
    expect([bob!.profile, bob!.manager?.name, ada!.manager]).toEqual([null, 'Ada', null]);
    expect([cyd!.posts, cyd!.roles]).toEqual([[], []]);
    expect((await users.adults()).map((user) => user.posts.length)).toEqual([2, 0]);
  });

  it('selects columns, nested relations and limits per parent', async () => {
    const rows = await users.findMany({
      select: {
        name: true,
        _count: { select: { reports: true } },
        posts: { select: { title: true, comments: { select: { body: true }, orderBy: { id: 'asc' } } }, orderBy: { views: 'desc' }, take: 1 },
      },
      orderBy: { id: 'asc' },
    });
    // Keys needed to connect the rows were not asked for, so they are not returned.
    expect(rows).toEqual([
      { name: 'Ada', _count: { reports: 2 }, posts: [{ title: 'A1', comments: [{ body: 'c1' }, { body: 'c2' }] }] },
      { name: 'Bob', _count: { reports: 0 }, posts: [{ title: 'B1', comments: [{ body: 'c3' }] }] },
      { name: 'Cyd', _count: { reports: 0 }, posts: [] },
    ]);
    const skipped = await users.findMany({ include: { posts: { orderBy: { id: 'asc' }, skip: 1 }, roles: { orderBy: { id: 'desc' }, take: 1 } }, orderBy: { id: 'asc' } });
    expect(skipped.map((user) => [user.posts.map((p) => p.title), user.roles.map((r) => r.name)])).toEqual([[['A2'], ['editor']], [[], ['editor']], [[], []]]);
    await expect(users.findMany({ include: { nope: true } as never })).rejects.toThrow('has no relation "nope"');
    await expect(users.findMany({ include: { posts: { limit: 1 } as never } })).rejects.toThrow('has no option "limit"');
  });

  it('creates', async () => {
    expect(await users.create({ data: { name: 'Eve', meta: { tags: ['x'] }, id: 99 } })).toMatchObject({ id: 4, name: 'Eve', age: 1, meta: { tags: ['x'] } });
    expect((await users.create({ data: { name: 'Arr', meta: [1, 'two'] } })).meta).toEqual([1, 'two']);
    expect(await posts.create({ data: { title: 'new', user_id: 1 }, select: { title: true, user: { select: { name: true } } } })).toEqual({ title: 'new', user: { name: 'Ada' } });
    await expect(users.create({ data: {} })).rejects.toThrow('No valid fields');
  });

  it('creates many rows in order, atomically', async () => {
    const mixed = await users.createManyAndReturn({ data: [{ name: 'p', age: 5 }, { name: 'q' }, { name: 'r', age: 6, meta: { a: [1] } }] });
    expect(mixed.map((r) => [r.name, r.age, r.meta])).toEqual([['p', 5, null], ['q', 1, null], ['r', 6, { a: [1] }]]);
    expect(await users.createMany({ data: [] })).toEqual({ count: 0 });
    const many = Array.from({ length: 30_000 }, (_, i) => ({ name: `n"${i}\\`, age: i, email: `${i}@y` }));
    const rows = await users.createManyAndReturn({ data: many });
    expect(rows).toHaveLength(30_000);
    expect(rows[29_999]).toMatchObject({ name: 'n"29999\\', age: 29_999 });
    const clash = [{ name: 'ok', email: 'z@y' }, { name: 'dup', email: 'z@y' }];
    await expect(users.createMany({ data: clash })).rejects.toMatchObject({ code: '23505' });
    expect(await users.count({ where: { email: 'z@y' } })).toBe(0);
    expect(await users.createMany({ data: clash, skipDuplicates: true })).toEqual({ count: 1 });
  });

  it('updates and deletes', async () => {
    expect(await users.update({ where: { id: 1 }, data: { age: { increment: 4 }, name: 'Ada L' } })).toMatchObject({ age: 40, name: 'Ada L' });
    expect(await users.update({ where: { email: 'bob@x' }, data: { meta: { a: 1 } }, select: { meta: true } })).toEqual({ meta: { a: 1 } });
    await expect(users.update({ where: { id: 9 }, data: { age: 1 } })).rejects.toBeInstanceOf(RecordNotFoundError);
    await expect(users.update({ where: { manager_id: 1 }, data: { age: 0 } })).rejects.toMatchObject({ code: '21000' });
    await expect(users.delete({ where: { manager_id: 1 } })).rejects.toMatchObject({ code: '21000' });
    expect(await users.count({ where: { age: 0 } })).toBe(0);
    expect(await posts.updateMany({ where: { user: { name: 'Ada L' } }, data: { views: { multiply: 2 } } })).toEqual({ count: 2 });
    expect((await posts.updateManyAndReturn({ where: { id: 1 }, data: { views: { decrement: 1 } } }))[0]).toMatchObject({ views: 19 });
    expect(await posts.delete({ where: { id: 3 } })).toMatchObject({ title: 'B1' });
    expect(await posts.deleteMany({ where: { views: { gt: 0 } } })).toEqual({ count: 2 });
  });

  it('upserts', async () => {
    const upsert = (update: { name?: string; age?: { increment: number } }) =>
      users.upsert({ where: { email: 'ada@x' }, create: { name: 'New' }, update });
    expect(await upsert({ name: 'Ada L', age: { increment: 1 } })).toMatchObject({ id: 1, name: 'Ada L', age: 37 });
    expect(await upsert({})).toMatchObject({ id: 1, name: 'Ada L' });
    expect(await users.upsert({ where: { email: 'new@x' }, create: { name: 'New' }, update: {} })).toMatchObject({ name: 'New', email: 'new@x' });
    await expect(users.upsert({ where: {}, create: { name: 'x' }, update: {} })).rejects.toThrow('column equality');
  });

  it('aggregates and groups', async () => {
    expect(await posts.aggregate({ _sum: { views: true }, _avg: { views: true }, _max: { title: true }, _count: true })).toEqual({
      _sum: { views: 16 }, _avg: { views: 16 / 3 }, _max: { title: 'B1' }, _count: 3,
    });
    expect(await posts.aggregate({ where: { id: 0 }, _sum: { views: true } })).toEqual({ _sum: { views: null } });
    expect(await posts.groupBy({ by: 'user_id', _count: true, _sum: { views: true }, orderBy: { user_id: 'asc' } })).toEqual([
      { user_id: 1, _count: 2, _sum: { views: 15 } }, { user_id: 2, _count: 1, _sum: { views: 1 } },
    ]);
  });

  it('manages pivot rows', async () => {
    await users.connect('roles', 3, [1, 2], { level: 7 });
    expect(await users.set('roles', 3, [2, 3, 3])).toEqual({ connected: [3], disconnected: [1] });
    expect(await users.disconnect('roles', 3, [2])).toEqual({ count: 1 });
    expect((await users.findUnique({ where: { id: 3 }, include: { roles: true } }))!.roles.map((r) => r.name)).toEqual(['guest']);
    expect(await users.disconnect('roles', 1)).toEqual({ count: 2 });
  });

  it('commits, rolls back and nests transactions', async () => {
    await users.transaction(async () => {
      await users.create({ data: { name: 'T1' } });
      const inner = posts.transaction(async () => {
        await posts.create({ data: { title: 'gone' } });
        throw new Error('inner');
      });
      await expect(inner).rejects.toThrow('inner');
      expect(await posts.count({ where: { title: 'gone' } })).toBe(0);
    });
    const outer = users.transaction(async () => {
      await users.createMany({ data: [{ name: 'T2' }, { name: 'T3', age: 4 }] });
      throw new Error('outer');
    });
    await expect(outer).rejects.toThrow('outer');
    expect(await names({ name: { startsWith: 'T' } })).toEqual(['T1']);
    const readOnly = users.transaction(() => users.create({ data: { name: 'ro' } }), { readOnly: true });
    await expect(readOnly).rejects.toMatchObject({ code: '25006' });
  });

  it('runs a transaction again after a serialization failure', async () => {
    let runs = 0;
    let everyoneRead!: () => void;
    const overlap = new Promise<void>((resolve) => (everyoneRead = resolve));
    const bump = () =>
      users.transaction(async () => {
        const { age } = await users.findUniqueOrThrow({ where: { id: 1 } });
        runs++;
        if (runs === 3) everyoneRead();
        await overlap;
        await users.update({ where: { id: 1 }, data: { age: age + 1 } });
      }, { isolation: 'serializable', attempts: 10 });
    await Promise.all([bump(), bump(), bump()]);
    expect(await users.findUnique({ where: { id: 1 } })).toMatchObject({ age: 39 });
    expect(runs).toBeGreaterThan(3);
  });

  it('keeps transactions on two databases apart', async () => {
    const other = new UserRepository(ctx[kind]());
    await users.transaction(async () => {
      await users.create({ data: { name: 'private' } });
      expect(await other.count({ where: { name: 'private' } })).toBe(0);
      await other.transaction(async () => expect(await users.count({ where: { name: 'private' } })).toBe(1));
    });
  });

  it('streams with relations, and can stop early', async () => {
    const seen: string[] = [];
    for await (const user of users.stream({ include: { posts: true }, orderBy: { id: 'asc' } }, 2)) seen.push(`${user.name}:${user.posts.length}`);
    expect(seen).toEqual(['Ada:2', 'Bob:1', 'Cyd:0']);
    for await (const _ of users.stream({}, 1)) break;
    expect(await users.count()).toBe(3);
  });

  it('quotes reserved and camelCase names', async () => {
    class Orders extends BaseRepository<{ userId: number; group: string }> {
      protected tableName = 'order';
      protected fillables = ['userId', 'group'];
    }
    const orders = new Orders(db);
    expect(await orders.create({ data: { userId: 1, group: 'g' } })).toEqual({ userId: 1, group: 'g' });
    expect(await orders.findMany({ where: { userId: 1 }, orderBy: { group: 'asc' } })).toHaveLength(1);
  });

  it('types results from the arguments', () => {
    const selected = () => users.findMany({ select: { id: true, posts: { select: { title: true } }, profile: true } });
    type Selected = Awaited<ReturnType<typeof selected>>[number];
    expectTypeOf<Selected['id']>().toEqualTypeOf<number>();
    expectTypeOf<Selected['posts']>().toEqualTypeOf<Array<{ title: string }>>();
    expectTypeOf<keyof Selected>().toEqualTypeOf<'id' | 'posts' | 'profile'>();
    const included = () => users.findUnique({ where: { id: 1 }, include: { posts: true } });
    expectTypeOf<NonNullable<Awaited<ReturnType<typeof included>>>['posts']>().toEqualTypeOf<Post[]>();
    const plain = () => users.findMany();
    expectTypeOf(plain).returns.resolves.items.toEqualTypeOf<User>();
    // @ts-expect-error unknown column
    void (() => users.findMany({ where: { nope: 1 } }));
    // @ts-expect-error wrong value type
    void (() => users.findMany({ where: { age: { gt: 'x' } } }));
  });
});
