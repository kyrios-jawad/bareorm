---
title: Repositories
description: Find, create, update, upsert, delete, count and group PostgreSQL rows with BareORM's typed repository methods, including filters, sorting and pagination.
---

# Repositories

A repository reads and writes one table. The method names and arguments follow Prisma, so most of them will look familiar.

The examples on this page use these two classes.

```ts
import { BaseRepository, createDatabase } from 'bareorm';

interface User { id: number; email: string; name: string; age: number }
interface Post {
  id: number;
  user_id: number;
  title: string;
  views: number;
  published: boolean;
}

class UserRepository extends BaseRepository<User> {
  protected tableName = 'users';
  protected fillables = ['email', 'name', 'age'];
}

class PostRepository extends BaseRepository<Post> {
  protected tableName = 'posts';
  protected fillables = ['user_id', 'title', 'views', 'published'];
}

const db = createDatabase(process.env.DATABASE_URL!, {
  user: UserRepository,
  post: PostRepository,
});
```

Set `primaryKey` when the key column is not called `id`, and write `tableName = 'billing.invoices'` for a table in another schema. Names are quoted exactly as you write them, so `'Users'` and `'users'` are different tables.

## Finding rows

```ts
const everyone = await db.user.findMany();
const ada = await db.user.findUnique({ where: { id: 1 } });
const newest = await db.post.findFirst({ orderBy: { id: 'desc' } });
```

`findUnique` and `findFirst` return `null` when nothing matches. Their `OrThrow` versions throw a `RecordNotFoundError` instead.

### Filtering

A plain value means equality. An object holds one or more comparisons, and all of them must match.

```ts
await db.post.findMany({
  where: {
    published: true,
    views: { gte: 100, lt: 1000 },
    title: { contains: 'postgres', mode: 'insensitive' },
  },
});
```

| Filter | Matches |
| --- | --- |
| `equals`, `not` | A value, or anything but that value. `not` also accepts a nested filter. |
| `in`, `notIn` | Any value, or no value, in a list |
| `lt`, `lte`, `gt`, `gte` | Ranges |
| `contains`, `startsWith`, `endsWith` | Text. `%` and `_` are treated as ordinary characters. |
| `mode: 'insensitive'` | Ignores case for `equals` and the text filters |
| `has` | Array columns that contain a value |

Combine conditions with `AND`, `OR` and `NOT`.

```ts
await db.user.findMany({
  where: {
    OR: [{ age: { lt: 18 } }, { email: { endsWith: '@example.com' } }],
    NOT: { name: 'Ada' },
  },
});
```

`null` matches rows where the column is `NULL`. `undefined` is skipped, which makes optional filters easy to pass through.

### Sorting and paging

```ts
await db.post.findMany({
  orderBy: [{ views: 'desc' }, { id: 'asc' }],
  take: 20,
  skip: 40,
});
```

To control where `NULL` goes, write `{ sort: 'desc', nulls: 'last' }` in place of the direction.

### Choosing columns

```ts
const titles = await db.post.findMany({ select: { id: true, title: true } });
//    ^ { id: number; title: string }[]
```

### Reading a large table

`stream` reads a result in batches, so the whole table never has to fit in memory. It keeps one connection until the loop ends.

```ts
for await (const user of db.user.stream({ where: { age: { gte: 18 } } }, 500)) {
  console.log(user.email);
}
```

## Creating rows

```ts
const user = await db.user.create({
  data: { email: 'grace@example.com', name: 'Grace', age: 45 },
});

const { count } = await db.post.createMany({
  data: [
    { user_id: user.id, title: 'First post' },
    { user_id: user.id, title: 'Second post', views: 10 },
  ],
});
```

`createMany` inserts all of the rows or none of them, and a column missing from a row gets its database default. Use `createManyAndReturn` when you need the new rows back. Pass `skipDuplicates: true` to leave out rows that would break a unique index.

::: tip Only fillable columns are written
Keys that are not in `fillables` are ignored. You can pass a request body to `create` without letting a caller set `is_admin`, as long as that column is not in the list.
:::

## Updating rows

`update` changes exactly one row and returns it. It throws if no row matches, or if the filter matches more than one.

```ts
await db.user.update({
  where: { email: 'grace@example.com' },
  data: { name: 'Grace Hopper' },
});

await db.post.updateMany({
  where: { published: false },
  data: { published: true, views: { increment: 1 } },
});
```

Numbers accept `increment`, `decrement`, `multiply` and `divide`. The database does the arithmetic, so two updates at the same time do not overwrite each other. `updateManyAndReturn` returns the changed rows.

### Create or update

```ts
await db.user.upsert({
  where: { email: 'grace@example.com' },
  create: { name: 'Grace', age: 45 },
  update: { age: { increment: 1 } },
});
```

The columns in `where` need a unique index.

## Deleting rows

```ts
await db.post.delete({ where: { id: 1 } });
await db.post.deleteMany({ where: { published: false } });
```

`updateMany` and `deleteMany` refuse to run without a condition. A misspelt option such as `were` also throws, so a typing mistake cannot empty a table.

## Counting and grouping

```ts
const total = await db.post.count({ where: { published: true } });

const stats = await db.post.aggregate({
  _count: true,
  _sum: { views: true },
  _max: { views: true },
});

const perAuthor = await db.post.groupBy({
  by: 'user_id',
  _count: true,
  _avg: { views: true },
  orderBy: { user_id: 'asc' },
});
```

## Adding your own methods

A repository is an ordinary class, so queries that you use often can live next to the table they belong to.

```ts
class PublishedPosts extends PostRepository {
  popular(limit = 10) {
    return this.findMany({
      where: { published: true },
      orderBy: { views: 'desc' },
      take: limit,
    });
  }
}

const popular = await new PublishedPosts(db).popular();
```

You can construct a repository yourself, as above, which is convenient with a dependency injection container.

For raw SQL inside a repository, use `query`, `queryOne` and `execute`. `call` and `callProcedure` run database functions and procedures.

```ts
const rows = await db.post.query<{ title: string }>(
  'SELECT title FROM posts WHERE views > $1',
  [100],
);
```
