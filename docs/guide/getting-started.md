---
title: Getting started
description: Install BareORM, connect to PostgreSQL, create a table with a migration, and run your first typed queries in TypeScript or JavaScript.
---

# Getting started

BareORM is an ORM for PostgreSQL. You describe each table with a small class, and that class gives you typed methods for reading and writing rows. When a query needs a join or an aggregate, you write it with a SQL builder that knows the same tables.

You need Node.js 22 or newer, a project that uses ES modules (`"type": "module"` in `package.json`), and a PostgreSQL database.

## Install

::: code-group

```sh [npm]
npm install bareorm
```

```sh [pnpm]
pnpm add bareorm
```

```sh [yarn]
yarn add bareorm
```

:::

BareORM includes its own database driver, so you do not need to install `pg` or `postgres`. Types are included too.

## Create a table

Set `DATABASE_URL` to your database, then create a migration file.

```sh
npx bareorm make:migration create_users_table
```

Open the new file in `migrations/` and describe the table.

```js
/** @type {import('bareorm').Migration} */
export default {
  async up(schema) {
    await schema.create('users', (t) => {
      t.increments();
      t.string('email').unique();
      t.string('name');
      t.integer('age').default(18);
    });
  },

  async down(schema) {
    await schema.drop('users');
  },
};
```

Run it.

```sh
npx bareorm migrate
```

## Describe the table

A repository is a class for one table. `tableName` says which one. `fillables` lists the columns that your code may write through the repository.

```ts
import { BaseRepository, createDatabase } from 'bareorm';

interface User {
  id: number;
  email: string;
  name: string;
  age: number;
}

class UserRepository extends BaseRepository<User> {
  protected tableName = 'users';
  protected fillables = ['email', 'name', 'age'];
}

const db = createDatabase(process.env.DATABASE_URL!, {
  user: UserRepository,
});
```

The names in the second argument become properties, so this repository is `db.user`. The first query opens the first connection.

## Read and write rows

```ts
const ada = await db.user.create({
  data: { email: 'ada@example.com', name: 'Ada', age: 36 },
});

const adults = await db.user.findMany({
  where: { age: { gte: 18 } },
  orderBy: { name: 'asc' },
});

await db.user.update({
  where: { id: ada.id },
  data: { age: { increment: 1 } },
});
```

`adults` is typed as `User[]`. If you add `select: { name: true }`, the type narrows to `{ name: string }[]`.

Call `db.close()` when a script is finished, or when your server shuts down. It waits for running queries and then closes every connection.

```ts
await db.close();
```

## Where to go next

- [Repositories](./repositories) covers every read and write method.
- [Relations](./relations) shows how to load related rows.
- [SQL and joins](./sql) is for queries that a repository cannot express.
- [Configuration](./configuration) lists the connection options.
