---
title: Comparisons
description: How BareORM compares with Prisma, Drizzle and postgres.js for PostgreSQL and TypeScript, with a feature table and advice on which one to choose.
---

# Comparisons

BareORM borrows from tools that many people already know. Its repositories read like Prisma, its SQL builder reads like Drizzle, and its migrations will look familiar if you have used Laravel. These pages show where it differs, with the same task written both ways.

- [BareORM and Prisma](./prisma)
- [BareORM and Drizzle](./drizzle)
- [BareORM and postgres.js](./postgres-js)

## At a glance

| | BareORM | Prisma 8 | Drizzle | postgres.js |
| --- | --- | --- | --- | --- |
| What it is | ORM with its own driver | ORM that uses `pg` | ORM that uses a driver you choose | Driver |
| Databases | PostgreSQL | PostgreSQL, with others in early access | PostgreSQL, MySQL, SQLite and SingleStore | PostgreSQL |
| Tables are described in | A class and an interface | A contract file | TypeScript table objects | Nothing; you type each query |
| Code to generate | None | Client types, after each change | None | None |
| Loads relations | Yes | Yes | Yes | No |
| Typed joins | Yes | Yes | Yes | No; you write the SQL |
| Migrations | You write them | Planned from the contract | Generated from the tables | None |
| In a transaction | Repositories join by themselves | You pass `tx` | You pass `tx` | You pass `sql` |

The table describes Prisma 8.0.1, Drizzle 0.45.4 and postgres.js 4.4.0.

## Which one to choose

**Choose BareORM** if you use PostgreSQL, want typed queries without a generated client, and care how long each query takes.

**Choose Prisma** if you want your whole data model in one file, with migrations worked out from it, or need a database other than PostgreSQL.

**Choose Drizzle** if you want your tables in TypeScript with migrations generated from them, or need MySQL or SQLite.

**Choose postgres.js** if you would rather write SQL yourself, or need `COPY` or `LISTEN`.

All three are older than BareORM and used by far more people. That means more answers online, more integrations, and more bugs already found. BareORM is before version 1.0, and its API may still change.
