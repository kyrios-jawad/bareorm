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

Operations per second, where higher is better:

| Test | BareORM | postgres.js | Drizzle | Prisma 7 | Prisma 8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Find by id | **24,824** | 20,981 | 5,214 | 2,959 | 2,176 |
| Find by id, 64 at once | 167,138 | **186,483** | 20,621 | 20,061 | 3,995 |
| 5,000 rows | **477** | 363 | 150 | 85 | 25 |
| 50 users with their posts | **3,475** | 3,281 | 1,002 | 950 | 489 |
| Insert 1,000 rows | **238** | 199 | 40 | 18 | 56 |
| Transaction: read and update | **2,625** | 2,129 | 908 | 538 | 387 |

These come from one laptop with a local database, and each library used its default settings. BareORM was faster than Drizzle and Prisma in all 14 tests. postgres.js, which is a driver and not an ORM, was faster in three. The [benchmark page](https://kyrios-jawad.github.io/bareorm/benchmarks) has every result, the method and its limits.

## What it does not do

BareORM supports PostgreSQL only. It has no nested writes, no cursor pagination in repositories, and no `COPY` or `LISTEN`/`NOTIFY`. It is young, so expect the API to change before version 1.0.

## Contributing

Bug reports, ideas and pull requests are welcome. Read the [contributing guide](https://github.com/kyrios-jawad/bareorm/blob/main/CONTRIBUTING.md) to get set up, or [open an issue](https://github.com/kyrios-jawad/bareorm/issues/new/choose). Please report security problems [privately](https://github.com/kyrios-jawad/bareorm/security/policy).

## License

[MIT](https://github.com/kyrios-jawad/bareorm/blob/main/LICENSE)
