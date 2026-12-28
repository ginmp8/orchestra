// What a workspace can really run, read from disk (project, user, enabled plugins: skills and `commands/`), and the Slack step that puts
// the skills an owner's request names into its prompt (`shared/slack-skills.ts`). Electron-free.
import fs from 'node:fs';
import path from 'node:path';
import { enabledPluginInstalls, pluginSkillName, pluginSkillRoots, type InstalledPlugins, type PluginManifest, type PluginSettings } from '../shared/plugin-skills.ts';
import { findSkillRequests, insertSkillSection, renderSkillSection, skillFooter, skillRequestsEmpty, type SkillRef, type SkillSource, type SkillText } from '../shared/slack-skills.ts';

const readJson = async <T>(...segments: string[]): Promise<T | null> => {
  try {
    return JSON.parse(await fs.promises.readFile(path.join(...segments), 'utf8')) as T;
  } catch {
    return null;
  }
};

const listDir = (dir: string): Promise<fs.Dirent[]> => fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);

/** The plugins on for a session: the account's `enabledPlugins`, then the project's two settings files over it. */
async function enabledInstalls(configDir: string, projectDir?: string): Promise<{ pluginName: string; installPath: string }[]> {
  const files = [path.join(configDir, 'settings.json'), ...(projectDir ? ['settings.json', 'settings.local.json'].map((f) => path.join(projectDir, '.claude', f)) : [])];
  const enabledPlugins: Record<string, boolean> = {};
  for (const f of files) Object.assign(enabledPlugins, (await readJson<PluginSettings>(f))?.enabledPlugins);
  return enabledPluginInstalls({ enabledPlugins }, await readJson<InstalledPlugins>(configDir, 'plugins', 'installed_plugins.json'));
}

async function skillDirsOf(installPath: string): Promise<string[]> {
  const manifest = await readJson<PluginManifest>(installPath, '.claude-plugin', 'plugin.json');
  const source = pluginSkillRoots(installPath, manifest, path.join);
  if (source.mode === 'manifest') return source.rels.map((rel) => path.resolve(installPath, rel));
  // No `skills` key in the manifest (the slack plugin's shape) — the conventional dir.
  return (await listDir(source.dir)).filter((e) => e.isDirectory()).map((e) => path.join(source.dir, e.name));
}

/** The skill dirs contributed by the config dir's ENABLED plugins, `name` being the CLI's `<plugin>:<skill>`. They live under
 *  `plugins/cache/…`, which no plain skills root covers. */
export async function pluginSkillDirs(configDir: string, projectDir?: string): Promise<{ dir: string; name: string; pluginRoot: string }[]> {
  const out: { dir: string; name: string; pluginRoot: string }[] = [];
  for (const { pluginName, installPath } of await enabledInstalls(configDir, projectDir)) {
    for (const dir of await skillDirsOf(installPath)) out.push({ dir, name: pluginSkillName(pluginName, path.basename(dir)), pluginRoot: installPath });
  }
  return out;
}

export interface CatalogEntry extends SkillRef {
  /** Absent for a built-in of the CLI: it has no file. */
  file?: string;
  dir?: string;
  pluginRoot?: string;
}

const head = async (file: string): Promise<string | null> => {
  try {
    return (await fs.promises.readFile(file, 'utf8')).slice(0, 4000);
  } catch {
    return null;
  }
};

/** `user-invocable: false` = the owner cannot type it either. */
const invocable = (text: string): boolean => !/^user-invocable:\s*false\s*$/m.test(/^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '');

export async function listInvocableSkills(p: { projectDir?: string; configDir: string; builtins?: readonly string[] }): Promise<CatalogEntry[]> {
  const found = new Map<string, CatalogEntry>();
  const add = async (name: string, source: SkillSource, file: string, pluginRoot?: string): Promise<void> => {
    // the personal copy of a name wins over the project's, as in the CLI: added first
    if (found.has(name)) return;
    const text = await head(file);
    if (text === null || !invocable(text)) return;
    found.set(name, { name, source, file, dir: path.dirname(file), ...(pluginRoot ? { pluginRoot } : {}) });
  };
  const commands = async (dir: string, source: SkillSource, prefix: string, pluginRoot?: string): Promise<void> => {
    for (const e of await listDir(dir)) {
      if (e.isDirectory()) await commands(path.join(dir, e.name), source, `${prefix}${e.name}:`, pluginRoot);
      else if (e.name.endsWith('.md')) await add(`${prefix}${e.name.slice(0, -3)}`, source, path.join(dir, e.name), pluginRoot);
    }
  };
  const roots: [string, SkillSource][] = [[p.configDir, 'user'], ...(p.projectDir ? [[path.join(p.projectDir, '.claude'), 'project'] as [string, SkillSource]] : [])];
  for (const [root, source] of roots) {
    for (const e of await listDir(path.join(root, 'skills'))) await add(e.name, source, path.join(root, 'skills', e.name, 'SKILL.md'));
    await commands(path.join(root, 'commands'), source, '');
  }
  for (const s of await pluginSkillDirs(p.configDir, p.projectDir)) await add(s.name, 'plugin', path.join(s.dir, 'SKILL.md'), s.pluginRoot);
  for (const { pluginName, installPath } of await enabledInstalls(p.configDir, p.projectDir)) await commands(path.join(installPath, 'commands'), 'plugin', `${pluginName}:`, installPath);
  for (const name of p.builtins ?? []) if (!found.has(name)) found.set(name, { name, source: 'builtin' });
  return [...found.values()];
}

/** `prompt` with the instructions of the skills `request` names, and the words for the Slack reply. `request` = the OWNER's message, nothing else. */
export async function applySlackSkills(p: { request: string; prompt: string; projectDir?: string; configDir: string; builtins?: readonly string[] }): Promise<{ prompt: string; footer?: string }> {
  const skills = await listInvocableSkills(p);
  const found = findSkillRequests(p.request, skills);
  if (skillRequestsEmpty(found)) return { prompt: p.prompt };
  const texts: Record<string, SkillText> = {};
  for (const l of found.launch) {
    const e = skills.find((s) => s.name === l.name);
    if (!e?.file) continue;
    texts[l.name] = { dir: e.dir!, file: e.file, body: await fs.promises.readFile(e.file, 'utf8'), ...(e.pluginRoot ? { pluginRoot: e.pluginRoot } : {}) };
  }
  const footer = skillFooter(found, skills);
  return { prompt: insertSkillSection(p.prompt, renderSkillSection(found, texts, p.request)), ...(footer ? { footer } : {}) };
}
