import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectAdapters, installAdapters, uninstallAdapters } from '../src/adapters.mjs';
import { runAudit } from '../src/audit.mjs';
import { detectStacks } from '../src/detector.mjs';
import { initProject } from '../src/init.mjs';
import { runVerify } from '../src/verify.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'agent-rail.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('adapters: preserves foreign symlinks & dangling symlinks with backup, detects outdated managed copies', (t) => {
  const fakeHome = makeTempDir('agent-rail-home-');
  t.after(() => fs.rmSync(fakeHome, { recursive: true, force: true }));

  fs.mkdirSync(path.join(fakeHome, '.gemini'), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true });

  // Foreign symlink pointing outside agent-rail
  const userDotfile = path.join(fakeHome, 'my-dotfile.md');
  fs.writeFileSync(userDotfile, '# Dotfile\n', 'utf8');
  const claudeTarget = path.join(fakeHome, '.claude', 'CLAUDE.md');
  fs.symlinkSync(userDotfile, claudeTarget);

  // Dangling foreign symlink
  const codexTarget = path.join(fakeHome, '.codex', 'AGENTS.md');
  fs.symlinkSync(path.join(fakeHome, 'does-not-exist.md'), codexTarget);

  // Status must NOT claim foreign symlinks are installed
  const before = inspectAdapters({ homeDir: fakeHome });
  assert.equal(before.find((r) => r.id === 'claude-code')?.status, 'custom-unmanaged');
  assert.equal(before.find((r) => r.id === 'codex')?.status, 'custom-unmanaged');

  // Uninstall must NOT delete foreign symlinks
  const preUninstall = uninstallAdapters({ homeDir: fakeHome });
  assert.equal(preUninstall.filter((r) => r.action === 'removed').length, 0);
  assert.equal(fs.lstatSync(claudeTarget).isSymbolicLink(), true);

  // Install must back up foreign symlink AND dangling symlink without crashing
  const res = installAdapters({ homeDir: fakeHome, lang: 'en' });
  assert.equal(res.selectedCount, 3);
  const claudeRes = res.results.find((r) => r.id === 'claude-code');
  const codexRes = res.results.find((r) => r.id === 'codex');
  assert.ok(claudeRes?.backupPath, 'foreign symlink must be backed up');
  assert.ok(codexRes?.backupPath, 'dangling symlink must be backed up without ENOENT');

  // Mutate managed copy hash to simulate outdated version after npm update
  const geminiTarget = path.join(fakeHome, '.gemini', 'GEMINI.md');
  const mutated = fs.readFileSync(geminiTarget, 'utf8').replace(/sha256=[a-f0-9]+/, 'sha256=000000000000');
  fs.writeFileSync(geminiTarget, mutated, 'utf8');
  const after = inspectAdapters({ homeDir: fakeHome });
  assert.equal(after.find((r) => r.id === 'antigravity')?.status, 'outdated');
  assert.equal(after.find((r) => r.id === 'claude-code')?.status, 'installed');

  // Clean uninstall removes only managed files
  const removed = uninstallAdapters({ homeDir: fakeHome });
  assert.equal(removed.filter((r) => r.action === 'removed').length, 3);
});

