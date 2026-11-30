import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
import { validateApp } from './validate-manifest.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [variant, command = 'build', ...args] = process.argv.slice(2);
if (!['judge', 'market'].includes(variant) || !['build', 'lint', 'deploy'].includes(command)) {
  throw new Error('Usage: node scripts/variant.mjs judge|market build|lint|deploy [Forge options]');
}
const config = JSON.parse(await fs.readFile(path.join(root, 'src/distribution.json'), 'utf8'));
config.judgeAppAri = (process.env.JUDGE_APP_ARI ?? config.judgeAppAri).trim().toLowerCase();
config.marketAppAri = (process.env.MARKET_APP_ARI ?? config.marketAppAri).trim().toLowerCase();
config.documentationLink = process.env.RELEASE_CUT_DOCS_URL ?? config.documentationLink;
const ari =
  /^ari:cloud:ecosystem::app\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
if (
  ![config.judgeAppAri, config.marketAppAri].every((id) => ari.test(id)) ||
  config.judgeAppAri === config.marketAppAri
) {
  throw new Error('Configure two distinct Forge UUIDv4 app ARIs.');
}
if (new URL(config.documentationLink).protocol !== 'https:')
  throw new Error('The connector needs an HTTPS documentation link.');
const manifest = YAML.parse(await fs.readFile(path.join(root, 'manifest.yml'), 'utf8'));
manifest.app.id = variant === 'judge' ? config.judgeAppAri : config.marketAppAri;
if (variant === 'market') manifest.app.licensing = { enabled: true };
else delete manifest.app.licensing;
delete manifest.modules['graph:connector'][0].documentationLink;
manifest.modules['graph:connector'][0].datasource.formConfiguration.instructions = [
  `Recorded rehearsals publish workspace-visible documents. Review ${config.documentationLink} before enabling.`,
];

const buildRoot = path.join(await fs.realpath(root), '.build');
await fs.mkdir(buildRoot, { recursive: true });
if ((await fs.realpath(buildRoot)) !== buildRoot) throw new Error('Staging root resolves outside the app.');
const stage = path.join(buildRoot, variant);
await fs.mkdir(stage, { recursive: true });
if ((await fs.realpath(stage)) !== stage)
  throw new Error('Variant directory resolves outside the staging root.');
for (const entry of ['src', 'skills']) {
  // These are generated stage directories. The shared dependency junction is a sibling.
  await fs.rm(path.join(stage, entry), { recursive: true, force: true });
  await fs.cp(path.join(root, entry), path.join(stage, entry), { recursive: true });
}
for (const file of ['package.json', 'package-lock.json', 'tsconfig.json'])
  await fs.copyFile(path.join(root, file), path.join(stage, file));
await fs.writeFile(path.join(stage, 'src/distribution.json'), JSON.stringify(config, null, 2) + '\n');
await fs.writeFile(path.join(stage, 'manifest.yml'), YAML.stringify(manifest));
const shared = path.join(root, 'node_modules'),
  link = path.join(stage, 'node_modules');
try {
  await fs.symlink(shared, link, process.platform === 'win32' ? 'junction' : 'dir');
} catch (error) {
  if (error.code !== 'EEXIST' || (await fs.realpath(link)) !== (await fs.realpath(shared))) throw error;
}
await validateApp(stage);
if (command !== 'build') {
  const child = spawnSync(
    process.execPath,
    [path.join(shared, '@forge/cli/out/bin/cli.js'), command, ...args],
    { cwd: stage, stdio: 'inherit' }
  );
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
}
