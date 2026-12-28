<div align="center">

<img src="https://raw.githubusercontent.com/kyrios-jawad/bareorm/main/docs/public/logo.svg" alt="" width="72" height="72">

# BareORM

A fast PostgreSQL ORM for TypeScript

[![npm](https://img.shields.io/npm/v/bareorm?color=cf3518)](https://www.npmjs.com/package/bareorm)
[![CI](https://github.com/kyrios-jawad/bareorm/actions/workflows/ci.yml/badge.svg)](https://github.com/kyrios-jawad/bareorm/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/kyrios-jawad/bareorm/blob/main/LICENSE)

[Documentation](https://kyrios-jawad.github.io/bareorm/) ·
[Benchmarks](https://kyrios-jawad.github.io/bareorm/benchmarks) ·
[Contributing](https://github.com/kyrios-jawad/bareorm/blob/main/CONTRIBUTING.md)

</div>

Describe a table with a class and get typed queries, relations and migrations. BareORM includes its own PostgreSQL driver, has no runtime dependencies, and runs only the queries you ask for.

- **Repositories** with the method names you know from Prisma
- **A SQL builder** in the style of Drizzle, for joins, aggregates and subqueries
- **Relations** that you can load, filter by and join through
- **Transactions** that your repositories join automatically, with savepoints and retries
- **Migrations** with a command line tool

## Install

```sh
npm install bareorm
```

You need Node.js 22 or newer, an ES modules project, and PostgreSQL.

## Quick start

Create a table with a migration, using `npx bareorm make:migration create_users_table` and `npx bareorm migrate`, or use one you already have. Then describe it:

```ts
import { BaseRepository, createDatabase } from 'bareorm';

interface User { id: number; email: string; name: string; age: number }
interface Post { id: number; user_id: number; title: string; views: number }

class UserRepository extends BaseRepository<User, { posts: Post[] }> {
  protected tableName = 'users';
  protected fillables = ['email', 'name', 'age']; // the columns your code may write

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

Read and write rows:

```ts
const ada = await db.user.create({
  data: { email: 'ada@example.com', name: 'Ada', age: 36 },
});

const users = await db.user.findMany({
  where: { age: { gte: 18 } },
  include: { posts: { orderBy: { views: 'desc' }, take: 3 } },
});
```

Join one class to another. The relation supplies the condition:

```ts
import { desc, table } from 'bareorm';

const u = table(UserRepository);
const p = table(PostRepository);

const top = await db
  .select({ title: p.title, author: u.name })
  .from(PostRepository)
  .innerJoin(UserRepository)
  .orderBy(desc(p.views))
  .limit(10);
```

Group changes that must succeed together:

```ts
await db.transaction(async () => {
  await db.post.create({ data: { user_id: ada.id, title: 'Hello' } });
  await db.user.update({ where: { id: ada.id }, data: { age: { increment: 1 } } });
});
```

The [guide](https://kyrios-jawad.github.io/bareorm/guide/getting-started) covers the rest.

## Performance

A small web API was given steady traffic. This is the time within which 99% of requests finished, so lower is better:

| Requests per second | BareORM | postgres.js | Drizzle | Prisma 7 | Prisma 8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 500 | **1.7 ms** | 2.0 ms | 3.2 ms | 4.5 ms | 13 ms |
| 1,000 | 1.9 ms | **1.9 ms** | 3.9 ms | 8.2 ms | 420 ms |
| 2,000 | 3.6 ms | **2.6 ms** | 16 ms | fell behind | fell behind |
| 4,000 | 140 ms | **108 ms** | fell behind | fell behind | fell behind |

Operations per second, one kind of query at a time, where higher is better:

| Test | BareORM | postgres.js | Drizzle | Prisma 7 | Prisma 8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Find by id | **9,972** | 8,364 | 2,615 | 1,319 | 1,185 |
| 5,000 rows | **303** | 235 | 89 | 47 | 11 |
| 50 users with their posts | 1,935 | **1,981** | 633 | 518 | 273 |
| Insert 1,000 rows | **119** | 107 | 23 | 9 | 28 |
| Update by id | 4,055 | **4,409** | 2,207 | 1,676 | 979 |
| Transaction: read and update | **3,009** | 2,070 | 1,183 | 667 | 479 |

These come from one laptop with a local database, and each library used its default settings. BareORM was faster than Drizzle and Prisma in all 14 query tests. postgres.js, which is a driver and not an ORM, was faster in four. The [benchmark page](https://kyrios-jawad.github.io/bareorm/benchmarks) has every result, the method and its limits, and there are longer comparisons with [Prisma](https://kyrios-jawad.github.io/bareorm/compare/prisma), [Drizzle](https://kyrios-jawad.github.io/bareorm/compare/drizzle) and [postgres.js](https://kyrios-jawad.github.io/bareorm/compare/postgres-js).

## What it does not do

BareORM supports PostgreSQL only. It has no nested writes, no cursor pagination in repositories, and no `COPY` or `LISTEN`/`NOTIFY`. It is young, so expect the API to change before version 1.0.

## Contributing

Bug reports, ideas and pull requests are welcome. Read the [contributing guide](https://github.com/kyrios-jawad/bareorm/blob/main/CONTRIBUTING.md) to get set up, or [open an issue](https://github.com/kyrios-jawad/bareorm/issues/new/choose). Please report security problems [privately](https://github.com/kyrios-jawad/bareorm/security/policy).

## License

[MIT](https://github.com/kyrios-jawad/bareorm/blob/main/LICENSE)
