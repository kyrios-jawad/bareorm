---
title: Configuration
description: Connection options for BareORM, including pool size, TLS, PgBouncer, prepared statements, type parsing, error handling and query logging.
---

# Configuration

`createDatabase` takes a connection URL or an object.

```ts
import { createDatabase, DatabaseError } from 'bareorm';

const db = createDatabase({
  connectionString: process.env.DATABASE_URL,
  max: 20,
  ssl: true,
  parameters: { statement_timeout: '5s' },
});
```

Anything you leave out is read from the standard variables, such as `PGHOST`, `PGUSER` and `PGPASSWORD`.

| Option | Default | Meaning |
| --- | --- | --- |
| `connectionString` | none | `postgres://user:password@host:5432/database` |
| `host`, `port`, `user`, `password`, `database` | from the URL | Override parts of the URL. `password` can be an async function that returns a short-lived token. |
| `ssl` | `false` | `true` checks the server's certificate. Pass Node.js TLS options for a private authority. |
| `applicationName` | none | Name shown in `pg_stat_activity` |
| `parameters` | none | PostgreSQL settings applied to every connection |
| `max` | `10` | Most connections open at once |
| `idleTimeoutMs` | `30000` | Closes a connection unused for this long; `0` keeps it |
| `connectTimeoutMs` | `10000` | Gives up connecting after this long |
| `prepare` | `true` | Uses named prepared statements |
| `statementCacheSize` | `500` | Prepared statements kept on each connection |
| `pipeline` | `32` | Most queries sharing one busy connection; `1` turns sharing off |
| `types` | see below | How values are read |
| `onQuery` | none | Receives the text of each query |
| `onNotice` | none | Receives notices from the server |

## PgBouncer

In transaction mode, PgBouncer may give each query a different server connection, so a statement prepared earlier might not be there. Turn prepared statements off.

```ts
const pooled = createDatabase({
  connectionString: process.env.DATABASE_URL,
  prepare: false,
});
```

Lookups run at roughly half the speed this way. This combination has not been tested against a live PgBouncer yet, so please [report](https://github.com/kyrios-jawad/bareorm/issues) anything odd.

## Types

Dates and timestamps are read as `Date`. `bigint` and `numeric` are read as strings, because both can hold values that a JavaScript number cannot.

```ts
const numeric = createDatabase({
  connectionString: process.env.DATABASE_URL,
  types: { bigint: 'number', numeric: 'number' },
});
```

`bigint` also accepts `'bigint'`. For full control, `types.parsers` maps a PostgreSQL type number to a function that receives the text. Intervals and geometric types are returned as text.

## Errors

A `DatabaseError` carries what PostgreSQL reported. Its `code` is the standard SQLSTATE value.

```ts
try {
  await db.query('INSERT INTO users (email, name) VALUES ($1, $2)', ['ada@example.com', 'Ada']);
} catch (error) {
  if (error instanceof DatabaseError && error.code === '23505') {
    console.log('That email is taken');
  } else {
    throw error;
  }
}
```

A `ConnectionError` means that the connection could not be opened, or was lost during a query. `RecordNotFoundError` comes from repository methods that must find a row.

## Logging

```ts
const logged = createDatabase({
  connectionString: process.env.DATABASE_URL,
  onQuery: (text) => console.log(text),
});
```

The values are left out on purpose, because they may contain passwords or personal data. `db.stats` reports the number of open and idle connections, and how many callers are waiting.

## Using another driver

Repositories accept any object with a `query(sql, params)` method and a `pool` whose `connect()` returns a client. A `pg` pool fits with a small wrapper.

```ts
import pg from 'pg';
import { BaseRepository, type DatabaseConnection } from 'bareorm';

class CityRepository extends BaseRepository<{ id: number; name: string }> {
  protected tableName = 'cities';
  protected fillables = ['name'];
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const connection: DatabaseConnection = {
  query: (text, params) => pool.query(text, params),
  pool,
};

const cities = new CityRepository(connection);
```

## What is not supported

BareORM supports PostgreSQL only. It has no `COPY` or `LISTEN`/`NOTIFY`, no nested writes, and no cursor pagination in repositories.
