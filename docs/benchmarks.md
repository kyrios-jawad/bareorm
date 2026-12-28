---
title: Benchmarks
description: BareORM, postgres.js, Drizzle, Prisma 7 and Prisma 8 compared on PostgreSQL, with p50, p95, p99 and p99.9 latency, throughput, CPU and memory under load.
aside: false
---

# Benchmarks

At 2,000 requests per second, 99% of BareORM's requests finished within 4 milliseconds. Drizzle needed 16 milliseconds, and neither version of Prisma could keep up. postgres.js, which is a driver and not an ORM, was slightly ahead at 2.6 milliseconds.

At 4,000 requests per second, only BareORM and postgres.js kept up. Both were close to their limit, and postgres.js was again faster.

There are two tests. The first puts steady traffic on a small web API and measures how long requests take. The second runs one kind of query at a time, as fast as each library can go.

::: tip How to read the percentiles
p50 is the typical request: half were faster. p95 and p99 describe the slow ones. A p99 of 5 ms means that 99 of every 100 requests finished within 5 ms. Slow requests are the ones people notice, so p99 usually matters more than the average.
:::

## Under steady traffic

Each library served the same JSON API. Requests arrived at random moments, at a fixed average rate, whether or not earlier ones had finished. That is how real visitors behave.

Half of the requests read one user. The rest were lists, joins, users with their posts, updates, inserts and transactions. For latency, CPU and memory, lower is better.

<BenchLoad />

CPU is the share of one processor core used by the API process, so it can pass 100% when Node.js uses more than one thread. "Could not keep up" means that more than 2,000 requests were waiting, and the run was stopped.

## One query at a time

Choose a measurement. The best figure in each row is in bold.

BareORM handled more operations per second than Drizzle and Prisma in all 14 tests. postgres.js was ahead of BareORM in four: joins that return 200 rows, users with their posts, updates, and 64 inserts at once. The last one is the only wide gap.

<BenchTable />

"64 at once" means that 64 callers were waiting for results at the same moment. Their time includes waiting for a free connection.

Prisma 7 has no join in its query API. For the two join tests it selects the author through the relation, which it runs as two queries.

### Operations per second

<BenchGrid :only="['Find by id', 'Find by id, 64 at once', '100 rows', '50 users with their posts', 'Insert 1,000 rows', 'Transaction: read and update']" />

## How the tests work

The tables hold 10,000 users and 50,000 posts. Every library used its default settings and at most 10 connections. Drizzle ran on the postgres.js driver. Before any timing, each library had to return the correct rows.

**Steady traffic.** The API and the program that sends the requests are separate processes. Each rate ran three times per library, for five seconds after a one-second warm-up, and the order of the libraries changed each time. All of them received the same requests at the same moments. The clock starts when a request is due, not when it is sent, so time spent in a queue counts. Tests that leave this out make overloaded systems look much better than they are.

**One query at a time.** The libraries took turns in slices of 250 milliseconds, so that a change in the computer's speed affected all of them. Every query was timed, and the percentiles come from all of the slices together. Operations per second is the median slice.

A percentile appears only when at least ten samples were slower than it. Otherwise one unlucky query could decide the figure, and the table says n/a.

| | |
| --- | --- |
| Clients | postgres.js 4.4.0, Drizzle 0.45.4, Prisma 7.10.1, Prisma 8.0.1 |
| Runtime | Node.js 22.23.2 |
| Database | PostgreSQL 17.11 on the same computer, with its default settings |
| Computer | Intel Core i7-1255U, 40 GB of memory, Windows 11 |

## What to keep in mind

- **The database was local.** Across a real network, each query also waits for the wire, and the gaps for single queries become smaller.
- **Everything shared one laptop.** The database, the API and the traffic all used the same processor. A server will give different figures, and the slowest percentiles vary the most from run to run.
- **Defaults are not the limit.** Drizzle and Prisma both let you prepare queries by hand. That should bring them closer.
- **We wrote the test.** Run it on your own hardware, with queries like yours, before you decide anything.

## Run it yourself

Clone the repository and point the benchmark at an empty database. It creates tables that start with `bench_` and removes them at the end.

```sh
git clone https://github.com/kyrios-jawad/bareorm.git
cd bareorm
pnpm install
pnpm bench:prisma
export BENCH_DATABASE_URL=postgres://localhost/scratch
pnpm bench:load
pnpm bench
```

`pnpm bench:prisma` is needed once. It installs both Prisma versions and generates their clients. Set `BENCH_RATES=100,200` to choose the request rates, or `BENCH_ONLY=bareorm,drizzle` to compare fewer libraries.
