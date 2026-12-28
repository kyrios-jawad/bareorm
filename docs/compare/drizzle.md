---
title: BareORM and Drizzle
description: BareORM and Drizzle ORM compared for PostgreSQL. Table definitions, queries, relations, joins, transactions, migrations and p99 latency, side by side.
---

# BareORM and Drizzle

Drizzle and BareORM both keep close to SQL, and both work without generating a client. If you know Drizzle, you can already read BareORM's [SQL builder](../guide/sql).

They differ in three main ways. BareORM adds repositories for everyday reads and writes. It has its own PostgreSQL driver, where Drizzle runs on one that you install. And you write its migrations yourself, where Drizzle generates them from your tables.

This page describes Drizzle 0.45.4, with the postgres.js driver. Version 1.0 is a release candidate, and it changes how relations are defined.

## Describing a table

In Drizzle, a table is an object that lists every column with its database type. In BareORM, it is a class with an interface for the row. The column types live in the migration.

::: code-group

```ts [BareORM]
import {
  BaseRepository, count, createDatabase, desc, eq, gt, table,
} from 'bareorm';

interface User { id: number; email: string; name: string; age: number }
interface Post {
  id: number;
  user_id: number;
  title: string;
  views: number;
}

class UserRepository extends BaseRepository<User, { posts: Post[] }> {
  protected tableName = 'users';
  protected fillables = ['email', 'name', 'age'];

  protected override relations() {
    return { posts: this.hasMany(PostRepository) };
  }
}

class PostRepository extends BaseRepository<Post> {
  protected tableName = 'posts';
  protected fillables = ['user_id', 'title', 'views'];
}

const db = createDatabase(process.env.DATABASE_URL!, {
  user: UserRepository,
  post: PostRepository,
});
```

```ts [Drizzle]
import { and, count, desc, eq, gt, gte, ilike, relations, sql } from 'drizzle-orm';
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  age: integer('age').notNull(),
});

const posts = pgTable('posts', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id),
  title: text('title').notNull(),
  views: integer('views').notNull().default(0),
});

const usersRelations = relations(users, ({ many }) => ({ posts: many(posts) }));
const postsRelations = relations(posts, ({ one }) => ({
  user: one(users, { fields: [posts.userId], references: [users.id] }),
}));

const client = postgres(process.env.DATABASE_URL!);
const db = drizzle(client, {
  schema: { users, posts, usersRelations, postsRelations },
});
```

:::

Drizzle's version says more, because it is also the source for migrations. The row types follow from it, so they cannot disagree with the table object. BareORM trusts the interface you write, and it is up to you to keep it in step with the database.

## Reading rows

::: code-group

```ts [BareORM]
const adults = await db.user.findMany({
  where: { age: { gte: 18 }, name: { contains: 'ada', mode: 'insensitive' } },
  orderBy: { name: 'asc' },
  take: 10,
});
```

```ts [Drizzle]
const adults = await db
  .select()
  .from(users)
  .where(and(gte(users.age, 18), ilike(users.name, '%ada%')))
  .orderBy(users.name)
  .limit(10);
```

:::

Repository filters are plain objects. That makes them easy to build from a request or pass between functions. `contains` treats `%` and `_` as ordinary characters, while `ilike` leaves escaping them to you. When you prefer Drizzle's style, BareORM has `select`, `from`, `where` and `ilike` too.

## Writing rows

::: code-group

```ts [BareORM]
const ada = await db.user.create({
  data: { email: 'ada@example.com', name: 'Ada', age: 36 },
});

await db.post.create({ data: { user_id: ada.id, title: 'Hello' } });

await db.post.updateMany({
  where: { user_id: ada.id },
  data: { views: { increment: 1 } },
});
```

