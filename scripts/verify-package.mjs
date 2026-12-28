// Checks the built package the way a consumer sees it: public entry resolves,
// declarations exist, and internal files are not importable by path.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const pkg = 'bareorm';
const failures = [];

const api = await import(pkg);
for (const name of ['BaseRepository', 'createDatabase', 'Migrator', 'eq', 'sql', 'table']) {
  if (typeof api[name] !== 'function') failures.push(`${name} is not exported`);
}

const types = fileURLToPath(new URL('../dist/index.d.ts', import.meta.url));
if (!existsSync(types)) failures.push('dist/index.d.ts is missing');

for (const deep of [`${pkg}/dist/index.js`, `${pkg}/dist/core/sql.js`, `${pkg}/src/index.ts`]) {
  try {
    await import(deep);
    failures.push(`${deep} should not be importable`);
  } catch (error) {
    if (error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
  }
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('package exports ok');
