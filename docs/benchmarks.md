---
title: Benchmarks
description: BareORM compared with postgres.js, Drizzle, Prisma 7 and Prisma 8 across 14 PostgreSQL workloads, with the method, versions and limits explained.
aside: false
---

# Benchmarks

BareORM was measured against postgres.js, Drizzle and Prisma on 14 common jobs. It was faster than Drizzle and both versions of Prisma in all of them. postgres.js, which is a driver and not an ORM, was faster in three: 64 lookups at once, 64 inserts at once, and a join that returns 20 rows.

All figures are operations per second, so longer bars are better.

## Reading

<BenchGrid group="read" />

## Related data

<BenchGrid group="related" />

Prisma 7 has no join in its query API. For the two join tests it selects the author through the relation, which it runs as two queries.

## Writing

<BenchGrid group="write" />

## All results

<BenchTable />

## How the test works

Every client ran the same jobs on the same tables, with 10,000 users and 50,000 posts, using at most 10 connections. They took turns in slices of 60 milliseconds, one at a time, so that a change in the computer's speed affected all of them. Each figure is the median of 27 slices, collected in three separate runs.

Each library used its default settings. Drizzle ran on the postgres.js driver.

| | |
| --- | --- |
| Clients | postgres.js 4.4.0, Drizzle 0.45.4, Prisma 7.10.1, Prisma 8.0.1 |
| Runtime | Node.js 22.23.2 |
| Database | PostgreSQL 17.11 on the same computer, with `fsync` off |
| Computer | Intel Core i7-1255U, 40 GB of memory, Windows 11 |

## What to keep in mind

- **The database was local.** Across a real network, each query waits for the wire, and the gaps for single queries become smaller.
- **Writes were not forced to disk.** With `fsync` off, writes are faster than they would be on a production server.
- **Defaults are not the limit.** Drizzle and Prisma both let you prepare queries by hand. That should bring them closer.
- **We wrote the test.** Run it on your own hardware, with queries like yours, before you decide anything.

## Run it yourself

Clone the repository and point the benchmark at an empty database. It creates tables that start with `bench_` and removes them at the end.

```sh
git clone https://github.com/kyrios-jawad/bareorm.git
cd bareorm
pnpm install
pnpm bench:prisma
BENCH_DATABASE_URL=postgres://localhost/scratch pnpm bench
```

`pnpm bench:prisma` is needed once. It installs both Prisma versions and generates their clients.