```ts [Drizzle]
const [ada] = await db
  .insert(users)
  .values({ email: 'ada@example.com', name: 'Ada', age: 36 })
  .returning();

await db.insert(posts).values({ userId: ada!.id, title: 'Hello' });

await db
  .update(posts)
  .set({ views: sql`${posts.views} + 1` })
  .where(eq(posts.userId, ada!.id));
```

:::

An update or delete without a condition changes every row in Drizzle, as it does in SQL. BareORM refuses to run it. Its repositories also write only the columns listed in `fillables`, so an unexpected key in a request body is ignored.

## Loading relations

::: code-group

```ts [BareORM]
const withPosts = await db.user.findMany({
  include: { posts: { orderBy: { views: 'desc' }, take: 3 } },
});
```

```ts [Drizzle]
const withPosts = await db.query.users.findMany({
  with: { posts: { orderBy: desc(posts.views), limit: 3 } },
});
```

:::

Drizzle loads everything in one statement, and PostgreSQL builds the nested result as JSON. BareORM sends one extra query for each relation. One statement means fewer trips to the server, which helps when the database is far away. Separate queries avoid turning every value into JSON and back.

## Joining tables

::: code-group

```ts [BareORM]
const users = table(UserRepository);
const posts = table(PostRepository);

const top = await db
  .select({ author: users.name, posts: count() })
  .from(UserRepository)
  .innerJoin(PostRepository)
  .where(gt(posts.views, 100))
  .groupBy(users.id)
  .orderBy(desc(count()));
```

```ts [Drizzle]
const top = await db
  .select({ author: users.name, posts: count() })
  .from(users)
  .innerJoin(posts, eq(posts.userId, users.id))
  .where(gt(posts.views, 100))
  .groupBy(users.id)
  .orderBy(desc(count()));
```

:::

These are nearly the same on purpose. BareORM can take the join condition from the relation between the two classes, or you can write it out. Drizzle's builder covers more of SQL, including `WITH` queries and set operations such as `UNION`. In BareORM you write those with the `sql` tag.

## Transactions

::: code-group

```ts [BareORM]
async function rename(id: number, name: string) {
  await db.user.update({ where: { id }, data: { name } });
}

await db.transaction(async () => {
  await rename(ada.id, 'Ada Lovelace');
  await db.post.deleteMany({ where: { user_id: ada.id } });
});
```

```ts [Drizzle]
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function rename(tx: Tx, id: number, name: string) {
  await tx.update(users).set({ name }).where(eq(users.id, id));
}

await db.transaction(async (tx) => {
  await rename(tx, ada!.id, 'Ada Lovelace');
  await tx.delete(posts).where(eq(posts.userId, ada!.id));
});
```

:::

With Drizzle, each function that takes part needs `tx`. If one uses `db` by mistake, that query runs outside the transaction. BareORM's repositories find the transaction themselves. Both turn nested transactions into savepoints, and BareORM can also [retry after a deadlock](../guide/transactions#isolation-and-retries).

## Migrations

Drizzle compares your table objects with the last migration and writes the SQL for you, using a separate package called `drizzle-kit`. It can also create table objects from a database that already exists.

BareORM's migrations are written by hand, with an `up` and a `down`, and the command line tool is part of the package. You write more, but each change says what it does and how to undo it.

## Performance

<BenchVersus against="drizzle" />

Most of the difference comes from prepared statements. BareORM prepares every query by itself. Drizzle does it when you call `.prepare()` on a query, which this test did not do, because each library ran with its defaults. The [benchmark page](../benchmarks) explains the method and its limits.

## Which one to choose

Drizzle is the better choice if you:

- use MySQL, SQLite or SingleStore, or a serverless driver such as Neon over HTTP
- want migrations generated from your code
- write many queries with `WITH` or `UNION` and want them typed
- need a large community and a long list of integrations

BareORM is the better choice if you:

- use PostgreSQL and want short methods for the common queries, with a SQL builder next to them
- want fast queries without preparing them by hand
- want transactions that do not need a parameter in every function
- prefer to have one package, with no driver or command line tool to add
