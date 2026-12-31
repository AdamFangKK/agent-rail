import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { detectStacks } from './detector.mjs';

function loadChecks(projectDir) {
  const configPath = path.join(projectDir, 'agent-rail.json');
  if (fs.existsSync(configPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (Array.isArray(cfg.checks)) {
        return { source: 'agent-rail.json', checks: cfg.checks };
      }
    } catch {
      // fall back to live detection
    }
  }
  const stacks = detectStacks(projectDir);
  return {
    source: 'auto-detected',
    checks: stacks.flatMap((s) => s.checks),
  };
}

export function runVerify(projectDir, { quick = false, silent = false } = {}) {
  const rootAbs = path.resolve(projectDir);
  const { source, checks } = loadChecks(rootAbs);
  const selected = quick ? checks.filter((c) => c.quick !== false) : checks;

  const results = [];
  let passed = 0;
  let failed = 0;

  for (const check of selected) {
    const workDir = path.resolve(rootAbs, check.cwd || '.');
    const started = Date.now();
    if (!silent) {
      process.stdout.write(`\n[agent-rail] Running: ${check.name} -> ${check.cmd}\n`);
    }
    const res = spawnSync(check.cmd, {
      cwd: workDir,
      shell: true,
      stdio: silent ? 'pipe' : 'inherit',
      env: process.env,
    });
    const durationMs = Date.now() - started;
    const ok = res.status === 0;
    if (ok) passed++;
    else failed++;
    results.push({
      name: check.name,
      cmd: check.cmd,
      cwd: check.cwd || '.',
      ok,
      exitCode: res.status ?? 1,
      durationMs,
    });
  }

  return {
    cwd: rootAbs,
    source,
    total: selected.length,
    passed,
    failed,
    ok: failed === 0,
    results,
  };
}
