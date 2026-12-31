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
import { runScan } from '../src/scan.mjs';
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

  // Foreign symlink & dangling symlink (skip symlink setup on non-admin Windows EPERM)
  const userDotfile = path.join(fakeHome, 'my-dotfile.md');
  fs.writeFileSync(userDotfile, '# Dotfile\n', 'utf8');
  const claudeTarget = path.join(fakeHome, '.claude', 'CLAUDE.md');
  const codexTarget = path.join(fakeHome, '.codex', 'AGENTS.md');
  let symlinksSupported = true;
  try {
    fs.symlinkSync(userDotfile, claudeTarget);
    fs.symlinkSync(path.join(fakeHome, 'does-not-exist.md'), codexTarget);
  } catch (err) {
    if (err && err.code === 'EPERM') {
      symlinksSupported = false;
      fs.writeFileSync(claudeTarget, '# Dotfile\n', 'utf8');
      fs.writeFileSync(codexTarget, '# Old codex\n', 'utf8');
    } else {
      throw err;
    }
  }

  // Status must NOT claim foreign symlinks are installed
  const before = inspectAdapters({ homeDir: fakeHome });
  assert.equal(before.find((r) => r.id === 'claude-code')?.status, 'custom-unmanaged');
  assert.equal(before.find((r) => r.id === 'codex')?.status, 'custom-unmanaged');

  // Uninstall must NOT delete foreign symlinks/files
  const preUninstall = uninstallAdapters({ homeDir: fakeHome });
  assert.equal(preUninstall.filter((r) => r.action === 'removed').length, 0);
  if (symlinksSupported) {
    assert.equal(fs.lstatSync(claudeTarget).isSymbolicLink(), true);
  }

  // Install must back up foreign symlink AND dangling symlink without crashing, using self-contained managed-copy
  const res = installAdapters({ homeDir: fakeHome, lang: 'en' });
  assert.equal(res.selectedCount, 3);
  const claudeRes = res.results.find((r) => r.id === 'claude-code');
  const codexRes = res.results.find((r) => r.id === 'codex');
  assert.equal(claudeRes?.mode, 'managed-copy');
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
    JSON.stringify({ name: 'app', scripts: { test: 'vitest run', build: 'echo ok' } }),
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
  assert.ok(webApp.checks.some((c) => c.cmd === 'bun run test'), 'must use bun run test instead of bun test');
  assert.ok(webApp.checks.some((c) => c.cmd === 'bunx tsc --noEmit'), 'must use bunx tsc for bun stack');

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

  // Nonexistent directory must throw instead of silently succeeding
  assert.throws(() => runAudit(path.join(repo, 'does-not-exist')), /does not exist/);
  assert.throws(() => runVerify(path.join(repo, 'does-not-exist')), /does not exist/);

  // Malformed or null agent-rail.json must fail explicitly instead of raw TypeError
  fs.writeFileSync(path.join(repo, 'agent-rail.json'), 'null', 'utf8');
  assert.throws(() => runVerify(repo, { silent: true }), /agent-rail\.json/);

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

  // Space-separated flags (--shard-size 10) must work; invalid or empty --tools must exit 1
  const auditOut = execFileSync(process.execPath, [BIN_PATH, 'audit', '--shard-size', '10', repo], { encoding: 'utf8' });
  assert.match(auditOut, /Coverage/);

  const badTool = spawnSync(process.execPath, [BIN_PATH, 'install', '--tools', 'nonexistent-tool'], { encoding: 'utf8' });
  assert.notEqual(badTool.status, 0, 'invalid --tools must fail with non-zero exit');

  const emptyTool = spawnSync(process.execPath, [BIN_PATH, 'uninstall', '--tools', ''], { encoding: 'utf8' });
  assert.notEqual(emptyTool.status, 0, 'empty --tools must fail instead of targeting all tools');

  // Compact-by-default token hygiene: noisy passing checks must NOT dump hundreds of lines to stdout unless --verbose
  fs.writeFileSync(
    path.join(repo, 'agent-rail.json'),
    JSON.stringify({
      version: 1,
      checks: [
        {
          name: 'noisy-pass',
          cmd: `"${process.execPath}" -e "for(let i=0;i<300;i++) console.log('PASS_LINE_' + i)"`,
          quick: true,
        },
      ],
    }),
    'utf8'
  );
  const quietPass = spawnSync(process.execPath, [BIN_PATH, 'verify', repo], { encoding: 'utf8' });
  assert.equal(quietPass.status, 0);
  assert.ok(!quietPass.stdout.includes('PASS_LINE_150'), 'default verify must suppress noisy passing logs to save tokens');
  assert.match(quietPass.stdout, /\[PASS\] noisy-pass/);

  const verbosePass = spawnSync(process.execPath, [BIN_PATH, 'verify', repo, '--verbose'], { encoding: 'utf8' });
  assert.equal(verbosePass.status, 0);
  assert.ok(verbosePass.stdout.includes('PASS_LINE_150'), '--verbose must stream full passing logs when requested');

  // Failing check must still surface diagnostic stderr/stdout automatically even without --verbose
  fs.writeFileSync(
    path.join(repo, 'agent-rail.json'),
    JSON.stringify({
      version: 1,
      checks: [
        {
          name: 'loud-fail',
          cmd: `"${process.execPath}" -e "console.error('ROOT_CAUSE_ASSERTION_42'); process.exit(1)"`,
          quick: true,
        },
      ],
    }),
    'utf8'
  );
  const compactFail = spawnSync(process.execPath, [BIN_PATH, 'verify', repo], { encoding: 'utf8' });
  assert.notEqual(compactFail.status, 0);
  assert.match(compactFail.stderr, /ROOT_CAUSE_ASSERTION_42/, 'failing check must surface diagnostic failure output');
});

