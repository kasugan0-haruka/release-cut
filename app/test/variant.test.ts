import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import distribution from '../src/distribution.json';
import { checkLicense } from '../src/service';

const root = fileURLToPath(new URL('../', import.meta.url));
const scratch = path.join(root, '.tmp');
let sandbox: string, app: string;
const read = (file: string) => fs.readFileSync(file, 'utf8');
const manifest = (dir: string) => YAML.parse(read(path.join(dir, 'manifest.yml')));
const docUrl = 'https://example.org/release-cut/security';
const judge = 'ari:cloud:ecosystem::app/aef3bd07-c95c-40db-a894-ffc6778f4a03';
const market = 'ari:cloud:ecosystem::app/b3cfed19-0041-4ed9-9bfc-de015b8bbc99';

beforeAll(() => {
  fs.mkdirSync(scratch, { recursive: true });
  sandbox = fs.mkdtempSync(path.join(scratch, 'variant-'));
  app = path.join(sandbox, 'app');
  fs.mkdirSync(app);
  for (const name of [
    'src',
    'skills',
    'scripts',
    'manifest.yml',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
  ]) {
    fs.cpSync(path.join(root, name), path.join(app, name), { recursive: true });
  }
  fs.copyFileSync(path.resolve(root, '../skill.md'), path.join(sandbox, 'skill.md'));
  fs.symlinkSync(
    path.join(root, 'node_modules'),
    path.join(app, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
});
afterAll(() => {
  if (sandbox && path.dirname(fs.realpathSync(sandbox)) === fs.realpathSync(scratch))
    fs.rmSync(sandbox, { recursive: true, force: true });
});
describe('full manifest and distribution', () => {
  it('validates the source and both staged variants, applies overrides to runtime and reuses the exact dependency tree', () => {
    const env = {
      ...process.env,
      JUDGE_APP_ARI: `  ${judge.toUpperCase()}  `,
      MARKET_APP_ARI: ` ${market.toUpperCase()} `,
      RELEASE_CUT_DOCS_URL: docUrl,
    };
    const run = (args: string[]) => execFileSync(process.execPath, args, { cwd: app, env, encoding: 'utf8' });
    const before = read(path.join(app, 'manifest.yml'));
    expect(run(['scripts/validate-manifest.mjs', '.'])).toContain('0 errors, 0 warnings');
    for (const variant of ['judge', 'market']) {
      expect(run(['scripts/variant.mjs', variant, 'build'])).toContain('0 errors, 0 warnings');
      const staged = path.join(app, '.build', variant),
        m = manifest(staged);
      expect(m.app.id).toBe(variant === 'market' ? market : judge);
      expect(m.app.licensing).toEqual(variant === 'market' ? { enabled: true } : undefined);
      expect(m.modules['graph:connector'][0].documentationLink).toBeUndefined();
      expect(m.modules['graph:connector'][0].datasource.formConfiguration.instructions[0]).toContain(docUrl);
      expect(JSON.parse(read(path.join(staged, 'src/distribution.json')))).toEqual({
        judgeAppAri: judge,
        marketAppAri: market,
        documentationLink: docUrl,
      });
      expect(fs.realpathSync(path.join(staged, 'node_modules'))).toBe(
        fs.realpathSync(path.join(root, 'node_modules'))
      );
      expect(manifest(staged).modules.action).toEqual(manifest(root).modules.action);
    }
    expect(read(path.join(app, 'manifest.yml'))).toBe(before);
    expect(JSON.parse(read(path.join(app, 'src/distribution.json')))).toEqual(distribution);
  }, 30000);
  it('rejects an ARI collision after case and whitespace normalization', () => {
    const result = spawnSync(process.execPath, ['scripts/variant.mjs', 'market', 'build'], {
      cwd: app,
      encoding: 'utf8',
      env: { ...process.env, JUDGE_APP_ARI: judge, MARKET_APP_ARI: ` ${judge.toUpperCase()} ` },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('two distinct');
  });
  it('rejects missing handler exports, broken agent skill references and divergent public skill bytes', () => {
    const altered = path.join(app, 'manifest.yml'),
      original = read(altered);
    const faulty = YAML.parse(original);
    faulty.modules.function[0].handler = 'index.missing';
    faulty.modules['rovo:agent'][0].skills = ['nonexistent'];
    fs.writeFileSync(altered, YAML.stringify(faulty));
    fs.appendFileSync(path.join(sandbox, 'skill.md'), '\nChanged');
    try {
      const child = spawnSync(process.execPath, ['scripts/validate-manifest.mjs', '.'], {
        cwd: app,
        encoding: 'utf8',
      });
      expect(child.status).toBe(1);
      expect(child.stderr).toMatch(/Missing handler export/);
      expect(child.stderr).toMatch(/Unknown or missing skill/);
      expect(child.stderr).toMatch(/differs/);
    } finally {
      fs.writeFileSync(altered, original);
      fs.copyFileSync(path.resolve(root, '../skill.md'), path.join(sandbox, 'skill.md'));
    }
  }, 12000);
  it('has concrete defaults, the exact SDK pins and the same three tools across all Rovo surfaces', () => {
    const m = manifest(root),
      mods = m.modules,
      p = JSON.parse(read(path.join(root, 'package.json')));
    expect(m.app.id).toBe(distribution.judgeAppAri);
    expect(m.app.licensing).toBeUndefined();
    expect(read(path.join(root, 'manifest.yml'))).not.toContain('$' + '{');
    expect(mods['graph:connector'][0].documentationLink).toBeUndefined();
    expect(mods['graph:connector'][0].datasource.formConfiguration.instructions[0]).toContain(
      distribution.documentationLink
    );
    expect(distribution.documentationLink).toBe(
      'https://github.com/kasugan0-haruka/release-cut/blob/main/SECURITY_AND_COMPLIANCE.md'
    );
    expect(m.permissions.scopes).not.toHaveProperty('read:jira-user');
    expect(
      Object.keys(m.permissions.scopes).filter((s) => m.permissions.scopes[s].allowImpersonation)
    ).toEqual(['read:jira-work']);
    expect(mods.action.map((a: { key: string; actionVerb: string }) => [a.key, a.actionVerb])).toEqual([
      ['analyze-release-cut', 'GET'],
      ['simulate-unblock', 'GET'],
      ['record-rehearsal', 'CREATE'],
    ]);
    const keys = mods.action.map((a: { key: string }) => a.key);
    expect(mods['rovo:agent'][0].actions).toEqual(keys);
    expect(mods['rovo:mcp'][0].tools).toEqual(keys);
    expect(mods['rovo:skill'][0].dependencies.tools).toEqual(keys);
    expect({ ...p.dependencies, ...p.devDependencies }).toMatchObject({
      '@forge/api': '8.5.1',
      '@forge/react': '12.6.0',
      '@forge/bridge': '7.4.0',
      '@forge/kvs': '2.1.3',
      '@forge/resolver': '2.0.2',
      '@forge/teamwork-graph': '5.4.1',
      '@forge/events': '3.0.11',
      '@forge/cli': '16.0.0',
      '@forge/manifest': '13.9.1',
      '@atlaskit/forge-react-types': '2.13.0',
    });
  });
  it('has no external runtime egress and publishes identical skill bytes', () => {
    const src = path.join(root, 'src'),
      m = manifest(root);
    const sources = fs
      .readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => read(path.join(src, f)))
      .join('\n');
    expect(m.remotes).toBeUndefined();
    expect(m.permissions.external).toBeUndefined();
    expect(Object.keys(m.modules)).not.toContain('ll' + 'm');
    expect(sources).not.toMatch(
      /@forge\/llm|\b(?:fetch|invokeRemote|asApp)\s*\(|from ['"](?:node:)?https?['"]/
    );
    expect(
      fs
        .readFileSync(path.resolve(root, '../skill.md'))
        .equals(fs.readFileSync(path.join(root, 'skills/release-rehearsal/SKILL.md')))
    ).toBe(true);
  });
});
describe('anti-self-lock licensing', () => {
  const placeholderMarket = 'ari:cloud:ecosystem::app/22222222-2222-4222-8222-222222222222';
  it.each([judge, 'ari:cloud:ecosystem::app/brand-new-registration', distribution.judgeAppAri])(
    'allows unlicensed judge or new registration %s',
    (appAri) => {
      expect(() => checkLicense({ appAri })).not.toThrow();
    }
  );
  it('enforces only an explicit license or a configured real market identity, with active taking precedence', () => {
    expect(() => checkLicense({ appAri: distribution.marketAppAri })).toThrow(/license/);
    expect(() => checkLicense({ appAri: market }, market)).toThrow(/license/);
    expect(() => checkLicense({ appAri: ` ${market.toUpperCase()} ` }, market)).toThrow(/license/);
    expect(() => checkLicense({ appAri: market }, ` ${market.toUpperCase()} `)).toThrow(/license/);
    expect(() =>
      checkLicense(
        { appAri: placeholderMarket.toUpperCase() },
        ` ${placeholderMarket.toUpperCase()} `
      )
    ).not.toThrow();
    expect(() => checkLicense({ appAri: judge }, market)).not.toThrow();
    for (const license of [null, {}, { active: false }, { active: false, isActive: true }]) {
      expect(() => checkLicense({ appAri: judge, license }, market)).toThrow(/license/);
    }
    expect(() => checkLicense({ appAri: market, license: { isActive: true } }, market)).not.toThrow();
    expect(() =>
      checkLicense({ appAri: judge, license: { active: true, isActive: false } }, market)
    ).not.toThrow();
  });
});
