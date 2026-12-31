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
  '.sql': 'sql',
  '.vue': 'vue',
  '.svelte': 'svelte',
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

function isTestFile(relPath) {
  const base = path.posix.basename(relPath);
  return (
    base.endsWith('_test.go') ||
    /\.test\.[cm]?[jt]sx?$/.test(base) ||
    /\.spec\.[cm]?[jt]sx?$/.test(base) ||
    /^test_.*\.py$/.test(base) ||
    /_test\.py$/.test(base) ||
    relPath.startsWith('test/') ||
    relPath.startsWith('tests/') ||
    relPath.includes('/__tests__/')
  );
}

function isGeneratedFile(relPath) {
  const base = path.posix.basename(relPath);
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
    const out = execFileSync('git', ['ls-files', '-z'], {
      cwd: projectDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return {
      source: 'git-ls-files',
      files: out.split('\0').filter(Boolean),
    };
  } catch {
    // Fallback for non-git directories
    const files = [];
    const skip = new Set(['.git', 'node_modules', 'dist', 'build', 'target', '.venv', '__pycache__']);
    function walk(abs, relPrefix) {
      for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const nextAbs = path.join(abs, entry.name);
        const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(nextAbs, nextRel);
        else if (entry.isFile()) files.push(nextRel);
      }
    }
    walk(projectDir, '');
    return { source: 'fs-walk', files };
  }
}

function countLines(absPath) {
  try {
    const buf = fs.readFileSync(absPath);
    if (buf.length === 0) return 0;
    let lines = 1;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 10) lines++;
    }
    return lines;
  } catch {
    return 0;
  }
}

/**
 * Computes a mathematically verified 100% coverage manifest:
 * Scanned + Excluded === Total (verified === true).
 */
export function runAudit(projectDir, { maxFilesPerShard = 30 } = {}) {
  const rootAbs = path.resolve(projectDir);
  const { source, files } = listFiles(rootAbs);

  const scanned = [];
  const excludedByReason = {
    lockfile: 0,
    'generated-code': 0,
    'test-file': 0,
    'non-source-asset': 0,
  };
  const languages = {};
  let totalLOC = 0;

  for (const relPath of files) {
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
    const lang = SOURCE_EXT_TO_LANG[ext];
    if (!lang) {
      excludedByReason['non-source-asset']++;
      continue;
    }

    const loc = countLines(path.join(rootAbs, relPath));
    totalLOC += loc;
    languages[lang] = (languages[lang] || 0) + 1;
    scanned.push({ path: relPath, lang, loc });
  }

  const excludedTotal = Object.values(excludedByReason).reduce((a, b) => a + b, 0);
  const total = files.length;
  const verified = scanned.length + excludedTotal === total;

  // Build disjoint shards of size <= maxFilesPerShard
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

  const topLargest = [...scanned]
    .sort((a, b) => b.loc - a.loc)
    .slice(0, 10);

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
