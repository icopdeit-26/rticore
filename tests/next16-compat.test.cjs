const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const nextConfig = fs.readFileSync(path.join(root, 'next.config.mjs'), 'utf8');

test('Next.js 16.5.2 security patch and React 19 use pinned matching versions', () => {
  assert.equal(pkg.dependencies.next, '16.5.2');
  assert.equal(pkg.dependencies.react, '19.2.0');
  assert.equal(pkg.dependencies['react-dom'], '19.2.0');
  assert.match(pkg.dependencies['@types/react'], /^\^19\./);
  assert.match(pkg.dependencies['@types/react-dom'], /^\^19\./);
});

test('Next.js 16 builds with webpack while custom webpack config remains', () => {
  assert.match(nextConfig, /webpack\s*:/);
  assert.equal(pkg.scripts.build, 'node scripts/build-hostinger.mjs');
  const wrapper = fs.readFileSync(path.join(root, 'scripts/build-hostinger.mjs'), 'utf8');
  assert.match(wrapper, /require\.resolve\('next\/dist\/bin\/next'\),\s*'build',\s*'--webpack'/);
  assert.match(wrapper, /spawnSync\(process\.execPath/);
  assert.match(wrapper, /TOKIO_WORKER_THREADS:\s*'1'/);
  assert.match(wrapper, /RAYON_NUM_THREADS:\s*'1'/);
  assert.match(wrapper, /UV_THREADPOOL_SIZE:\s*'2'/);
  assert.match(wrapper, /process\.exitCode\s*=\s*result\.status\s*\?\?\s*1/);
  assert.equal(pkg.scripts.dev, 'next dev --webpack');
});

test('enterprise build retains regression gates and uses native Next.js', () => {
  assert.match(pkg.scripts['build:enterprise'], /test:runtime-compat/);
  assert.match(pkg.scripts['build:enterprise'], /npm run typecheck && npm run build$/);
  assert.doesNotMatch(pkg.scripts['build:enterprise'], /opennextjs-cloudflare|wrangler/);
  const lock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json'),'utf8'));
  for(const name of ['@opennextjs/cloudflare','wrangler']) {
    assert.equal(pkg.devDependencies[name],undefined);
    assert.equal(lock.packages['node_modules/'+name],undefined);
  }
  assert.ok(!fs.existsSync(path.join(root,'open-next.config.ts')));
});


test('Hostinger build worker limits are active without environment overrides', async () => {
  const { default: config } = await import(require('node:url').pathToFileURL(path.join(root, 'next.config.mjs')).href);
  assert.equal(config.experimental.cpus, 1);
  assert.equal(config.experimental.workerThreads, false);
  assert.equal(config.experimental.staticGenerationMaxConcurrency, 1);
});

test('Hostinger checkout preflight detects missing and incorrectly cased sources', async () => {
  const { verifyHostingerSources, requiredHostingerSources } = await import('../scripts/verify-hostinger-sources.mjs');
  const os = require('node:os');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'rticore-source-'));
  try {
    for (const relative of requiredHostingerSources) {
      const file = path.join(fixture, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, relative === 'tsconfig.json'
        ? JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }) : 'fixture');
    }
    assert.doesNotThrow(() => verifyHostingerSources(fixture));
    const original = path.join(fixture, 'src/components/ui/CompactSelect.tsx');
    const wrong = path.join(fixture, 'src/components/ui/compactselect.tsx');
    fs.unlinkSync(original);
    fs.writeFileSync(wrong, 'fixture');
    assert.throws(() => verifyHostingerSources(fixture), /CompactSelect\.tsx/);
    fs.unlinkSync(wrong);
    fs.writeFileSync(original, 'fixture');
    fs.writeFileSync(path.join(fixture, 'tsconfig.json'), '{}');
    assert.throws(() => verifyHostingerSources(fixture), /Invalid tsconfig alias/);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test('Hostinger webpack resolves @ to the absolute src path and retains existing aliases', async () => {
  const { default: config } = await import('../next.config.mjs');
  for (const isServer of [true, false]) {
    const result = config.webpack({ resolve: { alias: { existing: 'keep' } } }, { isServer });
    assert.equal(path.resolve(result.resolve.alias['@']), path.join(root, 'src'));
    assert.equal(result.resolve.alias.existing, 'keep');
  }
  const { verifyHostingerSources } = await import('../scripts/verify-hostinger-sources.mjs');
  assert.doesNotThrow(() => verifyHostingerSources(root));
});


test('Hostinger production-only installs include CSS and TypeScript build dependencies', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const buildDependencies = {
    tailwindcss: '^3.4.17', postcss: '^8.5.1', autoprefixer: '^10.4.20',
    typescript: '^5.7.3', '@types/node': '^22.13.1',
    '@types/react': '^19.2.0', '@types/react-dom': '^19.2.0',
  };
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies);
  assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies);
  for (const [name, range] of Object.entries(buildDependencies)) {
    assert.equal(pkg.dependencies[name], range, name);
    assert.equal(pkg.devDependencies[name], undefined, name);
    const entry = lock.packages['node_modules/' + name];
    assert.ok(entry, name);
    assert.notEqual(entry.dev, true, name);
    assert.notEqual(entry.devOptional, true, name);
    assert.ok(require.resolve(name === 'typescript' ? 'typescript' : name.startsWith('@types/') ? name + '/package.json' : name, { paths: [root] }), name);
  }
  assert.ok(pkg.devDependencies.playwright);
  assert.ok(pkg.devDependencies.esbuild);
});


test('Next security patch locks and installs matching framework and SWC versions', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const version = '16.5.2'; // December 2026 Next.js security release (including CVE-2026-154800 and CVE-2026-154808).
  assert.equal(pkg.dependencies.next, version);
  assert.equal(lock.packages[''].dependencies.next, version);
  assert.equal(require('next/package.json').version, version);
  const next = lock.packages['node_modules/next'];
  assert.equal(next.version, version);
  assert.equal(next.dependencies['@next/env'], version);
  const swc = Object.entries(next.optionalDependencies).filter(([name]) => name.startsWith('@next/swc-'));
  assert.ok(swc.length > 0);
  for (const name of ['next', '@next/env', ...swc.map(([name]) => name)]) {
    const row = lock.packages['node_modules/' + name];
    assert.equal(row.version, version, name);
    assert.match(row.integrity, /^sha512-/, name);
    assert.ok(row.resolved.startsWith('https://registry.npmjs.org/'), name);
  }
  for (const [name, range] of swc) assert.equal(range, version, name);
});


test('security-patched transitive dependencies stay pinned in the manifest and lockfile', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  for (const [name, version] of Object.entries({ semver: '7.8.6', 'postcss-selector-parser': '7.1.8' })) {
    assert.equal(pkg.overrides[name], version, name);
    const rows = Object.entries(lock.packages).filter(([key]) => key.endsWith('/node_modules/' + name) || key === 'node_modules/' + name);
    assert.ok(rows.length > 0, name);
    for (const [key, entry] of rows) {
      assert.equal(entry.version, version, key);
      assert.match(entry.integrity, /^sha512-/, key);
      assert.ok(entry.resolved.startsWith('https://registry.npmjs.org/'), key);
    }
  }
});