test('detector & init: handles workspace parent lockfiles, spaces in dirs, Java/Python CI, and skips empty Node stacks', (t) => {
  const repo = makeTempDir('agent-rail-mono-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  fs.writeFileSync(path.join(repo, 'go.mod'), 'module example.com/demo\n\ngo 1.24\n', 'utf8');

  // Workspace lockfile in web/bun.lock, actual package in web/default/package.json
  fs.mkdirSync(path.join(repo, 'web', 'default'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'web', 'bun.lock'), '', 'utf8');
  fs.writeFileSync(path.join(repo, 'web', 'package.json'), JSON.stringify({ name: 'ws', private: true }), 'utf8');
  fs.writeFileSync(
    path.join(repo, 'web', 'default', 'package.json'),
    JSON.stringify({ name: 'app', scripts: { typecheck: 'tsc --noEmit', build: 'echo ok' } }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, 'web', 'default', 'tsconfig.json'), '{}', 'utf8');

  // Directory with spaces + Java Maven
  fs.mkdirSync(path.join(repo, 'my service'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'my service', 'pom.xml'), '<project/>', 'utf8');

  // Python stack
  fs.mkdirSync(path.join(repo, 'ml'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'ml', 'pyproject.toml'), '[project]\nname = "ml"\n', 'utf8');

  const stacks = detectStacks(repo);
  const webApp = stacks.find((s) => s.dir === 'web/default');
  assert.ok(webApp, 'web/default should be detected');
  assert.equal(webApp.packageManager, 'bun', 'must inherit bun.lock from parent workspace dir');
  assert.equal(webApp.lockfileDir, 'web');

  const initRes = initProject(repo);
  assert.deepEqual(initRes.written.sort(), ['.github/workflows/agent-rail-ci.yml', 'AGENTS.md', 'agent-rail.json']);

  const ciYml = fs.readFileSync(path.join(repo, '.github', 'workflows', 'agent-rail-ci.yml'), 'utf8');
  assert.ok(ciYml.includes('java-guardrails:'), 'must emit Java CI job');
  assert.ok(ciYml.includes('pip install'), 'Python CI must install pytest before running it');
  assert.ok(ciYml.includes('"my service"'), 'paths with spaces must be YAML-quoted');
  assert.ok(!ciYml.includes('No scripts configured'), 'empty root workspace package.json must not emit dummy CI step');

  const agentsMd = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.ok(agentsMd.split('\n').length < 80, 'AGENTS.md must stay under 80 lines');
});

test('audit invariants: includes untracked files, accurate LOC, binary/nested-test/Dockerfile classification', (t) => {
  const repo = makeTempDir('agent-rail-audit-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  // Init git repo with 1 tracked file + 1 untracked file (both MUST be covered!)
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'packages', 'api', 'tests'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n', 'utf8'); // exactly 2 lines
  fs.writeFileSync(path.join(repo, 'Dockerfile'), 'FROM node:22\n', 'utf8'); // untracked, extensionless source
  fs.writeFileSync(path.join(repo, 'src', 'style.css'), 'body { color: red; }\n', 'utf8'); // untracked CSS
  fs.writeFileSync(path.join(repo, 'packages', 'api', 'tests', 'foo.ts'), 'export {};\n', 'utf8'); // nested test dir
  fs.writeFileSync(path.join(repo, 'src', 'fake.sql'), Buffer.from([0x00, 0x01, 0x02, 0x03])); // binary file
  fs.writeFileSync(path.join(repo, 'package-lock.json'), '{}', 'utf8');

  execFileSync('git', ['add', 'src/a.ts', 'package-lock.json'], { cwd: repo, stdio: 'ignore' });

  const report = runAudit(repo, { maxFilesPerShard: 2 });
  assert.equal(report.coverage.verified, true);
  assert.equal(report.coverage.scanned + report.coverage.excluded, report.coverage.total);
  // Must see all 6 files (2 tracked + 4 untracked)
  assert.equal(report.coverage.total, 6);
  // Scanned: src/a.ts (2L), Dockerfile (1L), src/style.css (1L) => 3 files, 4 LOC exact
  assert.equal(report.coverage.scanned, 3);
  assert.equal(report.totalLOC, 4, 'LOC must not overcount trailing newlines');
  assert.equal(report.excludedByReason['test-file'], 1, 'nested packages/api/tests/ must be classified as test-file');
  assert.equal(report.excludedByReason['binary-asset'], 1, 'null-byte file must be classified as binary-asset');
  assert.equal(report.shards.partitionVerified, true);
});

test('verify & CLI: surfaces invalid config, spawn errors, and supports space-separated flags via util.parseArgs', (t) => {
  const repo = makeTempDir('agent-rail-verify-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  // Malformed agent-rail.json must fail explicitly instead of silently falling back
  fs.writeFileSync(path.join(repo, 'agent-rail.json'), '{bad json', 'utf8');
  assert.throws(() => runVerify(repo, { silent: true }), /agent-rail\.json/);

  // Spawn error (invalid cwd) must surface error message
  fs.writeFileSync(
    path.join(repo, 'agent-rail.json'),
    JSON.stringify({
      version: 1,
      checks: [{ name: 'bad-cwd', cmd: 'echo hi', cwd: './no-such-dir', quick: true }],
    }),
    'utf8'
  );
  const badRes = runVerify(repo, { silent: true });
  assert.equal(badRes.ok, false);
  assert.ok(badRes.results[0].error, 'spawn error message must be surfaced');

  // Space-separated flags (--shard-size 10, --lang zh) must work, invalid --tools must exit 1
  const auditOut = execFileSync(process.execPath, [BIN_PATH, 'audit', '--shard-size', '10', repo], { encoding: 'utf8' });
  assert.match(auditOut, /Coverage/);

  const badTool = spawnSync(process.execPath, [BIN_PATH, 'install', '--tools', 'nonexistent-tool'], { encoding: 'utf8' });
  assert.notEqual(badTool.status, 0, 'invalid --tools must fail with non-zero exit');
});
