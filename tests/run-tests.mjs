import esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const testEntry = process.argv[2] || 'tests/GeminiClient.test.ts';
const outDir = mkdtempSync(join(tmpdir(), 'obsidian-notebooklm-tests-'));
const outFile = join(outDir, 'test-bundle.mjs');

try {
  await esbuild.build({
    entryPoints: [resolve(testEntry)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile: outFile,
    alias: {
      obsidian: resolve('tests/mocks/obsidian.ts'),
    },
    external: ['node:test', 'node:assert', 'node:assert/strict'],
  });

  const result = spawnSync(process.execPath, ['--test', outFile], {
    stdio: 'inherit',
  });

  process.exitCode = result.status ?? 1;
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
