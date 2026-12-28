import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database, eq, type Migration, Migrator, sql, table } from '../../src/index.js';
import { scratch, url } from '../support/database.js';

const migrations: Record<string, Migration> = {
  '001_users': {
    async up(schema) {
      await schema.create('users', (t) => {
        t.id();
        t.string('email').unique();
        t.string('name', 50).default("O'Brien").index();
        t.enum('role', ['admin', "it's"]).default('admin');
        t.jsonb('meta').default({ a: 1 });
        t.column('tags', sql`text[]`).default(sql`'{}'`);
        t.integer('age').nullable().check(sql`age >= 0`);
        t.timestamps();
      });
    },
    async down(schema) {
      await schema.drop('users');
    },
  },
  '002_posts': {
    async up(schema) {
      await schema.create('posts', (t) => {
        t.id();
        t.foreignId('user_id').constrained('users').onDelete('cascade');
        t.decimal('price').nullable();
        t.unique(['user_id', 'price']);
        t.index('price', { where: sql`price > 0` });
      });
    },
    async down(schema) {
      await schema.drop('posts');
    },
  },
};

const users = table<any>('users');
const posts = table<any>('posts');
const items = table<any>('items');

describe.skipIf(!url)('migrations', () => {
  let ctx: Awaited<ReturnType<typeof scratch>>;
  let db: Database;
  beforeAll(async () => {
    ctx = await scratch('bare_migrate');
    db = ctx.native();
  });
  afterAll(() => ctx?.drop());

  it('migrates in batches, reports status, and rolls back', async () => {
    const first = new Migrator(db, { migrations: { '001_users': migrations['001_users']! } });
    expect(await first.migrate()).toEqual(['001_users']);
    const all = new Migrator(db, { migrations });
    expect(await all.status()).toEqual([{ name: '001_users', batch: 1 }, { name: '002_posts', batch: null }]);
    expect(await all.migrate()).toEqual(['002_posts']);
    expect(await all.migrate()).toEqual([]);

    const [user] = await db.insert(users).values({ email: 'a' }).returning();
    expect(user).toMatchObject({ id: '1', name: "O'Brien", role: 'admin', meta: { a: 1 }, tags: [], age: null });
    await expect(db.insert(users).values({ email: 'b', role: 'nope' })).rejects.toMatchObject({ code: '23514' });
    await db.insert(posts).values({ user_id: user.id, price: '1.50' });
    await db.delete(users).where(eq(users.id, user.id));
    expect(await db.$count(posts)).toBe(0);

    expect(await all.rollback()).toEqual(['002_posts']);
    expect([await db.schema.hasTable('posts'), await db.schema.hasTable('users')]).toEqual([false, true]);
    expect(await all.reset()).toEqual(['001_users']);
  });

  it('leaves nothing behind when a migration fails', async () => {
    const migrator = new Migrator(db, {
      migrations: {
        '001_bad': {
          async up(schema) {
            await schema.create('half', (t) => t.id());
            await schema.raw('SELECT nope');
          },
        },
      },
    });
    await expect(migrator.migrate()).rejects.toThrow('Migration "001_bad" failed');
    expect(await db.schema.hasTable('half')).toBe(false);
    expect(await migrator.status()).toEqual([{ name: '001_bad', batch: null }]);
  });

  it('runs each migration once when two deploys race', async () => {
    const run = () => new Migrator(ctx.native(), { migrations, table: 'raced' }).migrate();
    expect((await Promise.all([run(), run(), run()])).flat().sort()).toEqual(['001_users', '002_posts']);
  });

  it('alters tables', async () => {
    await db.schema.create('items', (t) => {
      t.increments();
      t.string('qty').default('1');
      t.text('old');
    });
    await db.insert(items).values({ old: 'x' });
    await db.schema.table('items', (t) => {
      t.renameColumn('old', 'label');
      t.integer('qty').nullable().default(5).change();
      t.boolean('on_sale').default(false).index();
      t.unique('label', 'one_label');
    });
    await db.insert(items).values({ label: 'y' });
    expect(await db.select().from(items).orderBy(items.id)).toEqual([
      { id: 1, qty: 1, label: 'x', on_sale: false }, { id: 2, qty: 5, label: 'y', on_sale: false },
    ]);
    await db.schema.table('items', (t) => {
      t.dropConstraint('one_label');
      t.dropIndex('items_on_sale_index');
      t.dropColumn('on_sale');
    });
    expect([await db.schema.hasColumn('items', 'on_sale'), await db.schema.hasColumn('items', 'qty')]).toEqual([false, true]);
    await db.schema.rename('items', 'things');
    expect(await db.schema.hasTable('things')).toBe(true);
  });

  it('loads files in order, and can run outside a transaction', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bareorm-'));
    try {
      await writeFile(join(directory, '2_index.mjs'), `export default { transaction: false, up: (s) => s.raw('CREATE INDEX CONCURRENTLY file_a ON from_file (a)') }`);
      await writeFile(join(directory, '1_table.mjs'), `export default class { up(s) { return s.create('from_file', (t) => t.integer('a')); } }`);
      await writeFile(join(directory, 'notes.txt'), 'ignored');
      expect(await new Migrator(db, { directory, table: 'file_migrations' }).migrate()).toEqual(['1_table', '2_index']);
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});
