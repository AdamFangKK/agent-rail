import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inspectAdapters, installAdapters, uninstallAdapters } from '../src/adapters.mjs';
import { runAudit } from '../src/audit.mjs';
import { detectStacks } from '../src/detector.mjs';
import { initProject } from '../src/init.mjs';
import { runVerify } from '../src/verify.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('adapters: install backs up existing unmanaged rules, installs cleanly, and uninstalls safely', (t) => {
  const fakeHome = makeTempDir('agent-rail-home-');
  t.after(() => fs.rmSync(fakeHome, { recursive: true, force: true }));

  // Simulate pre-installed Antigravity & Claude Code with existing custom Claude rule
  fs.mkdirSync(path.join(fakeHome, '.gemini'), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });
  const customClaudePath = path.join(fakeHome, '.claude', 'CLAUDE.md');
  fs.writeFileSync(customClaudePath, '# My custom pre-existing rule\n', 'utf8');

  const res = installAdapters({ homeDir: fakeHome, lang: 'en' });
  assert.equal(res.selectedCount, 2);
  const claudeResult = res.results.find((r) => r.id === 'claude-code');
  assert.ok(claudeResult, 'claude-code should be installed');
  assert.ok(claudeResult.backupPath && fs.existsSync(claudeResult.backupPath), 'unmanaged file must be backed up');
  assert.equal(fs.readFileSync(claudeResult.backupPath, 'utf8'), '# My custom pre-existing rule\n');

  // Inspect status reports installed
  const statusRows = inspectAdapters({ homeDir: fakeHome });
  assert.equal(statusRows.find((r) => r.id === 'antigravity')?.status, 'installed');
  assert.equal(statusRows.find((r) => r.id === 'claude-code')?.status, 'installed');

  // Uninstall removes only managed files and leaves backups untouched
  const removed = uninstallAdapters({ homeDir: fakeHome });
  assert.equal(removed.filter((r) => r.action === 'removed').length, 2);
  assert.equal(fs.existsSync(claudeResult.backupPath), true);
});

test('detector & init: detects multi-stack monorepo (Go + TS + Python) and generates guardrails', (t) => {
  const repo = makeTempDir('agent-rail-mono-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  fs.writeFileSync(path.join(repo, 'go.mod'), 'module example.com/demo\n\ngo 1.24\n', 'utf8');
  fs.mkdirSync(path.join(repo, 'web'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, 'web', 'package.json'),
    JSON.stringify({ name: 'web', scripts: { typecheck: 'tsc --noEmit', test: 'node -e "process.exit(0)"', build: 'echo ok' } }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, 'web', 'tsconfig.json'), '{}', 'utf8');
  fs.mkdirSync(path.join(repo, 'ml'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'ml', 'pyproject.toml'), '[project]\nname = "ml"\n', 'utf8');

  const stacks = detectStacks(repo);
  const ids = stacks.map((s) => `${s.id}@${s.dir}`);
  assert.ok(ids.includes('go@.'));
  assert.ok(ids.includes('node@web'));
  assert.ok(ids.includes('python@ml'));

  const initRes = initProject(repo);
  assert.deepEqual(initRes.written.sort(), ['.github/workflows/agent-rail-ci.yml', 'AGENTS.md', 'agent-rail.json']);
  const agentsMd = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.ok(agentsMd.split('\n').length < 80, 'AGENTS.md must stay under 80 lines');

  // Re-running init without --force must not overwrite existing files
  const secondInit = initProject(repo);
  assert.equal(secondInit.written.length, 0);
  assert.equal(secondInit.skipped.length, 3);
});

test('audit invariant: Scanned + Excluded === Total and disjoint shards cover 100% of scanned files', (t) => {
  const repo = makeTempDir('agent-rail-audit-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'src', 'b.go'), 'package main\nfunc main() {}\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'src', 'c.py'), 'print(1)\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'test', 'a.test.ts'), 'test("x", () => {})\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'package-lock.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(repo, 'README.md'), '# hi\n', 'utf8');

  const report = runAudit(repo, { maxFilesPerShard: 2 });
  assert.equal(report.coverage.verified, true);
  assert.equal(report.coverage.scanned + report.coverage.excluded, report.coverage.total);
  assert.equal(report.coverage.scanned, 3);
  assert.equal(report.coverage.excluded, 3);
  assert.equal(report.shards.partitionVerified, true);
  assert.equal(report.shards.count, 2);

  // Disjointness invariant: union of shard files equals scanned count with zero duplicates
  const seen = new Set(report.shards.items.flatMap((s) => s.files));
  assert.equal(seen.size, report.coverage.scanned);
});

test('verify & CLI end-to-end: runs configured checks and returns accurate exit codes', (t) => {
  const repo = makeTempDir('agent-rail-verify-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(repo, 'agent-rail.json'),
    JSON.stringify({
      version: 1,
      checks: [
        { name: 'pass-check', cmd: 'node -e "process.exit(0)"', cwd: '.', quick: true },
        { name: 'slow-fail', cmd: 'node -e "process.exit(1)"', cwd: '.', quick: false },
      ],
    }),
    'utf8'
  );

  const quickRes = runVerify(repo, { quick: true, silent: true });
  assert.equal(quickRes.ok, true);
  assert.equal(quickRes.passed, 1);

  const fullRes = runVerify(repo, { quick: false, silent: true });
  assert.equal(fullRes.ok, false);
  assert.equal(fullRes.failed, 1);

  // Smoke CLI --version
  const binPath = path.resolve(import.meta.dirname, '..', 'bin', 'agent-rail.mjs');
  const out = execFileSync(process.execPath, [binPath, '--version'], { encoding: 'utf8' }).trim();
  assert.match(out, /^\d+\.\d+\.\d+$/);
});
