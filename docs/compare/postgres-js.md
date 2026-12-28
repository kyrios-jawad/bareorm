---
title: BareORM and postgres.js
description: BareORM and postgres.js compared. When a PostgreSQL driver is enough, what an ORM adds, and how the two differ in typing, relations and p99 latency.
---

# BareORM and postgres.js

These two do different jobs. postgres.js is a driver: you write SQL in a tagged template, and it sends the query and returns the rows. BareORM is an ORM that contains a driver of its own, so it can also write the SQL for you.

They share several ideas about speed. Both prepare queries automatically, and both can send several queries over one connection without waiting for each reply. The useful question is how much SQL you want to write yourself.

This page describes postgres.js 4.4.0.

## Reading rows

::: code-group

```ts [BareORM]
import { BaseRepository, createDatabase, sql } from 'bareorm';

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

const adults = await db.user.findMany({
  where: { age: { gte: 18 } },
  orderBy: { name: 'asc' },
  take: 10,
});
```

```ts [postgres.js]
import postgres, { type ISql } from 'postgres';

interface User { id: number; email: string; name: string; age: number }
interface Post {
  id: number;
  user_id: number;
  title: string;
  views: number;
}

const sql = postgres(process.env.DATABASE_URL!);

const adults = await sql<User[]>`
  SELECT * FROM users WHERE age >= ${18} ORDER BY name LIMIT ${10}
`;
```

:::

There is less to set up with postgres.js, and any SQL works from the first line. The type in `sql<User[]>` is a promise that you make for each query. In BareORM you describe the row once. After that, column names in filters are checked, and choosing columns with `select` narrows the result type.

## Optional filters

::: code-group

```ts [BareORM]
async function search(name?: string, minAge?: number) {
  return db.user.findMany({
    where: { name: { contains: name }, age: { gte: minAge } },
  });
}
```

```ts [postgres.js]
async function search(name?: string, minAge?: number) {
  return sql<User[]>`
    SELECT * FROM users
    WHERE true
    ${name === undefined ? sql`` : sql`AND strpos(name, ${name}) > 0`}
    ${minAge === undefined ? sql`` : sql`AND age >= ${minAge}`}
  `;
}
```

:::

BareORM skips a filter whose value is `undefined`. In postgres.js you put the query together from fragments, which is safe, because the values are still sent separately.

## Writing rows

::: code-group

```ts [BareORM]
const ada = await db.user.create({
  data: { email: 'ada@example.com', name: 'Ada', age: 36 },
});

await db.post.createMany({
  data: [
    { user_id: ada.id, title: 'First' },
    { user_id: ada.id, title: 'Second' },
  ],
});
```

```ts [postgres.js]
const [ada] = await sql<[User]>`
  INSERT INTO users ${sql({ email: 'ada@example.com', name: 'Ada', age: 36 })}
  RETURNING *
`;

const drafts = [
  { user_id: ada.id, title: 'First' },
  { user_id: ada.id, title: 'Second' },
];
await sql`INSERT INTO posts ${sql(drafts, 'user_id', 'title')}`;
```

:::

postgres.js sends one parameter for each value, and a PostgreSQL statement can hold 65,535 of them. BareORM sends one array for each column, so a large insert does not reach that limit.

## Related rows

::: code-group

```ts [BareORM]
const withPosts = await db.user.findMany({ include: { posts: true } });
```

```ts [postgres.js]
const people = await sql<User[]>`SELECT * FROM users`;
const theirPosts = await sql<Post[]>`
  SELECT * FROM posts WHERE user_id IN ${sql(people.map((user) => user.id))}
`;

const byUser = Map.groupBy(theirPosts, (post) => post.user_id);
const withPosts = people.map((user) => ({
  ...user,
  posts: byUser.get(user.id) ?? [],
}));
```

:::

This is where an ORM saves the most code. Both versions run the same two queries.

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

```ts [postgres.js]
async function rename(sql: ISql, id: number, name: string) {
  await sql`UPDATE users SET name = ${name} WHERE id = ${id}`;
}

await sql.begin(async (sql) => {
  await rename(sql, ada.id, 'Ada Lovelace');
  await sql`DELETE FROM posts WHERE user_id = ${ada.id}`;
});
```

:::

postgres.js gives you a separate `sql` for the transaction, and every helper has to use that one. BareORM's repositories find the transaction on their own.

## Raw SQL in BareORM

You do not give up SQL by using BareORM. It has a tagged template too, with the same protection for values.

```ts
const { rows } = await db.execute<{ name: string; total: number }>(sql`
  SELECT u.name, count(*)::int AS total
  FROM users u JOIN posts p ON p.user_id = u.id
  WHERE p.views >= ${100}
  GROUP BY u.id
`);
```

## Performance

<BenchVersus against="postgresjs" />

postgres.js is very fast, and this is the closest comparison on the site. BareORM does more for each call, since it builds the SQL and shapes the result, and makes up for it by reading numbers and dates in binary. The [benchmark page](../benchmarks) has the method and its limits.

## Which one to choose

postgres.js is the better choice if you:

- like writing SQL and do not need help with it
- need `COPY`, `LISTEN` and `NOTIFY`, or a live stream of changes, which BareORM does not have
- run on Cloudflare Workers
- want a driver that has been tested through PgBouncer in transaction mode

BareORM is the better choice if you:

- want column names and results checked without typing every query
- load related rows often
- want migrations in the same package
- want protection from an update or delete that has lost its condition
