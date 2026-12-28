---
title: Migrations
description: Create and change PostgreSQL tables with BareORM migrations. Covers the command line, column types, indexes, foreign keys, rollbacks and safe deploys.
---

# Migrations

A migration is a file that makes one change to the database and knows how to undo it. Keep them in version control, and every copy of the database can reach the same state.

## Commands

| Command | What it does |
| --- | --- |
| `npx bareorm make:migration create_posts_table` | Creates a file |
| `npx bareorm migrate` | Runs everything that has not run yet |
| `npx bareorm migrate:status` | Lists what has run and what is waiting |
| `npx bareorm migrate:rollback` | Undoes the last batch; `--step=2` undoes two |
| `npx bareorm migrate:reset` | Undoes everything |

The commands connect to `DATABASE_URL` and read the `migrations` folder. Use `--path=db/migrations` for another folder. Add `--ts` to `make:migration` for a TypeScript file, which needs Node.js 22.18 or newer.

## Creating a table

```ts
import { type Migration, sql } from 'bareorm';

export default {
  async up(schema) {
    await schema.create('posts', (t) => {
      t.increments();
      t.integer('user_id').constrained('users').onDelete('cascade');
      t.string('title');
      t.text('body').nullable();
      t.integer('views').default(0).check(sql`views >= 0`);
      t.boolean('published').default(false);
      t.timestamps();
      t.index(['user_id', 'published']);
    });
  },

  async down(schema) {
    await schema.drop('posts');
  },
} satisfies Migration;
```

Columns are `NOT NULL` unless you call `.nullable()`.

## Column types

| Method | PostgreSQL type |
| --- | --- |
| `increments()` | `integer` primary key that counts up |
| `id()` | `bigint` primary key that counts up |
| `foreignId(name)` | `bigint`, to point at an `id()` column |
| `string(name, length)`, `text(name)` | `varchar`, `text` |
| `smallInteger`, `integer`, `bigInteger` | `smallint`, `integer`, `bigint` |
| `decimal(name, precision, scale)` | `numeric` |
| `float`, `double` | `real`, `double precision` |
| `boolean`, `uuid`, `binary` | `boolean`, `uuid`, `bytea` |
| `json`, `jsonb` | `json`, `jsonb` |
| `date`, `time`, `timestamp` | `date`, `time`, `timestamptz` |
| `timestamps()` | `created_at` and `updated_at` |
| `enum(name, values)` | `text`, limited to the given values |
| ``column(name, sql`text[]`)`` | Any other type |

`bigint` values arrive in JavaScript as strings, because a large one does not fit in a number. Use `increments()` if you want numeric ids, or [change how they are read](./configuration#types).

`timestamps()` fills both columns when a row is created. BareORM does not update `updated_at` later unless you do.

## Changing a table

```ts
import type { Migration } from 'bareorm';

export default {
  async up(schema) {
    await schema.table('posts', (t) => {
      t.string('slug').nullable().unique();
      t.string('title', 500).change();
      t.renameColumn('body', 'content');
    });
  },

  async down(schema) {
    await schema.table('posts', (t) => {
      t.dropColumn('slug');
      t.renameColumn('content', 'body');
      t.string('title').change();
    });
  },
} satisfies Migration;
```

`change()` makes an existing column match the type, nullability and default that you write. `dropConstraint` and `dropIndex` take the full name, such as `posts_user_id_foreign`. For anything else, use `schema.raw`.

## Deploying

Each migration runs in a transaction, so one that fails leaves nothing behind. A lock stops two servers from running the same migration when they start together.

Some statements, such as `CREATE INDEX CONCURRENTLY`, are not allowed in a transaction. Turn it off for that file.

```ts
import type { Migration } from 'bareorm';

export default {
  transaction: false,

  async up(schema) {
    await schema.raw('CREATE INDEX CONCURRENTLY posts_title_index ON posts (title)');
  },

  async down(schema) {
    await schema.raw('DROP INDEX CONCURRENTLY posts_title_index');
  },
} satisfies Migration;
```

These files do not hold the lock either, so run them from one place.

To migrate from code, use the `Migrator`.

```ts
import { createDatabase, Migrator } from 'bareorm';

const db = createDatabase(process.env.DATABASE_URL!);
const ran = await new Migrator(db, { directory: 'migrations' }).migrate();
console.log(ran);
await db.close();
```
