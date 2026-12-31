import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE_DIR = path.resolve(__dirname, '..', 'core');

export const MANAGED_MARKER = '<!-- agent-rail:managed -->';
export const SUPPORTED_LANGS = new Set(['en', 'zh', 'zh-cn']);

/**
 * Declarative registry of global AI coding agent rule paths.
 * Adding a new AI tool only requires appending an entry here.
 */
export function getToolRegistry(homeDir = os.homedir()) {
  return [
    {
      id: 'antigravity',
      name: 'Antigravity',
      detectDir: path.join(homeDir, '.gemini'),
      targetPath: path.join(homeDir, '.gemini', 'GEMINI.md'),
      frontmatter: '---\ndescription: agent-rail global engineering constitution\n---\n\n',
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      detectDir: path.join(homeDir, '.claude'),
      targetPath: path.join(homeDir, '.claude', 'CLAUDE.md'),
      frontmatter: '',
    },
    {
      id: 'codex',
      name: 'Codex CLI',
      detectDir: path.join(homeDir, '.codex'),
      targetPath: path.join(homeDir, '.codex', 'AGENTS.md'),
      frontmatter: '',
    },
    {
      id: 'cursor',
      name: 'Cursor',
      detectDir: path.join(homeDir, '.cursor'),
      targetPath: path.join(homeDir, '.cursor', 'rules', 'agent-rail.mdc'),
      frontmatter: '---\ndescription: agent-rail engineering constitution\nalwaysApply: true\n---\n\n',
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      detectDir: path.join(homeDir, '.codeium'),
      targetPath: path.join(homeDir, '.codeium', 'windsurf', 'memories', 'global_rules.md'),
      frontmatter: '',
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      detectDir: path.join(homeDir, '.config', 'opencode'),
      targetPath: path.join(homeDir, '.config', 'opencode', 'AGENTS.md'),
      frontmatter: '',
    },
  ];
}

export function resolveConstitutionPath(lang = 'en') {
  const normalized = String(lang || 'en').toLowerCase();
  if (!SUPPORTED_LANGS.has(normalized)) {
    throw new Error(`Unsupported --lang value: "${lang}". Expected one of: en, zh, zh-cn`);
  }
  if (normalized === 'zh' || normalized === 'zh-cn') {
    const zhPath = path.join(CORE_DIR, 'CONSTITUTION.zh-CN.md');
    if (fs.existsSync(zhPath)) return zhPath;
  }
  return path.join(CORE_DIR, 'CONSTITUTION.md');
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

function getCurrentConstitutionHashes() {
  const hashes = new Set();
  for (const name of ['CONSTITUTION.md', 'CONSTITUTION.zh-CN.md']) {
    const p = path.join(CORE_DIR, name);
    if (fs.existsSync(p)) {
      hashes.add(sha256(fs.readFileSync(p, 'utf8')));
    }
  }
  return hashes;
}

function renderManagedContent(tool, rawConstitution) {
  const hash = sha256(rawConstitution);
  return `${tool.frontmatter}${MANAGED_MARKER}\n<!-- agent-rail:sha256=${hash} -->\n${rawConstitution}`;
}

function pathExistsOrSymlink(filePath) {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function isManagedSymlink(filePath) {
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isSymbolicLink()) return false;
    const rawTarget = fs.readlinkSync(filePath);
    const resolvedTarget = path.resolve(path.dirname(filePath), rawTarget);
    const rel = path.relative(CORE_DIR, resolvedTarget);
    return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

function isManagedFile(filePath) {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      return isManagedSymlink(filePath);
    }
    const content = fs.readFileSync(filePath, 'utf8');
    return content.includes(MANAGED_MARKER);
  } catch {
    return false;
  }
}

