#!/usr/bin/env node
/**
 * Reproducible CLI performance & determinism benchmark for agent-rail.
 * Zero external dependencies — run via `npm run bench` or `node benchmarks/cli-bench.mjs [extraRepoPath]`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { detectStacks } from '../src/detector.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'agent-rail.mjs');

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function timeRuns(fn, { warmup = 1, runs = 5 } = {}) {
  let lastResult;
  for (let i = 0; i < warmup; i++) lastResult = fn();
  const times = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    lastResult = fn();
    times.push(performance.now() - t0);
  }
  return {
    medianMs: Number(median(times).toFixed(1)),
    minMs: Number(Math.min(...times).toFixed(1)),
    maxMs: Number(Math.max(...times).toFixed(1)),
    runs,
    result: lastResult,
  };
}

function runCli(args, env = process.env) {
  return execFileSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    env,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function createSyntheticMonorepo(baseDir) {
  fs.mkdirSync(baseDir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: baseDir });
  execFileSync('git', ['config', 'user.email', 'bench@example.com'], { cwd: baseDir });
  execFileSync('git', ['config', 'user.name', 'Bench'], { cwd: baseDir });

  // Go backend (400 source + 80 test files)
  fs.writeFileSync(path.join(baseDir, 'go.mod'), 'module example.com/bench\n\ngo 1.24\n');
  const goBody = Array.from({ length: 120 }, (_, i) => `func Fn${i}(x int) int { return x + ${i} }`).join('\n') + '\n';
  for (let i = 0; i < 400; i++) {
    const dir = path.join(baseDir, 'backend', `pkg${i % 20}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `mod_${i}.go`), `package pkg${i % 20}\n${goBody}`);
  }
  for (let i = 0; i < 80; i++) {
    const dir = path.join(baseDir, 'backend', `pkg${i % 20}`);
    fs.writeFileSync(path.join(dir, `mod_${i}_test.go`), `package pkg${i % 20}\nimport "testing"\nfunc Test${i}(t *testing.T) {}\n`);
  }

  // TS frontend (350 source + 70 test files + lockfile)
  const webDir = path.join(baseDir, 'web');
  fs.mkdirSync(webDir, { recursive: true });
  fs.writeFileSync(path.join(webDir, 'package.json'), JSON.stringify({
    name: 'bench-web',
    scripts: { typecheck: 'tsc --noEmit', test: 'vitest run', build: 'vite build' },
  }, null, 2));
  fs.writeFileSync(path.join(webDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  const tsBody = Array.from({ length: 100 }, (_, i) => `export const v${i}: number = ${i};`).join('\n') + '\n';
  for (let i = 0; i < 350; i++) {
    const dir = path.join(webDir, 'src', `feat${i % 15}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `comp_${i}.tsx`), tsBody);
  }
  for (let i = 0; i < 70; i++) {
    const dir = path.join(webDir, 'src', `feat${i % 15}`);
    fs.writeFileSync(path.join(dir, `comp_${i}.test.ts`), `export const t${i} = true;\n`);
  }

  // Python worker (60 source + 20 test + 20 non-source assets = 1,000+ total files)
  const pyDir = path.join(baseDir, 'worker');
  fs.mkdirSync(pyDir, { recursive: true });
  fs.writeFileSync(path.join(pyDir, 'pyproject.toml'), '[project]\nname = "worker"\n');
  const pyBody = Array.from({ length: 90 }, (_, i) => `def f_${i}(x: int) -> int:\n    return x + ${i}`).join('\n') + '\n';
  for (let i = 0; i < 60; i++) {
    fs.writeFileSync(path.join(pyDir, `job_${i}.py`), pyBody);
  }
  for (let i = 0; i < 20; i++) {
    fs.writeFileSync(path.join(pyDir, `test_job_${i}.py`), `def test_${i}():\n    assert True\n`);
  }
  const assetsDir = path.join(baseDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  for (let i = 0; i < 16; i++) {
    fs.writeFileSync(path.join(assetsDir, `img_${i}.bin`), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, i]));
  }

  execFileSync('git', ['add', '.'], { cwd: baseDir });
  execFileSync('git', ['commit', '-q', '-m', 'bench fixture'], { cwd: baseDir });
}

function measureConstitutionFootprint() {
  const en = fs.readFileSync(path.join(ROOT, 'core', 'CONSTITUTION.md'), 'utf8');
  const zh = fs.readFileSync(path.join(ROOT, 'core', 'CONSTITUTION.zh-CN.md'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return {
    runtimeDependencies: Object.keys(pkg.dependencies || {}).length,
    enLines: en.split(/\r?\n/).length,
    enBytes: Buffer.byteLength(en, 'utf8'),
    enWords: en.trim().split(/\s+/).length,
    zhLines: zh.split(/\r?\n/).length,
    zhBytes: Buffer.byteLength(zh, 'utf8'),
    zhChars: zh.length,
  };
}

function benchRepo(label, repoPath) {
  const auditRun = timeRuns(() => JSON.parse(runCli(['audit', repoPath, '--json'])));
  const detectRun = timeRuns(() => detectStacks(repoPath));
  const a = auditRun.result;
  const d = detectRun.result;
  return {
    label,
    totalFiles: a.coverage.total,
    scannedFiles: a.coverage.scanned,
    excludedFiles: a.coverage.excluded,
    coverageVerified: a.coverage.verified,
    partitionVerified: a.shards.partitionVerified,
    shardCount: a.shards.count,
    totalLOC: a.totalLOC,
    stacksDetected: d.map((s) => `${s.label}(${s.dir})`),
    auditMedianMs: auditRun.medianMs,
    auditMinMs: auditRun.minMs,
    auditMaxMs: auditRun.maxMs,
    detectMedianMs: detectRun.medianMs,
  };
}

function benchAdapters() {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rail-bench-home-'));
  try {
    const env = { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome };
    // Create tool root dirs so all 6 adapters are detected
    for (const dir of ['.gemini', '.claude', '.codex', '.cursor', '.codeium/windsurf/memories', '.config/opencode']) {
      fs.mkdirSync(path.join(tmpHome, dir), { recursive: true });
    }
    const installRun = timeRuns(() => runCli(['install', '--all', '--lang=en'], env), { warmup: 1, runs: 5 });
    const statusRun = timeRuns(() => JSON.parse(runCli(['status', '--json'], env)), { warmup: 1, runs: 5 });
    const uninstallOut = runCli(['uninstall'], env);
    return {
      toolsCount: statusRun.result.length,
      allInstalled: statusRun.result.every((t) => t.status === 'installed' && t.mode === 'managed-copy'),
      installAllMedianMs: installRun.medianMs,
      statusMedianMs: statusRun.medianMs,
      uninstallOk: uninstallOut.includes('[removed]'),
    };
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
}

const tmpMonorepo = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rail-bench-repo-'));
try {
  createSyntheticMonorepo(tmpMonorepo);
  const repos = [
    benchRepo('agent-rail (self)', ROOT),
    benchRepo('synthetic-1000-file-monorepo (Go+TS+Py)', tmpMonorepo),
  ];
  const extraPath = process.argv[2];
  if (extraPath && fs.existsSync(extraPath)) {
    repos.push(benchRepo(path.basename(extraPath) + ' (real-world monorepo)', path.resolve(extraPath)));
  }

  const report = {
    timestamp: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model || 'unknown',
    },
    footprint: measureConstitutionFootprint(),
    adapters: benchAdapters(),
    repositories: repos,
  };

  console.log(JSON.stringify(report, null, 2));
} finally {
  fs.rmSync(tmpMonorepo, { recursive: true, force: true });
}
