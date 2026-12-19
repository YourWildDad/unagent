import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { resolveCliVersion } from '../src/version.ts';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));

describe('resolveCliVersion', () => {
  it('reads the @unagent/cli release version from the checkout', async () => {
    const cliPkg = JSON.parse(
      await readFile(resolve(here, '../../../packages/cli/package.json'), 'utf8'),
    ) as { version: string };
    await expect(resolveCliVersion()).resolves.toBe(cliPkg.version);
  });

  it('prints the CLI version and exits 0 when daemon is invoked with --version', async () => {
    const cliPkg = JSON.parse(
      await readFile(resolve(here, '../../../packages/cli/package.json'), 'utf8'),
    ) as { version: string };
    const mainEntry = resolve(here, '../src/main.ts');
    const { stdout } = await execFileAsync(process.execPath, [mainEntry, '--version']);
    expect(stdout.trim()).toBe(cliPkg.version);
  });
});
