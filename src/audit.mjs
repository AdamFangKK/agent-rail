import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SOURCE_EXT_TO_LANG = {
  '.go': 'go',
  '.ts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
  '.jsx': 'jsx',
  '.py': 'python',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.rb': 'ruby',
  '.php': 'php',
  '.swift': 'swift',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.ps1': 'powershell',
  '.sql': 'sql',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.html': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.dart': 'dart',
  '.ex': 'elixir',
  '.exs': 'elixir',
  '.scala': 'scala',
  '.zig': 'zig',
  '.lua': 'lua',
  '.tf': 'terraform',
  '.proto': 'protobuf',
  '.graphql': 'graphql',
  '.gql': 'graphql',
};

const SOURCE_BASENAME_TO_LANG = {
  Dockerfile: 'dockerfile',
  Makefile: 'makefile',
  Justfile: 'justfile',
};

const LOCKFILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'go.sum',
  'Cargo.lock',
  'poetry.lock',
  'uv.lock',
]);

const WALK_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  'out',
]);

function isTestFile(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  const base = path.posix.basename(normalized);
  return (
    base.endsWith('_test.go') ||
    /\.test\.[cm]?[jt]sx?$/.test(base) ||
    /\.spec\.[cm]?[jt]sx?$/.test(base) ||
    /^test_.*\.py$/.test(base) ||
    /_test\.py$/.test(base) ||
    /(^|\/)(tests?|__tests__)\//.test(normalized)
  );
}

function isGeneratedFile(relPath) {
  const base = path.posix.basename(relPath.replace(/\\/g, '/'));
  return (
    base.endsWith('.gen.ts') ||
    base.endsWith('.gen.go') ||
    base.endsWith('.pb.go') ||
    base.endsWith('.min.js') ||
    base.endsWith('.min.css') ||
    base.endsWith('.map')
  );
}

function listFiles(projectDir) {
  try {
    // Include tracked AND untracked non-ignored files so new work is never silently skipped.
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: projectDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const deduped = [...new Set(out.split('\0').filter(Boolean))];
    return { source: 'git-ls-files', files: deduped };
  } catch {
    const files = [];
    function walk(abs, relPrefix) {
      let entries = [];
      try {
        entries = fs.readdirSync(abs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (WALK_SKIP_DIRS.has(entry.name)) continue;
        const nextAbs = path.join(abs, entry.name);
        const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(nextAbs, nextRel);
        else if (entry.isFile() || entry.isSymbolicLink()) files.push(nextRel);
      }
    }
    walk(projectDir, '');
    return { source: 'fs-walk', files };
  }
}

function inspectFile(absPath) {
  let stat;
  try {
    stat = fs.lstatSync(absPath);
  } catch {
    return { kind: 'missing-or-submodule', loc: 0 };
  }
  if (stat.isSymbolicLink()) {
    return { kind: 'symlink', loc: 0 };
  }
  if (!stat.isFile()) {
    return { kind: 'missing-or-submodule', loc: 0 };
  }
  if (stat.size === 0) {
    return { kind: 'text', loc: 0 };
  }

  // Binary guard on first 8KB before reading full file; handle EACCES/TOCTOU cleanly
  try {
    const probeLen = Math.min(8192, stat.size);
    const fd = fs.openSync(absPath, 'r');
    try {
      const probe = Buffer.allocUnsafe(probeLen);
      const bytesRead = fs.readSync(fd, probe, 0, probeLen, 0);
      for (let i = 0; i < bytesRead; i++) {
        if (probe[i] === 0) {
          return { kind: 'binary-asset', loc: 0 };
        }
      }
    } finally {
      fs.closeSync(fd);
    }

    const buf = fs.readFileSync(absPath);
    let lines = 1;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 10) lines++;
    }
    // Do not overcount a trailing POSIX newline.
    if (buf[buf.length - 1] === 10) lines--;
    return { kind: 'text', loc: lines };
  } catch {
    return { kind: 'unreadable', loc: 0 };
  }
}

/**
 * Computes a mathematically verified 100% coverage manifest:
 * Scanned + Excluded === Total (verified === true).
 */
export function runAudit(projectDir, { maxFilesPerShard = 30 } = {}) {
  const rootAbs = path.resolve(projectDir);
  let rootStat;
  try {
    rootStat = fs.statSync(rootAbs);
  } catch {
    throw new Error(`Audit target does not exist: ${rootAbs}`);
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`Audit target is not a directory: ${rootAbs}`);
  }
  const { source, files } = listFiles(rootAbs);

  const scanned = [];
  const excludedByReason = {
    lockfile: 0,
    'generated-code': 0,
    'test-file': 0,
    'binary-asset': 0,
    symlink: 0,
    unreadable: 0,
    'missing-or-submodule': 0,
    'non-source-asset': 0,
  };
  const languages = {};
  let totalLOC = 0;

  for (const rawPath of files) {
    const relPath = rawPath.replace(/\\/g, '/');
    const base = path.posix.basename(relPath);
    const ext = path.posix.extname(base).toLowerCase();

    if (LOCKFILES.has(base)) {
      excludedByReason.lockfile++;
      continue;
    }
    if (isGeneratedFile(relPath)) {
      excludedByReason['generated-code']++;
      continue;
    }
    if (isTestFile(relPath)) {
      excludedByReason['test-file']++;
      continue;
    }

    const lang = SOURCE_BASENAME_TO_LANG[base] || SOURCE_EXT_TO_LANG[ext] || (relPath.startsWith('.github/workflows/') && (ext === '.yml' || ext === '.yaml') ? 'yaml-ci' : null);
    if (!lang) {
      excludedByReason['non-source-asset']++;
      continue;
    }

    const info = inspectFile(path.join(rootAbs, relPath));
    if (info.kind !== 'text') {
      excludedByReason[info.kind]++;
      continue;
    }

    totalLOC += info.loc;
    languages[lang] = (languages[lang] || 0) + 1;
    scanned.push({ path: relPath, lang, loc: info.loc });
  }

  const excludedTotal = Object.values(excludedByReason).reduce((a, b) => a + b, 0);
  const total = files.length;
  const verified = scanned.length + excludedTotal === total;

  const shardSize = Math.max(1, maxFilesPerShard);
  const shards = [];
  for (let i = 0; i < scanned.length; i += shardSize) {
    const slice = scanned.slice(i, i + shardSize);
    shards.push({
      id: shards.length + 1,
      fileCount: slice.length,
      loc: slice.reduce((a, f) => a + f.loc, 0),
      files: slice.map((f) => f.path),
    });
  }
  const shardFileSum = shards.reduce((a, s) => a + s.fileCount, 0);
  const partitionVerified = shardFileSum === scanned.length;

  const topLargest = [...scanned].sort((a, b) => b.loc - a.loc).slice(0, 10);

  return {
    cwd: rootAbs,
    source,
    coverage: {
      scanned: scanned.length,
      excluded: excludedTotal,
      total,
      verified,
    },
    excludedByReason,
    languages,
    totalLOC,
    shards: {
      count: shards.length,
      partitionVerified,
      items: shards,
    },
    topLargest,
  };
}