test('detector: supports hyphenated type-check, solution-style tsconfig references, and zero-config unittest Python repos', (t) => {
  const repo = makeTempDir('agent-rail-dogfood-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  // 1. Vue app using hyphenated "type-check"
  fs.mkdirSync(path.join(repo, 'admin'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'admin', 'package-lock.json'), '{}', 'utf8');
  fs.writeFileSync(
    path.join(repo, 'admin', 'package.json'),
    JSON.stringify({
      name: 'admin',
      scripts: { 'type-check': 'vue-tsc --build', test: 'node --test', build: 'vite build' },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(repo, 'admin', 'tsconfig.json'),
    JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }] }),
    'utf8'
  );

  // 2. Solution-style tsconfig without typecheck/type-check script -> must use tsc -b --noEmit (not 0-file tsc --noEmit)
  fs.mkdirSync(path.join(repo, 'ref-only'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'ref-only', 'package.json'), JSON.stringify({ name: 'ref-only' }), 'utf8');
  fs.writeFileSync(
    path.join(repo, 'ref-only', 'tsconfig.json'),
    JSON.stringify({ files: [], references: [{ path: './tsconfig.node.json' }] }),
    'utf8'
  );

  // 3. Zero-config stdlib Python repository (no pyproject.toml / requirements.txt, only tests/test_*.py)
  fs.mkdirSync(path.join(repo, 'lakehouse', 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, 'lakehouse', 'tests', 'test_smoke.py'),
    'import unittest\nclass SmokeTest(unittest.TestCase):\n    def test_ok(self):\n        self.assertEqual(1 + 1, 2)\n',
    'utf8'
  );

  const stacks = detectStacks(repo);
  const adminStack = stacks.find((s) => s.dir === 'admin');
  assert.ok(adminStack, 'admin stack must be detected');
  assert.ok(
    adminStack.checks.some((c) => c.cmd === 'npm run type-check' && c.quick === true),
    'must prefer scripts["type-check"] over 0-file tsc --noEmit'
  );

  const refOnlyStack = stacks.find((s) => s.dir === 'ref-only');
  assert.ok(refOnlyStack, 'ref-only stack must be detected');
  assert.ok(
    refOnlyStack.checks.some((c) => c.cmd === 'npx tsc -b --noEmit'),
    'solution-style tsconfig with references and empty files[] must run tsc -b --noEmit'
  );

  const pyStack = stacks.find((s) => s.dir === 'lakehouse' && s.id === 'python');
  assert.ok(pyStack, 'zero-config Python unittest repo must be detected');
  assert.match(pyStack.checks[0].cmd, /unittest discover -s tests/);

  const pyVerify = runVerify(path.join(repo, 'lakehouse'), { silent: true });
  assert.equal(pyVerify.ok, true, 'stdlib unittest check must execute and pass without pytest installed');
  assert.equal(pyVerify.passed, 1);
});