function backupExisting(targetPath) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${targetPath}.agent-rail.bak.${stamp}`;
  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    const linkTarget = fs.readlinkSync(targetPath);
    try {
      fs.symlinkSync(linkTarget, backupPath);
      return backupPath;
    } catch {
      const notePath = `${backupPath}.symlink.txt`;
      fs.writeFileSync(notePath, `Original symlink target: ${linkTarget}\n`, 'utf8');
      return notePath;
    }
  }
  fs.copyFileSync(targetPath, backupPath);
  return backupPath;
}

function validateTools(registry, tools) {
  if (!tools || tools.length === 0) return;
  const known = new Set(registry.map((t) => t.id));
  const unknown = tools.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new Error(`Unknown tool(s): ${unknown.join(', ')}. Supported: ${[...known].join(', ')}`);
  }
}

export function installAdapters({
  homeDir = os.homedir(),
  tools = null,
  all = false,
  lang = 'en',
  dryRun = false,
} = {}) {
  const registry = getToolRegistry(homeDir);
  validateTools(registry, tools);
  const sourcePath = resolveConstitutionPath(lang);
  const rawConstitution = fs.readFileSync(sourcePath, 'utf8');

  const selected = registry.filter((tool) => {
    if (tools && tools.length > 0) return tools.includes(tool.id);
    if (all) return true;
    return fs.existsSync(tool.detectDir);
  });

  const results = [];
  for (const tool of selected) {
    const exists = pathExistsOrSymlink(tool.targetPath);

    let backupPath = null;
    if (dryRun) {
      results.push({
        id: tool.id,
        name: tool.name,
        targetPath: tool.targetPath,
        mode: tool.frontmatter ? 'managed-copy' : (process.platform === 'win32' ? 'managed-copy' : 'symlink'),
        action: exists ? 'would-update' : 'would-install',
        backupPath: null,
      });
      continue;
    }

    fs.mkdirSync(path.dirname(tool.targetPath), { recursive: true });
    if (exists && !isManagedFile(tool.targetPath)) {
      backupPath = backupExisting(tool.targetPath);
    }
    if (exists) {
      fs.rmSync(tool.targetPath, { force: true });
    }

    let mode = 'managed-copy';
    if (!tool.frontmatter && process.platform !== 'win32') {
      try {
        fs.symlinkSync(sourcePath, tool.targetPath);
        mode = 'symlink';
      } catch {
        fs.writeFileSync(tool.targetPath, renderManagedContent(tool, rawConstitution), 'utf8');
        mode = 'managed-copy';
      }
    } else {
      fs.writeFileSync(tool.targetPath, renderManagedContent(tool, rawConstitution), 'utf8');
      mode = 'managed-copy';
    }

    results.push({
      id: tool.id,
      name: tool.name,
      targetPath: tool.targetPath,
      mode,
      action: 'installed',
      backupPath,
    });
  }

  return { sourcePath, selectedCount: selected.length, results };
}

export function uninstallAdapters({ homeDir = os.homedir(), tools = null } = {}) {
  const registry = getToolRegistry(homeDir);
  validateTools(registry, tools);
  const results = [];
  for (const tool of registry) {
    if (tools && tools.length > 0 && !tools.includes(tool.id)) continue;
    if (!pathExistsOrSymlink(tool.targetPath)) continue;
    if (!isManagedFile(tool.targetPath)) {
      results.push({ id: tool.id, targetPath: tool.targetPath, action: 'skipped-unmanaged' });
      continue;
    }
    fs.rmSync(tool.targetPath, { force: true });
    results.push({ id: tool.id, targetPath: tool.targetPath, action: 'removed' });
  }
  return results;
}

export function inspectAdapters({ homeDir = os.homedir() } = {}) {
  const registry = getToolRegistry(homeDir);
  const currentHashes = getCurrentConstitutionHashes();

  return registry.map((tool) => {
    const detected = fs.existsSync(tool.detectDir);
    let status = 'not-installed';
    let mode = 'none';
    try {
      const stat = fs.lstatSync(tool.targetPath);
      if (stat.isSymbolicLink()) {
        if (isManagedSymlink(tool.targetPath)) {
          mode = 'symlink';
          status = fs.existsSync(tool.targetPath) ? 'installed' : 'broken-symlink';
        } else {
          mode = 'custom-symlink';
          status = 'custom-unmanaged';
        }
      } else {
        const content = fs.readFileSync(tool.targetPath, 'utf8');
        if (content.includes(MANAGED_MARKER)) {
          mode = 'managed-copy';
          const match = content.match(/<!-- agent-rail:sha256=([a-f0-9]+) -->/);
          status = match && currentHashes.has(match[1]) ? 'installed' : 'outdated';
        } else {
          mode = 'custom';
          status = 'custom-unmanaged';
        }
      }
    } catch {
      status = 'not-installed';
    }
    return {
      id: tool.id,
      name: tool.name,
      detected,
      status,
      mode,
      targetPath: tool.targetPath,
    };
  });
}
