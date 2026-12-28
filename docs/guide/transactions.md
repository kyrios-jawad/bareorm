---
title: Transactions
description: Run PostgreSQL transactions in BareORM with automatic repository participation, savepoints, isolation levels and retries after deadlocks.
---

# Transactions

Everything inside the callback succeeds together or is undone together.

```ts
import { BaseRepository, createDatabase } from 'bareorm';

interface Account { id: number; owner: string; balance: number }

class AccountRepository extends BaseRepository<Account> {
  protected tableName = 'accounts';
  protected fillables = ['owner', 'balance'];
}

const db = createDatabase(process.env.DATABASE_URL!, { account: AccountRepository });

await db.transaction(async () => {
  await db.account.update({ where: { id: 1 }, data: { balance: { decrement: 50 } } });
  await db.account.update({ where: { id: 2 }, data: { balance: { increment: 50 } } });
});
```

If the callback throws, the transaction is rolled back and the error reaches your code. The value that the callback returns becomes the result of `transaction`.

## You do not pass the transaction around

Repositories notice that they are running inside a transaction and use its connection. A function that updates an account works the same way inside a transaction and outside one, without an extra parameter.

This follows the asynchronous call, not the `db` object. A request that is being handled at the same moment is not pulled into the transaction.

## Nested transactions

A transaction inside another one is a savepoint. It can fail without undoing the work around it.

```ts
await db.transaction(async () => {
  await db.account.create({ data: { owner: 'Ada', balance: 100 } });

  try {
    await db.transaction(async () => {
      await db.account.create({ data: { owner: 'Bob', balance: 0 } });
      throw new Error('Changed my mind about Bob');
    });
  } catch {
    // Ada is still saved when the outer transaction commits.
  }
});
```

## Isolation and retries

```ts
await db.transaction(
  async () => {
    const account = await db.account.findUniqueOrThrow({ where: { id: 1 } });
    if (account.balance < 10) throw new Error('Not enough money');
    await db.account.update({ where: { id: 1 }, data: { balance: { decrement: 10 } } });
  },
  { isolation: 'serializable', attempts: 3 },
);
```

PostgreSQL stops one of two transactions when they deadlock or cannot be put in order. With `attempts`, BareORM runs the callback again, up to that many times in total. Keep work outside the database, such as sending an email, out of a callback that may run twice.

`readOnly: true` starts a transaction that cannot write.
