---
title: How it works
description: Why BareORM is fast. An explanation of its PostgreSQL driver, prepared statements, binary results, pipelining and bulk inserts, with the limits of each.
---

# How it works

When you look up a row by its id, PostgreSQL finishes its part very quickly. Most of the waiting comes from the steps around it: building the SQL, sending it, having the server parse it, and turning the reply into objects. BareORM is designed to do less of that work.

It has its own driver, which speaks the PostgreSQL protocol over a socket. The ORM and the driver know about each other, and most of the speed comes from that.

The figures on this page compare BareORM with itself, with one feature turned off at a time. They come from separate runs to the [benchmarks](../benchmarks), on a database that did not wait for the disk (`fsync` off), so the totals differ.

## Each query is prepared once

The first time a connection sees a query, PostgreSQL parses it and gives it a name. After that, BareORM sends only the name and the values, and the server can reuse its plan. This happens for every query, without any setup.

<BenchPair :pairs="[['Find by id', 19559, 10023], ['Update by id', 14485, 7625]]" />

Each connection keeps up to 500 prepared queries and drops ones that have not been used recently. If a migration changes a table and makes a prepared query invalid, BareORM prepares it again and retries once. Inside a transaction it reports the error instead, because PostgreSQL has already cancelled the transaction.

## Numbers and dates arrive in binary

PostgreSQL normally sends every value as text, and the client has to parse it. A timestamp is about thirty characters. In binary it is eight bytes, and reading it takes one calculation. Large results gain the most.

<BenchPair :pairs="[['Read 5,000 rows', 296, 158], ['100 rows, 64 at once', 16350, 6966]]" />

For each set of columns, BareORM also generates a small function that builds the row directly. Column names reach that function only as quoted strings, so a strange name cannot become code. Where code generation is forbidden, an ordinary loop does the same job a little more slowly.

## Reads share a connection

A pool has a limited number of connections. When all of them are busy, a query usually waits for one to become free. BareORM can send it at once, behind a read that is already running, and the replies come back in order.

<BenchPair :pairs="[['Find by id, 64 at once', 92183, 38055], ['100 rows, 64 at once', 16350, 9961]]" />

Sharing has a risk: a slow query would hold up the ones behind it. BareORM therefore queues only behind plain reads that started less than 20 milliseconds ago. It never queues behind a write, a query that locks rows, or a transaction. This costs some speed when many inserts run at once, and postgres.js, which does share connections for writes, is faster there.

## Bulk inserts send columns, not cells

Inserting a thousand rows of five columns usually means a statement with 5,000 placeholders. BareORM sends five arrays, one for each column, and PostgreSQL turns them back into rows. The statement is the same for any number of rows, so it stays prepared.

If a column is itself an array, this does not work, and BareORM uses an ordinary `VALUES` list.

## Transactions save a round trip

`BEGIN` travels in the same packet as the first query. BareORM also checks the server's answer to `COMMIT`. PostgreSQL replies `ROLLBACK` if an earlier query failed and the error was swallowed, and in that case BareORM throws, so a lost transaction is never reported as saved.
