---
title: BareORM and Prisma
description: BareORM and Prisma ORM compared for PostgreSQL. Data models, queries, relations, transactions, migrations and p99 latency for Prisma 7 and Prisma 8.
---

# BareORM and Prisma

BareORM's repositories take their method names from Prisma, so `findMany`, `include` and `upsert` mean what you expect. The approach behind them is different. Prisma starts from a file that describes your whole data model, and generates types from it. BareORM starts from a class for each table, and generates nothing.

The examples use Prisma 8, the current version. Its query API is new: calls are chained instead of passed as one object. If you like the older style from Prisma 7, BareORM is closer to it than Prisma 8 is.

## Describing your data

::: code-group

```ts [BareORM]
import { BaseRepository, count, createDatabase, desc, gt, table } from 'bareorm';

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

```prisma [Prisma 8]
// use prisma-8

capabilities {
  +postgres17
  +postgresDriver
}

model User {
  id    Int    @id @default(autoincrement())
  email String @unique
  name  String
  age   Int
  posts Post[]

  @@map("users")
}

model Post {
  id      Int    @id @default(autoincrement())
  user_id Int
  title   String
  views   Int    @default(0)
  user    User   @relation(fields: [user_id], references: [id])

  @@map("posts")
}
```

:::

Prisma's contract is easy to read, and one file shows every table and how they connect. After you change it, you run `npx prisma contract emit` to update the types.

With BareORM there is no such step, because the types are ordinary TypeScript. The cost is that nothing checks your interface against the database. If you rename a column in a migration, you rename it in the interface too.

## Reading rows

::: code-group

```ts [BareORM]
const adults = await db.user.findMany({
  where: { age: { gte: 18 }, name: { contains: 'ada', mode: 'insensitive' } },
  orderBy: { name: 'asc' },
  take: 10,
});
```

```ts [Prisma 8]
const adults = await db.orm.public.User
  .where((u) => u.age.gte(18))
  .where((u) => u.name.ilike('%ada%'))
  .orderBy((u) => u.name.asc())
  .limit(10)
  .all();
```

```ts [Prisma 7]
const adults = await prisma.user.findMany({
  where: { age: { gte: 18 }, name: { contains: 'ada', mode: 'insensitive' } },
  orderBy: { name: 'asc' },
  take: 10,
});
```

:::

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

```ts [Prisma 8]
const ada = await db.orm.public.User.create({
  email: 'ada@example.com',
  name: 'Ada',
  age: 36,
});

await db.orm.public.Post.create({ user_id: ada.id, title: 'Hello' });

await db.orm.public.Post
  .where({ user_id: ada.id })
  .updateAll((p, { fns }) => ({ views: fns.add(p.views, 1) }));
```

```ts [Prisma 7]
const ada = await prisma.user.create({
  data: { email: 'ada@example.com', name: 'Ada', age: 36 },
});

await prisma.post.create({ data: { user_id: ada.id, title: 'Hello' } });

await prisma.post.updateMany({
  where: { user_id: ada.id },
  data: { views: { increment: 1 } },
});
```

:::

Prisma can create a row and its related rows in one call. BareORM has no nested writes. You make two calls and put them in a transaction.

BareORM repositories write only the columns in `fillables`, and `updateMany` and `deleteMany` refuse to run without a condition.

## Loading relations

::: code-group

```ts [BareORM]
const withPosts = await db.user.findMany({
  include: { posts: { orderBy: { views: 'desc' }, take: 3 } },
});
```

```ts [Prisma 8]
const withPosts = await db.orm.public.User
  .include('posts', (posts) => posts.orderBy((p) => p.views.desc()).limit(3))
  .all();
```

```ts [Prisma 7]
const withPosts = await prisma.user.findMany({
  include: { posts: { orderBy: { views: 'desc' }, take: 3 } },
});
```

:::

Prisma 8 reads the relation in the same statement as the parent rows. BareORM and, by default, Prisma 7 send one more query for each relation. Rows nested two levels deep are typed in Prisma, and typed as `any` in BareORM.

Many-to-many relations need a model for the join table in Prisma 8. In BareORM you name the table in `belongsToMany`, and use `connect`, `disconnect` and `set` to change the links.

## Joining tables

::: code-group

```ts [BareORM]
const users = table(UserRepository);
const posts = table(PostRepository);

const popular = await db
  .select({ title: posts.title, author: users.name })
  .from(PostRepository)
  .innerJoin(UserRepository)
  .where(gt(posts.views, 100))
  .orderBy(desc(posts.views));
```

```ts [Prisma 8]
const { posts, users } = db.sql.public;

const popular = await db.query(
  posts.as('p')
    .innerJoin(users.as('u'), (f, fns) => fns.eq(f.u.id, f.p.user_id))
    .select((f) => ({ title: f.p.title, author: f.u.name }))
    .where((f, fns) => fns.gt(f.p.views, 100))
    .orderBy((f) => f.p.views, { direction: 'desc' })
    .build(),
);
```

:::

Prisma 7 has no join in its query API. You select through the relation, or write SQL.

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

```ts [Prisma 8]
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function rename(tx: Tx, id: number, name: string) {
  await tx.orm.public.User.where({ id }).updateFirst({ name });
}

await db.transaction(async (tx) => {
  await rename(tx, ada.id, 'Ada Lovelace');
  await tx.orm.public.Post.where({ user_id: ada.id }).deleteAll();
});
```

:::

In Prisma, a helper that belongs to the transaction has to receive `tx`. In BareORM, a repository uses the transaction it is called in, and the same helper works on its own as well.

A nested `db.transaction` also behaves differently. In BareORM it becomes a savepoint inside the outer one. In Prisma 8 it is a separate transaction that can commit even if the outer one fails, and you call `tx.transaction` when you want a savepoint.

## Migrations

Prisma compares your contract with the last known state and plans the migration for you to review. This is one of the best reasons to use it, especially when several people change the data model.

BareORM's migrations are written by hand, in the style of Laravel, with an `up` and a `down`.

## Performance

<BenchVersus against="prisma8" />

Prisma 7 is on the [benchmark page](../benchmarks), together with the method and its limits. Each library ran with its default settings.

## Which one to choose

Prisma is the better choice if you:

- want one file that shows the whole data model, with migrations planned from it
- use MySQL, SQLite, SQL Server or MongoDB; check which version supports yours
- rely on nested writes or deeply nested typed results
- want commercial support, and a product with years of production use

BareORM is the better choice if you:

- use PostgreSQL and want to install one package, with nothing to generate
- want the lowest latency from an ORM's default settings
- like Prisma 7's query style and also want typed joins
- want transactions that your existing functions join without changes
