---
title: SQL and joins
description: Write typed joins, aggregates, subqueries and raw SQL for PostgreSQL with BareORM's query builder, and join two repository classes without repeating the condition.
---

# SQL and joins

Some questions are easier to ask in SQL. The statement builder follows Drizzle's style, uses the tables that you have already described, and gives each result a type.

```ts
import {
  alias, and, BaseRepository, count, createDatabase, desc, eq, gt, inArray, sql, table,
} from 'bareorm';

interface User { id: number; email: string; name: string; age: number }
interface Post {
  id: number;
  user_id: number;
  title: string;
  views: number;
  published: boolean;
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
  protected fillables = ['user_id', 'title', 'views', 'published'];
}

const db = createDatabase(process.env.DATABASE_URL!);
const users = table(UserRepository);
const posts = table(PostRepository);
```

`table` turns a repository into a set of columns, such as `users.email`. For a table without a repository, write `table<User>('users')`.

## Selecting

```ts
const adults = await db
  .select({ id: users.id, name: users.name })
  .from(users)
  .where(gt(users.age, 17))
  .orderBy(desc(users.age))
  .limit(10);
```

Without an argument, `select()` returns every column of the `from` table.

## Joining

```ts
const top = await db
  .select({ author: users.name, posts: count(), views: sql<number>`sum(${posts.views})::int` })
  .from(users)
  .innerJoin(posts, eq(posts.user_id, users.id))
  .where(and(eq(posts.published, true), gt(users.age, 17)))
  .groupBy(users.id)
  .orderBy(desc(count()));
```

`leftJoin`, `rightJoin`, `fullJoin` and `crossJoin` work the same way. After an outer join, the columns that may be missing are typed as nullable.

### Joining one class to another

If a relation already links two repositories, you do not have to write the condition again.

```ts
const rows = await db
  .select({ title: posts.title, author: users.name })
  .from(PostRepository)
  .innerJoin(UserRepository);
```

BareORM finds the relation on either class. If there is more than one, it asks you to pass the condition.

### Joining a table to itself

```ts
const older = alias(users, 'older');

await db
  .select({ name: users.name, older: older.name })
  .from(users)
  .innerJoin(older, gt(older.age, users.age));
```

## Subqueries

A query can be used inside another one.

```ts
const authors = db.select({ id: posts.user_id }).from(posts).where(eq(posts.published, true));

await db.select().from(users).where(inArray(users.id, authors));
```

## Writing

```ts
await db
  .insert(users)
  .values({ email: 'linus@example.com', name: 'Linus', age: 28 })
  .onConflictDoUpdate({ target: users.email, set: { name: sql`excluded.name` } });

const changed = await db
  .update(posts)
  .set({ views: sql`${posts.views} + 1` })
  .where(eq(posts.id, 1))
  .returning();

await db.delete(posts).where(eq(posts.published, false));
```

`update` and `delete` throw if you leave out `where`. To change every row on purpose, write ``where(sql`true`)``.

Unlike a repository, a statement can write any column. `fillables` does not apply here.

## Raw SQL

Values inside the `sql` tag are sent separately from the text, so they cannot change the meaning of the query.

```ts
const since = new Date('2026-01-01');

const { rows: recent } = await db.execute<{ day: Date }>(sql`
  SELECT day FROM generate_series(${since}::timestamptz, now(), interval '1 month') AS day
`);

const result = await db.query('SELECT count(*) FROM users WHERE age > $1', [18]);
```

::: warning
`sql.raw(text)` puts text into the query unchanged. Never pass it anything that came from a user.
:::

## Operators

| Group | Functions |
| --- | --- |
| Comparison | `eq` `ne` `gt` `gte` `lt` `lte` `between` `notBetween` `isNull` `isNotNull` |
| Text | `like` `notLike` `ilike` `notIlike` |
| Lists and arrays | `inArray` `notInArray` `arrayContains` `arrayContained` `arrayOverlaps` |
| Logic | `and` `or` `not` `exists` `notExists` |
| Totals | `count` `countDistinct` `sum` `avg` `min` `max` |
| Order | `asc` `desc` |

`and` and `or` skip `undefined`, so an optional filter can be written in place. `sum` and `avg` return text, because a total can be larger than a JavaScript number can hold exactly.

Two more methods are useful with large or contested tables. `.iterator()` reads a result in batches, and `.for('update', { skipLocked: true })` locks rows inside a transaction.
