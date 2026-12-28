// The same jobs written for each library, in its own style.
const url = process.env.BENCH_DATABASE_URL;
const range = (n) => Array.from({ length: n }, (_, i) => i);
export const newRow = (i) => ({ name: `Person ${i}`, email: `p${i}@example.com`, age: i % 90, active: true, created_at: new Date() });
const IDS = range(100).map((i) => 1 + i * 97);
const BULK = range(1000).map(newRow);
const COLUMNS = ['name', 'email', 'age', 'active', 'created_at'];

const groupPosts = (users, posts) => {
  const by = Map.groupBy(posts, (p) => p.user_id);
  for (const user of users) user.posts = by.get(user.id) ?? [];
  return users;
};

async function withDrizzle() {
  const t = await import('drizzle-orm/pg-core');
  const { eq, and, gte, lte, inArray, relations } = await import('drizzle-orm');
  const columns = {
    id: t.serial('id').primaryKey(), name: t.text('name'), email: t.text('email'), age: t.integer('age'),
    active: t.boolean('active'), created_at: t.timestamp('created_at', { withTimezone: true }),
  };
  const users = t.pgTable('bench_users', columns);
  const writes = t.pgTable('bench_writes', columns);
  const posts = t.pgTable('bench_posts', { id: t.serial('id').primaryKey(), user_id: t.integer('user_id'), title: t.text('title'), body: t.text('body') });
  const schema = {
    users, posts,
    usersRelations: relations(users, ({ many }) => ({ posts: many(posts) })),
    postsRelations: relations(posts, ({ one }) => ({ user: one(users, { fields: [posts.user_id], references: [users.id] }) })),
  };
  const client = (await import('postgres')).default(url, { max: 10 });
  const db = (await import('drizzle-orm/postgres-js')).drizzle(client, { schema });
  const byId = async (on, id) => (await on.select().from(users).where(eq(users.id, id)).limit(1))[0];
  const update = async (on, id, age) => (await on.update(users).set({ age }).where(eq(users.id, id)).returning())[0];
  return {
    byId: (id) => byId(db, id),
    page: (n) => db.select().from(users).where(and(eq(users.active, true), gte(users.age, 18))).orderBy(users.id).limit(n),
    join: (n) => db.select({ id: posts.id, title: posts.title, author: users.name }).from(posts).innerJoin(users, eq(users.id, posts.user_id)).where(lte(posts.id, n)),
    inList: () => db.select().from(users).where(inArray(users.id, IDS)),
    relation: () => db.query.users.findMany({ where: lte(users.id, 50), with: { posts: true } }),
    insert: async (row) => (await db.insert(writes).values(row).returning())[0],
    bulk: () => db.insert(writes).values(BULK),
    update: (id, age) => update(db, id, age),
    transaction: (id) => db.transaction(async (tx) => { await byId(tx, id); await update(tx, id, 30); }),
    close: () => client.end(),
  };
}

async function withPostgresJs() {
  const sql = (await import('postgres')).default(url, { max: 10 });
  const byId = async (on, id) => (await on`SELECT * FROM bench_users WHERE id = ${id} LIMIT 1`)[0];
  const update = async (on, id, age) => (await on`UPDATE bench_users SET age = ${age} WHERE id = ${id} RETURNING *`)[0];
  return {
    byId: (id) => byId(sql, id),
    page: (n) => sql`SELECT * FROM bench_users WHERE active = ${true} AND age >= ${18} ORDER BY id LIMIT ${n}`,
    join: (n) => sql`SELECT p.id, p.title, u.name AS author FROM bench_posts p JOIN bench_users u ON u.id = p.user_id WHERE p.id <= ${n}`,
    inList: () => sql`SELECT * FROM bench_users WHERE id IN ${sql(IDS)}`,
    relation: async () => {
      const users = await sql`SELECT * FROM bench_users WHERE id <= ${50}`;
      return groupPosts(users, await sql`SELECT * FROM bench_posts WHERE user_id = ANY(${users.map((u) => u.id)})`);
    },
    insert: async (row) => (await sql`INSERT INTO bench_writes ${sql(row, COLUMNS)} RETURNING *`)[0],
    bulk: () => sql`INSERT INTO bench_writes ${sql(BULK, COLUMNS)}`,
    update: (id, age) => update(sql, id, age),
    transaction: (id) => sql.begin(async (tx) => { await byId(tx, id); await update(tx, id, 30); }),
    close: () => sql.end(),
  };
}

async function withPrisma7() {
  const { PrismaClient } = await import('./prisma7/generated/client.ts');
  const { PrismaPg } = await import('./prisma7/node_modules/@prisma/adapter-pg/dist/index.mjs');
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 10 }) });
  return {
    byId: (id) => db.user.findUnique({ where: { id } }),
    page: (n) => db.user.findMany({ where: { active: true, age: { gte: 18 } }, orderBy: { id: 'asc' }, take: n }),
    // Prisma 7 has no join call; selecting through the relation is its way to ask for the same data.
    join: (n) => db.post.findMany({ where: { id: { lte: n } }, select: { id: true, title: true, user: { select: { name: true } } } }),
    inList: () => db.user.findMany({ where: { id: { in: IDS } } }),
    relation: () => db.user.findMany({ where: { id: { lte: 50 } }, include: { posts: true } }),
    insert: (row) => db.write.create({ data: row }),
    bulk: () => db.write.createMany({ data: BULK }),
    update: (id, age) => db.user.update({ where: { id }, data: { age } }),
    transaction: (id) =>
      db.$transaction(async (tx) => {
        await tx.user.findUnique({ where: { id } });
        await tx.user.update({ where: { id }, data: { age: 30 } });
      }),
    close: () => db.$disconnect(),
  };
}

