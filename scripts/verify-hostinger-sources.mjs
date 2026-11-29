import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const requiredHostingerSources = Object.freeze([
  'src/components/sales/LegalWorkspaceGuide.tsx',
  'src/components/sales/FinanceWorkspaceGuide.tsx',
  'src/lib/sales-workflow.ts',
  'src/lib/scoping-service-options.ts',
  'src/components/ui/CompactSelect.tsx',
  'src/app/approvals/page.tsx',
  'src/app/boq/page.tsx',
  'tsconfig.json',
  'next.config.mjs',
  'package-lock.json',
]);

export function verifyHostingerSources(root) {
  const missing = [];
  for (const relative of requiredHostingerSources) {
    let dir = root;
    try {
      for (const part of relative.split('/')) {
        // Check exact casing even on case-insensitive development systems.
        if (!readdirSync(dir).includes(part)) throw new Error('missing');
        dir = join(dir, part);
      }
      if (!statSync(dir).isFile() || statSync(dir).size === 0) throw new Error('empty or not a file');
    } catch {
      missing.push(relative);
    }
  }
  if (missing.length) {
    throw new Error('Incomplete or incorrectly cased source checkout: '+missing.join(', ')+
      '. Redeploy a fresh full Git checkout from the repository root; do not create placeholder modules.');
  }
  const tsconfig = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8'));
  if (JSON.stringify(tsconfig.compilerOptions?.paths?.['@/*']) !== JSON.stringify(['./src/*'])) {
    throw new Error('Invalid tsconfig alias: expected @/* -> ./src/*.');
  }
}
