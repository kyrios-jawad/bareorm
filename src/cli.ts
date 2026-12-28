#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createDatabase } from './database.js';
import { Migrator } from './schema/migrator.js';

const HELP = `Usage: bareorm <command> [options]

  make:migration <name>   Create a migration file
  migrate                 Run pending migrations
  migrate:rollback        Undo the last batch (--step=n for more)
  migrate:reset           Undo every migration
  migrate:status          Show what has run

  --path=<folder>         Migration folder (default: migrations)
  --ts                    Create a TypeScript file (running it needs Node 22.18 or newer)

Connects to DATABASE_URL.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    path: { type: 'string', default: 'migrations' },
    step: { type: 'string', default: '1' },
    ts: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

function template(name: string, ts: boolean): string {
  const table = /^create_(\w+?)(?:_table)?$/.exec(name)?.[1];
  const up = table
    ? `    await schema.create('${table}', (t) => {\n      t.id();\n      t.timestamps();\n    });`
    : `    await schema.table('table_name', (t) => {\n      // t.string('column').nullable();\n    });`;
  const down = table ? `    await schema.dropIfExists('${table}');` : '    // Undo up() here.';
  const [head, foot] = ts
    ? [`import type { Migration } from 'bareorm';\n\nexport default {`, '} satisfies Migration;']
    : [`/** @type {import('bareorm').Migration} */\nexport default {`, '};'];
  return `${head}\n  async up(schema) {\n${up}\n  },\n\n  async down(schema) {\n${down}\n  },\n${foot}\n`;
}

async function makeMigration(name: string | undefined): Promise<void> {
  if (!name || !/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('Give a name such as create_users_table');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const file = join(values.path, `${stamp}_${name}.${values.ts ? 'ts' : 'mjs'}`);
  await mkdir(values.path, { recursive: true });
  await writeFile(file, template(name, values.ts), { flag: 'wx' });
  console.log(`Created ${file}`);
}

async function withMigrator(work: (migrator: Migrator) => Promise<void>): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL');
  const db = createDatabase({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    await work(new Migrator(db, { directory: values.path }));
  } finally {
    await db.close();
  }
}

const report = (verb: string, names: string[]) =>
  console.log(names.length ? names.map((name) => `${verb} ${name}`).join('\n') : 'Nothing to do');

async function main(): Promise<void> {
  const [command, name] = positionals;
  switch (values.help ? undefined : command) {
    case 'make:migration':
      return makeMigration(name);
    case 'migrate':
      return withMigrator(async (migrator) => report('Ran', await migrator.migrate()));
    case 'migrate:rollback':
      return withMigrator(async (migrator) => report('Undid', await migrator.rollback(Number(values.step))));
    case 'migrate:reset':
      return withMigrator(async (migrator) => report('Undid', await migrator.reset()));
    case 'migrate:status':
      return withMigrator(async (migrator) => {
        for (const { name, batch } of await migrator.status()) console.log(`${batch === null ? 'pending ' : `batch ${batch}`.padEnd(8)} ${name}`);
      });
    default:
      console.log(HELP);
      if (command) process.exitCode = 1;
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