test('cli: audit --json drains >64KB stdout pipes cleanly without truncation and status --json returns valid JSON', (t) => {
  const repo = makeTempDir('agent-rail-large-json-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  // Generate 1,200 nested source files so `audit --json` exceeds the 64KB POSIX pipe buffer
  for (let i = 0; i < 1200; i++) {
    const dir = path.join(repo, 'packages', `service-module-${String(i % 20).padStart(2, '0')}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `handler_component_${String(i).padStart(4, '0')}.ts`), `export const n = ${i};\n`, 'utf8');
  }

  const rawAudit = execFileSync(process.execPath, [BIN_PATH, 'audit', repo, '--json'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.ok(Buffer.byteLength(rawAudit, 'utf8') > 65536, `expected >64KB JSON output, got ${Buffer.byteLength(rawAudit, 'utf8')}B`);
  const parsedAudit = JSON.parse(rawAudit);
  assert.equal(parsedAudit.coverage.total, 1200);
  assert.equal(parsedAudit.coverage.verified, true);
  assert.equal(parsedAudit.shards.partitionVerified, true);

  const tmpHome = makeTempDir('agent-rail-status-json-');
  t.after(() => fs.rmSync(tmpHome, { recursive: true, force: true }));
  const rawStatus = execFileSync(process.execPath, [BIN_PATH, 'status', '--json'], {
    encoding: 'utf8',
    env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome },
  });
  const parsedStatus = JSON.parse(rawStatus);
  assert.equal(Array.isArray(parsedStatus), true);
  assert.equal(parsedStatus.length, 6);
});

test('audit: scans git submodules, Dockerfile.*, infra yaml/conf, shebang scripts, .sol, and supports --include-tests', (t) => {
  const tmp = makeTempDir('agent-rail-audit-gaps-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const sub = path.join(tmp, 'subrepo');
  fs.mkdirSync(sub, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: sub });
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: sub });
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: sub });
  fs.writeFileSync(path.join(sub, 'billing.go'), 'package sub\nfunc Charge() {}\n');
  execFileSync('git', ['add', '.'], { cwd: sub });
  execFileSync('git', ['commit', '-q', '-m', 'sub'], { cwd: sub });

  const main = path.join(tmp, 'mainrepo');
  fs.mkdirSync(path.join(main, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(main, 'contracts'), { recursive: true });
  fs.mkdirSync(path.join(main, 'deploy'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: main });
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: main });
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: main });
  fs.writeFileSync(path.join(main, 'Dockerfile.prod'), 'FROM alpine\nRUN echo prod\n');
  fs.writeFileSync(path.join(main, 'docker-compose.yml'), 'services:\n  app:\n    image: alpine\n');
  fs.writeFileSync(path.join(main, 'deploy', 'nginx.conf'), 'server { listen 80; }\n');
  fs.writeFileSync(path.join(main, 'bin', 'deploy'), '#!/usr/bin/env bash\necho ok\n');
  fs.writeFileSync(path.join(main, 'contracts', 'Vault.sol'), 'pragma solidity ^0.8.0;\ncontract Vault {}\n');
  fs.writeFileSync(path.join(main, 'math_test.go'), 'package main\nfunc TestX() {}\n');
  execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'libs/sub'], { cwd: main });
  execFileSync('git', ['add', '.'], { cwd: main });
  execFileSync('git', ['commit', '-q', '-m', 'main'], { cwd: main });

  const resDefault = runAudit(main);
  assert.equal(resDefault.coverage.verified, true);
  const defaultFiles = new Set(resDefault.shards.items.flatMap((s) => s.files));
  for (const expected of [
    'Dockerfile.prod',
    'docker-compose.yml',
    'deploy/nginx.conf',
    'bin/deploy',
    'contracts/Vault.sol',
    'libs/sub/billing.go',
  ]) {
    assert.ok(defaultFiles.has(expected), `expected ${expected} to be scanned, got: ${[...defaultFiles].join(', ')}`);
  }
  assert.equal(defaultFiles.has('math_test.go'), false, 'tests excluded by default');
  assert.equal(resDefault.excludedByReason['test-file'], 1);

  const rawWithTests = execFileSync(process.execPath, [BIN_PATH, 'audit', main, '--include-tests', '--json'], {
    encoding: 'utf8',
  });
  const parsedWithTests = JSON.parse(rawWithTests);
  assert.equal(parsedWithTests.coverage.verified, true);
  const withTestFiles = new Set(parsedWithTests.shards.items.flatMap((s) => s.files));
  assert.ok(withTestFiles.has('math_test.go'), '--include-tests must include test files in scanned shards');
  assert.equal(parsedWithTests.excludedByReason['test-file'], 0);
});

test('audit: handles UTF-16LE/BE BOM source files, untracked files inside submodules, and nested pkg/build in fs-walk', (t) => {
  const tmp = makeTempDir('agent-rail-audit-edge-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1. Git repo with submodule containing an UNTRACKED .go file + UTF-16LE/BE BOM source files
  const sub = path.join(tmp, 'subrepo');
  fs.mkdirSync(sub, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: sub });
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: sub });
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: sub });
  fs.writeFileSync(path.join(sub, 'tracked.go'), 'package sub\nfunc Tracked() {}\n');
  execFileSync('git', ['add', '.'], { cwd: sub });
  execFileSync('git', ['commit', '-q', '-m', 'sub'], { cwd: sub });

  const main = path.join(tmp, 'mainrepo');
  fs.mkdirSync(main, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: main });
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: main });
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: main });
  execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'libs/sub'], { cwd: main });
  execFileSync('git', ['add', '.'], { cwd: main });
  execFileSync('git', ['commit', '-q', '-m', 'main'], { cwd: main });

  // Add untracked file INSIDE initialized submodule
  fs.writeFileSync(path.join(main, 'libs', 'sub', 'untracked_secret.go'), 'package sub\nfunc Secret() {}\n');

  // Add UTF-16LE BOM .ps1 (2 lines) and UTF-16BE BOM .sql (2 lines)
  const ps1Text = 'Write-Host "line1"\nWrite-Host "line2"\n';
  const utf16leBuf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(ps1Text, 'utf16le')]);
  fs.writeFileSync(path.join(main, 'deploy.ps1'), utf16leBuf);

  const sqlText = 'SELECT 1;\nSELECT 2;\n';
  const sqlLe = Buffer.from(sqlText, 'utf16le');
  sqlLe.swap16();
  const utf16beBuf = Buffer.concat([Buffer.from([0xfe, 0xff]), sqlLe]);
  fs.writeFileSync(path.join(main, 'schema.sql'), utf16beBuf);

  const gitAudit = runAudit(main);
  assert.equal(gitAudit.coverage.verified, true);
  assert.equal(gitAudit.excludedByReason['binary-asset'], 0, 'UTF-16 BOM source files must not be misclassified as binary-asset');
  const gitScanned = new Set(gitAudit.shards.items.flatMap((s) => s.files));
  assert.ok(gitScanned.has('libs/sub/untracked_secret.go'), 'untracked file inside submodule must be scanned');
  assert.ok(gitScanned.has('deploy.ps1'), 'UTF-16LE BOM .ps1 must be scanned');
  assert.ok(gitScanned.has('schema.sql'), 'UTF-16BE BOM .sql must be scanned');

  // 2. Non-git directory (fs-walk): nested pkg/build/compiler.go MUST be scanned, while root dist/ is still skipped
  const nonGit = path.join(tmp, 'nongit');
  fs.mkdirSync(path.join(nonGit, 'pkg', 'build'), { recursive: true });
  fs.mkdirSync(path.join(nonGit, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(nonGit, 'pkg', 'build', 'compiler.go'), 'package build\nfunc Compile() {}\n');
  fs.writeFileSync(path.join(nonGit, 'dist', 'bundle.js'), 'console.log(1);\n');

  const walkAudit = runAudit(nonGit);
  assert.equal(walkAudit.source, 'fs-walk');
  assert.equal(walkAudit.coverage.verified, true);
  const walkScanned = new Set(walkAudit.shards.items.flatMap((s) => s.files));
  assert.ok(walkScanned.has('pkg/build/compiler.go'), 'nested pkg/build/ source dir must not be silently dropped in fs-walk');
  assert.equal(walkScanned.has('dist/bundle.js'), false, 'root dist/ output dir should still be skipped by default');
});

test('scan: orchestrates AST/SAST engines, never hides MISSING_TOOL as 0 findings, and reports coverage ledger', (t) => {
  const repo = makeTempDir('agent-rail-scan-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));

  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, 'src', 'vuln.py'),
    'import subprocess\ndef run(cmd):\n    subprocess.run(cmd, shell=True)\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(repo, 'src', 'app.js'),
    'export function bad(x) { return eval(x); }\n',
    'utf8'
  );

  // 1. Simulated missing-tool environment: MUST surface MISSING_TOOL explicitly, never claim PASS/0 findings
  const emptyPathScan = runScan(repo, {
    env: { ...process.env, PATH: '' },
    engines: ['semgrep', 'gitleaks', 'ruff', 'bandit'],
  });
  assert.equal(emptyPathScan.coverage.verified, true);
  assert.equal(emptyPathScan.coverage.scanned, 2);
  assert.equal(emptyPathScan.summary.missingTools, 4);
  for (const eng of emptyPathScan.engines) {
    assert.equal(eng.status, 'MISSING_TOOL');
    assert.ok(eng.installHint && eng.installHint.length > 0, `engine ${eng.id} must provide installHint`);
  }

  // 2. CLI `scan --json --strict` must exit non-zero when required engines are missing or findings exist
  const cliMissing = spawnSync(
    process.execPath,
    [BIN_PATH, 'scan', repo, '--json', '--strict', '--engines', 'semgrep,gitleaks'],
    { encoding: 'utf8', env: { ...process.env, PATH: '' } }
  );
  assert.notEqual(cliMissing.status, 0, '--strict must fail when engines are MISSING_TOOL');
  const parsedCli = JSON.parse(cliMissing.stdout);
  assert.equal(parsedCli.summary.missingTools, 2);

  // 3. Non-zero exit with empty stdout MUST report ERROR (never fake PASS / 0 findings),
  //    and shellcheck MUST receive only real shell files (not bin/cli.mjs) including extensionless scripts/deploy.
  const fakeBin = makeTempDir('agent-rail-fakebin-');
  t.after(() => fs.rmSync(fakeBin, { recursive: true, force: true }));
  const isWin = process.platform === 'win32';
  const makeFakeTool = (name, jsBody) => {
    const jsFile = path.join(fakeBin, `${name}.mjs`);
    fs.writeFileSync(jsFile, jsBody, 'utf8');
    if (isWin) {
      const cmdFile = path.join(fakeBin, `${name}.cmd`);
      fs.writeFileSync(cmdFile, `@echo off\r\n"${process.execPath}" "${jsFile}" %*\r\n`, 'utf8');
    } else {
      const shFile = path.join(fakeBin, name);
      fs.writeFileSync(shFile, `#!/bin/sh\nexec "${process.execPath}" "${jsFile}" "$@"\n`, { mode: 0o755 });
    }
  };

  // Fake ruff that exits 2 with empty stdout and stderr message (simulates invalid pyproject.toml)
  makeFakeTool('ruff', 'process.stderr.write("ruff failed: invalid config\\n"); process.exit(2);\n');
  // Fake shellcheck that records received args and fails if bin/cli.mjs is passed or scripts/deploy is missing
  makeFakeTool(
    'shellcheck',
    `const args = process.argv.slice(2);
const files = args.slice(args.indexOf('--') + 1);
if (files.includes('bin/cli.mjs') || !files.includes('scripts/deploy')) {
  process.stderr.write('bad shellcheck file list: ' + JSON.stringify(files));
  process.exit(2);
}
process.stdout.write('[]');
`
  );

  fs.mkdirSync(path.join(repo, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'bin', 'cli.mjs'), '#!/usr/bin/env node\nconsole.log(1);\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'scripts', 'deploy'), '#!/usr/bin/env bash\necho ok\n', 'utf8');

  const fakeEnv = { ...process.env, PATH: fakeBin };
  const errAndShellScan = runScan(repo, { env: fakeEnv, engines: ['ruff', 'shellcheck'] });
  const ruffRes = errAndShellScan.engines.find((e) => e.id === 'ruff');
  assert.equal(ruffRes?.status, 'ERROR', 'non-zero exit with empty stdout must report ERROR, never PASS');
  assert.equal(ruffRes?.findingsCount, null);
  assert.match(ruffRes?.error || '', /invalid config/);

  const scRes = errAndShellScan.engines.find((e) => e.id === 'shellcheck');
  assert.equal(scRes?.status, 'PASS', `shellcheck should pass on exact shell files only, got: ${JSON.stringify(scRes)}`);
});
