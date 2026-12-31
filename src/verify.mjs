import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { detectStacks } from './detector.mjs';

function loadChecks(projectDir) {
  const configPath = path.join(projectDir, 'agent-rail.json');
  if (fs.existsSync(configPath)) {
    let cfg;
    try {
      cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (err) {
      throw new Error(`Invalid agent-rail.json at ${configPath}: ${err.message}`);
    }
    if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg.checks)) {
      throw new Error(`Invalid agent-rail.json at ${configPath}: expected an object with a "checks" array`);
    }
    for (const [idx, item] of cfg.checks.entries()) {
      if (!item || typeof item !== 'object' || typeof item.cmd !== 'string' || !item.cmd.trim()) {
        throw new Error(`Invalid agent-rail.json at ${configPath}: checks[${idx}].cmd must be a non-empty string`);
      }
    }
    return { source: 'agent-rail.json', checks: cfg.checks };
  }
  const stacks = detectStacks(projectDir);
  return {
    source: 'auto-detected',
    checks: stacks.flatMap((s) => s.checks),
  };
}

export function runVerify(projectDir, { quick = false, silent = false } = {}) {
  const rootAbs = path.resolve(projectDir);
  let rootStat;
  try {
    rootStat = fs.statSync(rootAbs);
  } catch {
    throw new Error(`Verify target does not exist: ${rootAbs}`);
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`Verify target is not a directory: ${rootAbs}`);
  }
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
    const errorMsg = res.error ? res.error.message : null;
    const ok = !res.error && res.status === 0;
    if (errorMsg && !silent) {
      process.stderr.write(`[agent-rail] Spawn error for ${check.name}: ${errorMsg}\n`);
    }
    if (ok) passed++;
    else failed++;
    results.push({
      name: check.name,
      cmd: check.cmd,
      cwd: check.cwd || '.',
      ok,
      exitCode: res.status ?? 1,
      error: errorMsg,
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
