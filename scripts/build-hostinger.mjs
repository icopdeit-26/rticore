import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { verifyHostingerSources } from './verify-hostinger-sources.mjs';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
try {
  verifyHostingerSources(root);
  console.log('[hostinger-build] Source checkout and @/* alias verified.');
} catch (error) {
  console.error('[hostinger-build] '+error.message);
  process.exit(1);
}
const env = {
  ...process.env,
  TOKIO_WORKER_THREADS: '1',
  RAYON_NUM_THREADS: '1',
  UV_THREADPOOL_SIZE: '2',
};
const result = spawnSync(process.execPath, [
  require.resolve('next/dist/bin/next'), 'build', '--webpack', ...process.argv.slice(2),
], { cwd: root, env, stdio: 'inherit' });
if (result.error) console.error(result.error);
if (result.signal) console.error('Next.js build terminated by', result.signal);
process.exitCode = result.status ?? 1;
if (process.exitCode === 0) {
  try {
    const trace = JSON.parse(readFileSync(join(root, '.next/server/app/api/business-auth/route.js.nft.json'), 'utf8'));
    if (!trace.files.some(file => file.replaceAll('\\', '/').includes('node_modules/pg/'))) throw Error('PostgreSQL driver missing from IAM route trace');
    const standalone = resolve(root, '.next/standalone');
    const entry = join(standalone, 'server.js');
    if (existsSync(entry)) {
      const runtimeRequire = createRequire(entry);
      const driver = runtimeRequire.resolve('pg');
      if (!driver.startsWith(standalone + sep) || typeof runtimeRequire('pg').Pool !== 'function') throw Error('PostgreSQL driver missing from standalone runtime');
    }
    console.log('[hostinger-build] IAM PostgreSQL runtime trace verified.');
  } catch {
    console.error('[hostinger-build] IAM PostgreSQL runtime packaging verification failed.');
    process.exitCode = 1;
  }
}
