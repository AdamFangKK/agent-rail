import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE_DIR = path.resolve(__dirname, '..', 'core');

export const MANAGED_MARKER = '<!-- agent-rail:managed -->';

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
  if (normalized === 'zh' || normalized === 'zh-cn') {
    const zhPath = path.join(CORE_DIR, 'CONSTITUTION.zh-CN.md');
    if (fs.existsSync(zhPath)) return zhPath;
  }
  return path.join(CORE_DIR, 'CONSTITUTION.md');
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

function renderManagedContent(tool, rawConstitution) {
  const hash = sha256(rawConstitution);
  return `${tool.frontmatter}${MANAGED_MARKER}\n<!-- agent-rail:sha256=${hash} -->\n${rawConstitution}`;
}

function backupExisting(targetPath) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${targetPath}.agent-rail.bak.${stamp}`;
  fs.copyFileSync(targetPath, backupPath);
  return backupPath;
}

function isManagedFile(filePath) {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) return true;
    const content = fs.readFileSync(filePath, 'utf8');
    return content.includes(MANAGED_MARKER);
  } catch {
    return false;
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
  const sourcePath = resolveConstitutionPath(lang);
  const rawConstitution = fs.readFileSync(sourcePath, 'utf8');

  const selected = registry.filter((tool) => {
    if (tools && tools.length > 0) return tools.includes(tool.id);
    if (all) return true;
    return fs.existsSync(tool.detectDir);
  });

  const results = [];
  for (const tool of selected) {
    const exists = fs.existsSync(tool.targetPath) || (() => {
      try {
        fs.lstatSync(tool.targetPath);
        return true;
      } catch {
        return false;
      }
    })();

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
    // Tools without custom frontmatter can use direct symlinks on POSIX so edits propagate instantly.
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
  const results = [];
  for (const tool of registry) {
    if (tools && tools.length > 0 && !tools.includes(tool.id)) continue;
    let exists = false;
    try {
      fs.lstatSync(tool.targetPath);
      exists = true;
    } catch {
      exists = false;
    }
    if (!exists) continue;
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
  return registry.map((tool) => {
    const detected = fs.existsSync(tool.detectDir);
    let status = 'not-installed';
    let mode = 'none';
    try {
      const stat = fs.lstatSync(tool.targetPath);
      if (stat.isSymbolicLink()) {
        status = 'installed';
        mode = 'symlink';
      } else if (isManagedFile(tool.targetPath)) {
        status = 'installed';
        mode = 'managed-copy';
      } else {
        status = 'custom-unmanaged';
        mode = 'custom';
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