async function withPrisma8() {
  const { createClient } = await import('./prisma8/client.mjs');
  const db = createClient(url);
  const { User, Write } = db.orm.public;
  const { bench_posts: posts, bench_users: users, bench_writes: writes } = db.sql.public;
  return {
    byId: (id) => User.first({ id }),
    page: (n) => User.where({ active: true }).where((u) => u.age.gte(18)).orderBy((u) => u.id.asc()).limit(n).all(),
    join: (n) =>
      db.query(
        posts.as('p').innerJoin(users.as('u'), (f, fns) => fns.eq(f.u.id, f.p.user_id))
          .select((f) => ({ id: f.p.id, title: f.p.title, author: f.u.name }))
          .where((f, fns) => fns.lte(f.p.id, n)).build(),
      ),
    inList: () => User.where((u) => u.id.in(IDS)).all(),
    relation: () => User.where((u) => u.id.lte(50)).include('posts').all(),
    insert: (row) => Write.create(row),
    bulk: () => db.execute(writes.insert(BULK).build()),
    update: (id, age) => User.where({ id }).updateFirst({ age }),
    transaction: (id) =>
      db.transaction(async (tx) => {
        await tx.orm.public.User.first({ id });
        await tx.orm.public.User.where({ id }).updateFirst({ age: 30 });
      }),
    close: () => db.close(),
  };
}

// BareORM with one optimisation switched off, to measure what each contributes.
const ABLATIONS = {
  'bareorm-no-prepare': { prepare: false },
  'bareorm-no-pipeline': { pipeline: 1 },
  // A custom parser makes a column travel as text.
  'bareorm-text': { types: { parsers: { 16: (t) => t === 't', 23: Number, 1184: (t) => new Date(t) } } },
  // run.mjs starts this one with code generation disabled, so rows are built by a generic loop.
  'bareorm-no-codegen': {},
};

async function withBareOrm(options) {
  const { BaseRepository, createDatabase, eq, lte, table } = await import('../dist/index.js');
  const db = createDatabase({ connectionString: url, max: 10, ...options });
  class Users extends BaseRepository {
    tableName = 'bench_users';
    fillables = COLUMNS;
    relations() {
      return { posts: this.hasMany(Posts, { foreignKey: 'user_id' }) };
    }
  }
  class Posts extends BaseRepository {
    tableName = 'bench_posts';
    fillables = ['user_id', 'title', 'body'];
    relations() {
      return { user: this.belongsTo(Users, { foreignKey: 'user_id' }) };
    }
  }
  class Writes extends BaseRepository {
    tableName = 'bench_writes';
    fillables = COLUMNS;
  }
  const users = new Users(db), writes = new Writes(db);
  const u = table(Users), p = table(Posts);
  // The first transaction switches on async-context tracking, which costs every later promise.
  await db.transaction((tx) => tx.query('SELECT 1'));
  return {
    byId: (id) => users.findUnique({ where: { id } }),
    page: (n) => users.findMany({ where: { active: true, age: { gte: 18 } }, orderBy: { id: 'asc' }, take: n }),
    join: (n) => db.select({ id: p.id, title: p.title, author: u.name }).from(p).innerJoin(u, eq(u.id, p.user_id)).where(lte(p.id, n)),
    inList: () => users.findMany({ where: { id: { in: IDS } } }),
    relation: () => users.findMany({ where: { id: { lte: 50 } }, include: { posts: true } }),
    insert: (row) => writes.create({ data: row }),
    bulk: () => writes.createMany({ data: BULK }),
    update: (id, age) => users.update({ where: { id }, data: { age } }),
    transaction: (id) =>
      db.transaction(async () => {
        await users.findUnique({ where: { id } });
        await users.update({ where: { id }, data: { age: 30 } });
      }),
    close: () => db.close(),
  };
}

const adapters = {
  drizzle: withDrizzle,
  prisma7: withPrisma7,
  prisma8: withPrisma8,
  postgresjs: withPostgresJs,
  bareorm: withBareOrm,
};

/** Opens a client and checks that it returns the right rows before anything is timed. */
export async function openClient(name) {
  const api = await (adapters[name] ?? (() => withBareOrm(ABLATIONS[name])))();
  const user = await api.byId(5);
  const loaded = await api.relation();
  const sizes = [(await api.page(100)).length, (await api.join(200)).length, (await api.inList()).length];
  if (user.id !== 5 || !(user.created_at instanceof Date)) throw new Error(`${name}: wrong row`);
  if (sizes.join() !== '100,200,100') throw new Error(`${name}: wrong count`);
  if (loaded.length !== 50 || loaded.some((u) => u.posts.length !== 5)) throw new Error(`${name}: wrong relation`);
  return api;
}
