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
  '.tfvars': 'terraform',
  '.hcl': 'hcl',
  '.proto': 'protobuf',
  '.graphql': 'graphql',
  '.gql': 'graphql',
  '.sol': 'solidity',
  '.nix': 'nix',
  '.r': 'r',
  '.jl': 'julia',
  '.groovy': 'groovy',
  '.gradle': 'groovy',
  '.m': 'objc',
  '.mm': 'objc',
  '.pl': 'perl',
  '.pm': 'perl',
  '.clj': 'clojure',
  '.cljs': 'clojure',
  '.erl': 'erlang',
  '.hrl': 'erlang',
  '.ml': 'ocaml',
  '.mli': 'ocaml',
  '.hs': 'haskell',
  '.wat': 'wasm',
  '.prisma': 'prisma',
  '.cmake': 'cmake',
  '.conf': 'config',
  '.nginx': 'config',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.ini': 'config',
  '.cfg': 'config',
  '.xml': 'xml',
};

const SOURCE_BASENAME_TO_LANG = {
  Dockerfile: 'dockerfile',
  Containerfile: 'dockerfile',
  Makefile: 'makefile',
  GNUmakefile: 'makefile',
  Justfile: 'justfile',
  Jenkinsfile: 'groovy',
  Vagrantfile: 'ruby',
  Caddyfile: 'config',
};

function detectNamedLang(relPath, base, ext) {
  if (relPath.startsWith('.github/workflows/') && (ext === '.yml' || ext === '.yaml')) {
    return 'yaml-ci';
  }
  if (SOURCE_BASENAME_TO_LANG[base]) return SOURCE_BASENAME_TO_LANG[base];
  if (base.startsWith('Dockerfile.') || base.endsWith('.Dockerfile') || base.startsWith('Containerfile.')) {
    return 'dockerfile';
  }
  if (base.startsWith('Makefile.')) return 'makefile';
  if (SOURCE_EXT_TO_LANG[ext]) return SOURCE_EXT_TO_LANG[ext];
  return null;
}

function detectShebangLang(firstLine) {
  if (!firstLine || !firstLine.startsWith('#!')) return null;
  const line = firstLine.toLowerCase();
  if (/\b(ba|z|da|k|a)?sh\b/.test(line)) return 'shell';
  if (/\bpython[0-9.]*\b/.test(line)) return 'python';
  if (/\b(node|deno|bun)\b/.test(line)) return 'js';
  if (/\bruby\b/.test(line)) return 'ruby';
  if (/\bperl\b/.test(line)) return 'perl';
  if (/\bphp\b/.test(line)) return 'php';
  if (/\bpwsh\b/.test(line)) return 'powershell';
  return 'shell';
}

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
    /^test\//.test(normalized) ||
    /(^|\/)(tests|__tests__)\//.test(normalized) ||
    /(^|\/)src\/test\/java\//.test(normalized)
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
    // Combine tracked files (including initialized submodules) with untracked non-ignored files.
    // Git forbids passing --recurse-submodules and --others in a single invocation, so run both.
    const tracked = execFileSync('git', ['ls-files', '-z', '--cached', '--recurse-submodules'], {
      cwd: projectDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const untracked = execFileSync('git', ['ls-files', '-z', '--others', '--exclude-standard'], {
      cwd: projectDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const deduped = [
      ...new Set([
        ...tracked.split('\0').filter(Boolean),
        ...untracked.split('\0').filter(Boolean),
      ]),
    ];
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
    let firstLine = '';
    try {
      const probe = Buffer.allocUnsafe(probeLen);
      const bytesRead = fs.readSync(fd, probe, 0, probeLen, 0);
      for (let i = 0; i < bytesRead; i++) {
        if (probe[i] === 0) {
          return { kind: 'binary-asset', loc: 0, firstLine: '' };
        }
      }
      const nlIdx = probe.indexOf(10);
      const end = nlIdx >= 0 && nlIdx < bytesRead ? nlIdx : Math.min(bytesRead, 256);
      firstLine = probe.subarray(0, end).toString('utf8').trim();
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
    return { kind: 'text', loc: lines, firstLine };
  } catch {
    return { kind: 'unreadable', loc: 0, firstLine: '' };
  }
}

/**
 * Computes a mathematically verified 100% coverage manifest:
 * Scanned + Excluded === Total (verified === true).
 */
export function runAudit(projectDir, { maxFilesPerShard = 30, includeTests = false } = {}) {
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
    if (!includeTests && isTestFile(relPath)) {
      excludedByReason['test-file']++;
      continue;
    }

    // Check lstat first so symlinks and uninitialized submodules are classified accurately
    // instead of falling into non-source-asset when they lack an extension.
    const absPath = path.join(rootAbs, relPath);
    let lang = detectNamedLang(relPath, base, ext);
    if (!lang && ext !== '') {
      let lstat;
      try {
        lstat = fs.lstatSync(absPath);
      } catch {
        excludedByReason['missing-or-submodule']++;
        continue;
      }
      if (lstat.isSymbolicLink()) {
        excludedByReason.symlink++;
        continue;
      }
      if (!lstat.isFile()) {
        excludedByReason['missing-or-submodule']++;
        continue;
      }
      excludedByReason['non-source-asset']++;
      continue;
    }

    const info = inspectFile(absPath);
    if (info.kind !== 'text') {
      excludedByReason[info.kind]++;
      continue;
    }

    if (!lang) {
      lang = detectShebangLang(info.firstLine);
      if (!lang) {
        excludedByReason['non-source-asset']++;
        continue;
      }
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
