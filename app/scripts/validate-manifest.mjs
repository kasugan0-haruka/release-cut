import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validate } from '@forge/manifest';
import ts from 'typescript';
import YAML from 'yaml';

export async function validateApp(directory) {
  const root = path.resolve(directory);
  const manifestPath = path.join(root, 'manifest.yml');
  const result = await validate(false, manifestPath);
  const diagnostics = [...(result.errors ?? [])];
  const error = (message) => diagnostics.push({ level: 'error', message });
  if (result.success) {
    const modules = YAML.parse(fs.readFileSync(manifestPath, 'utf8')).modules;
    const actions = new Set(modules.action.map((action) => action.key));
    const skills = new Set(modules['rovo:skill'].map((skill) => skill.key));
    const publicSkill = fs.readFileSync(fileURLToPath(new URL('../../skill.md', import.meta.url)));
    for (const agent of modules['rovo:agent']) {
      if (!agent.skills?.length || agent.skills.some((key) => !skills.has(key)))
        error(`Unknown or missing skill on ${agent.key}`);
    }
    for (const skill of modules['rovo:skill']) {
      const bytes = fs.readFileSync(path.join(root, skill.source.dir, 'SKILL.md'));
      const front = bytes.toString().match(/^---\r?\n([\s\S]+?)\r?\n---(?:\r?\n|$)/);
      const meta = front && YAML.parse(front[1]);
      if (!meta || meta.name !== skill.key || !meta.description)
        error(`Invalid SKILL.md metadata for ${skill.key}`);
      if (!bytes.equals(publicSkill)) error('Root skill.md differs from the packaged SKILL.md');
      if (skill.dependencies?.tools?.some((key) => !actions.has(key)))
        error('Skill references an unknown action');
    }
    for (const mcp of modules['rovo:mcp']) {
      if (mcp.tools.some((key) => !actions.has(key))) error('MCP references an unknown action');
    }
    for (const fn of modules.function) {
      const [file, symbol] = fn.handler.split('.');
      const filename = path.join(root, 'src', file + '.ts');
      const source = ts.createSourceFile(
        filename,
        fs.readFileSync(filename, 'utf8'),
        ts.ScriptTarget.Latest,
        true
      );
      const exported = source.statements.some(
        (s) =>
          s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
          ((ts.isFunctionDeclaration(s) && s.name?.text === symbol) ||
            (ts.isVariableStatement(s) &&
              s.declarationList.declarations.some(
                (d) => ts.isIdentifier(d.name) && d.name.text === symbol && d.initializer
              )))
      );
      if (!exported) error(`Missing handler export ${fn.handler}`);
    }
  }
  for (const diag of diagnostics) console.error(`${diag.level} ${diag.line ?? ''} ${diag.message}`);
  const warnings = diagnostics.filter((d) => d.level === 'warning').length;
  const errors = diagnostics.length - warnings;
  console.log(`${manifestPath} — ${errors} errors, ${warnings} warnings`);
  if (!result.success || diagnostics.length) throw new Error('Manifest validation failed.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await validateApp(process.argv[2] ?? '.');
}
