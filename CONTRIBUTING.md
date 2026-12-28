# Contributing to BareORM

Thank you for helping. Bug reports, documentation fixes and code are all welcome, and you do not need to ask before fixing something small.

For a new feature or a change to the public API, please [open a feature request](https://github.com/kyrios-jawad/bareorm/issues/new/choose) first. It is much easier to agree on the design before the code is written.

Everyone who takes part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Setting up

You need Node.js 22 or newer, [pnpm](https://pnpm.io), and PostgreSQL for the full test suite.

```sh
git clone https://github.com/kyrios-jawad/bareorm.git
cd bareorm
pnpm install
```

If you do not have PostgreSQL installed, Docker is the quickest way to get a disposable one:

```sh
docker run --rm -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17
```

## Running the checks

```sh
export TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres
pnpm check
```

`pnpm check` runs the type checker, the tests, the build, and a test of the package's public entry point. In PowerShell, set the variable with `$env:TEST_DATABASE_URL = '...'`.

Use a scratch database. The tests create and drop their own schemas. Without `TEST_DATABASE_URL`, the integration tests are skipped and only the unit tests run.

| Command | Use |
| --- | --- |
| `pnpm test:watch` | Run tests again as you edit |
| `pnpm typecheck` | Check types only |
| `pnpm docs:dev` | Preview the documentation site |
| `pnpm bench` | Time one kind of query at a time (needs `BENCH_DATABASE_URL`) |
| `pnpm bench:load` | Measure latency under steady traffic (needs `BENCH_DATABASE_URL`) |

## Where things are

```
src/
  core/         building SQL, running it, transactions
  driver/       the PostgreSQL protocol, connection pool and type conversion
  repository/   BaseRepository, relations and their types
  builder/      tables, operators, and select/insert/update/delete
  schema/       table definitions and migrations
  database.ts   createDatabase
  cli.ts        the bareorm command
test/
  unit/         tests that need no database
  integration/  tests against PostgreSQL
bench/          the benchmark
docs/           the documentation site
```

Only what `src/index.ts` exports is public. Everything else can change at any time.

## Sending a pull request

1. Create a branch from `main`.
2. Make one change per pull request. Two small ones are easier to review than one large one.
3. Add a test that fails without your change.
4. Update `docs/` if people will notice the difference.
5. Run `pnpm check`.

A few things to keep in mind while writing code:

- **No runtime dependencies.** Development dependencies are fine.
- **Do only what the caller asked.** BareORM does not add hidden filters, columns or queries.
- **Bind values, never join them into SQL.** Quote names with the helpers in `src/core/sql.ts`.
- **Measure changes to the driver.** Run `pnpm bench` before and after, and put both results in the pull request.

By contributing, you agree that your work is released under the project's [MIT licence](LICENSE).
