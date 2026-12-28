---
layout: page
sidebar: false
title: "BareORM: a fast PostgreSQL ORM for TypeScript"
titleTemplate: false
description: BareORM is a fast PostgreSQL ORM for TypeScript, with typed repositories, relations, joins, transactions and migrations. No runtime dependencies.
---

<div class="home vp-doc">
<div class="hero">
<div>

<h1>A fast PostgreSQL ORM for TypeScript</h1>

<p class="lead">Describe a table with a class and get typed queries, relations and migrations. BareORM has its own database driver and nothing else to install, and it runs only the queries you ask for.</p>

<InstallCommand />

<div class="links">

[Get started](/guide/getting-started) [Benchmarks](/benchmarks) [GitHub](https://github.com/kyrios-jawad/bareorm)

</div>
</div>
<div>

```ts
class UserRepository extends BaseRepository<User, { posts: Post[] }> {
  protected tableName = 'users';
  protected fillables = ['email', 'name', 'age'];

  protected override relations() {
    return { posts: this.hasMany(PostRepository) };
  }
}

const db = createDatabase(url, { user: UserRepository });

const users = await db.user.findMany({
  where: { age: { gte: 18 } },
  include: { posts: { take: 3 } },
  orderBy: { name: 'asc' },
});
```

</div>
</div>

<div class="band wide">

<h2>Less waiting on every query</h2>

BareORM was faster than Drizzle and Prisma in all 14 of our tests. It prepares each query once, reads numbers and dates in binary, and lets reads share a connection. You do not have to turn any of it on.

<BenchGrid :only="['Find by id', '50 users with their posts', 'Insert 1,000 rows']" />

Operations per second on one laptop with a local database. [See every result, including the ones we lose](/benchmarks).

</div>

<div class="row">
<div>

<h2>Join one class to another</h2>

Once a relation links two repositories, you can join them without repeating the condition. The builder covers aggregates, subqueries and locks, and the result is typed from the columns you choose.

[SQL and joins](/guide/sql)

</div>
<div>

```ts
const rows = await db
  .select({ title: posts.title, author: users.name })
  .from(PostRepository)
  .innerJoin(UserRepository)
  .where(gt(posts.views, 100))
  .orderBy(desc(posts.views))
  .limit(10);
```

</div>
</div>

<div class="row">
<div>

<h2>Transactions without the plumbing</h2>

Code that runs inside the callback joins the transaction by itself, so you never pass a client from function to function. Nested calls become savepoints, and BareORM can retry after a deadlock.

[Transactions](/guide/transactions)

</div>
<div>

```ts
await db.transaction(async () => {
  await db.account.update({
    where: { id: from },
    data: { balance: { decrement: amount } },
  });
  await db.account.update({
    where: { id: to },
    data: { balance: { increment: amount } },
  });
}, { isolation: 'serializable', attempts: 3 });
```

</div>
</div>

<div class="row">
<div>

<h2>Migrations you can read</h2>

Each migration describes a change and how to undo it. Run them from the command line or from your own code. A lock keeps two deploys from running the same one twice.

[Migrations](/guide/migrations)

</div>
<div>

```ts
export default {
  async up(schema) {
    await schema.create('posts', (t) => {
      t.increments();
      t.integer('user_id').constrained('users').onDelete('cascade');
      t.string('title');
      t.boolean('published').default(false);
      t.timestamps();
    });
  },
  async down(schema) {
    await schema.drop('posts');
  },
} satisfies Migration;
```

</div>
</div>

<div class="band wide">

<h2>Careful with your data</h2>

An update or delete without a condition is refused. So is an option that BareORM does not recognise, because a misspelt filter should never touch a whole table. Repositories write only the columns you list, and the values in a query are always sent separately from its text.

BareORM adds nothing behind your back. If a query filters out deleted rows or sets a timestamp, that is because your code says so.

</div>

<div class="wide last">

<h2>Try it on a table you already have</h2>

You need Node.js 22 or newer and PostgreSQL. There is no schema file to write and no client to generate.

<InstallCommand />

<div class="links">

[Read the guide](/guide/getting-started) [Report a problem](https://github.com/kyrios-jawad/bareorm/issues)

</div>
</div>
</div>
