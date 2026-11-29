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
