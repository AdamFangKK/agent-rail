#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inspectAdapters, installAdapters, uninstallAdapters } from '../src/adapters.mjs';
import { runAudit } from '../src/audit.mjs';
import { initProject } from '../src/init.mjs';
import { runScan } from '../src/scan.mjs';
import { runVerify } from '../src/verify.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));

function printHelp() {
  console.log(`agent-rail v${pkg.version} — Cross-platform, cross-agent, stack-adaptive AI guardrails

Usage:
  agent-rail install [--all] [--tools antigravity,claude-code,codex,cursor,windsurf,opencode] [--lang en|zh] [--dry-run]
  agent-rail status
  agent-rail uninstall [--tools ...]
  agent-rail init [dir] [--force] [--no-ci]
  agent-rail verify [dir] [--quick] [--verbose]
  agent-rail audit [dir] [--json] [--include-tests] [--shard-size 30]
  agent-rail scan [dir] [--json] [--strict] [--engines semgrep,gitleaks,...] [--semgrep-config auto] [--include-tests]

Examples:
  npx agent-rail install            # Auto-detect installed AI agents and sync global constitution
  npx agent-rail install --lang zh  # Install Chinese constitution
  npx agent-rail init               # Auto-detect stacks in cwd -> AGENTS.md + agent-rail.json + CI
  npx agent-rail verify --quick     # Run fast deterministic checks
  npx agent-rail audit              # 100% file coverage manifest & disjoint shards
  npx agent-rail scan               # 100% coverage ledger + AST/SAST engines (Semgrep/Gitleaks/Ruff/go vet...)
`);
}

let parsed;
try {
  parsed = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: true,
    options: {
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
      all: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      'no-ci': { type: 'boolean', default: false },
      quick: { type: 'boolean', default: false },
      verbose: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      strict: { type: 'boolean', default: false },
      'include-tests': { type: 'boolean', default: false },
      tools: { type: 'string' },
      engines: { type: 'string' },
      'semgrep-config': { type: 'string' },
      lang: { type: 'string', default: 'en' },
      'shard-size': { type: 'string' },
    },
  });
} catch (err) {
  console.error(`Argument error: ${err.message}`);
  printHelp();
  process.exit(1);
}

const { values: flags, positionals } = parsed;
const [command, ...positional] = positionals;

if (flags.version) {
  console.log(pkg.version);
  process.exit(0);
}
if (!command || command === 'help' || flags.help) {
  printHelp();
  process.exit(0);
}

function parseToolsFlag(raw) {
  if (raw === undefined) return null;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) {
    throw new Error('--tools requires at least one tool id (e.g. --tools claude-code,codex)');
  }
  return list;
}

try {
  switch (command) {
    case 'install': {
      const tools = parseToolsFlag(flags.tools);
      const res = installAdapters({
        tools,
        all: flags.all,
        lang: flags.lang,
        dryRun: flags['dry-run'],
      });
      console.log(`Source constitution: ${res.sourcePath}`);
      if (res.results.length === 0) {
        console.log('No installed AI agent directories detected. Re-run with --all or --tools claude-code,codex,cursor');
        process.exit(0);
      }
      for (const r of res.results) {
        const bak = r.backupPath ? ` (backed up previous file -> ${r.backupPath})` : '';
        console.log(`  [${r.action}] ${r.name} (${r.mode}) -> ${r.targetPath}${bak}`);
      }
      break;
    }
    case 'status': {
      const rows = inspectAdapters();
      if (flags.json) {
        console.log(JSON.stringify(rows, null, 2));
        break;
      }
      for (const r of rows) {
        console.log(
          `${r.id.padEnd(13)} detected=${String(r.detected).padEnd(5)} status=${r.status.padEnd(16)} mode=${r.mode.padEnd(14)} ${r.targetPath}`
        );
      }
      break;
    }
    case 'uninstall': {
      const tools = parseToolsFlag(flags.tools);
      const rows = uninstallAdapters({ tools });
      if (rows.length === 0) {
        console.log('No managed agent-rail files found.');
      } else {
        for (const r of rows) {
          console.log(`  [${r.action}] ${r.id} -> ${r.targetPath}`);
        }
      }
      break;
    }
    case 'init': {
      const dir = positional[0] || process.cwd();
      const res = initProject(dir, {
        force: flags.force,
        withCi: !flags['no-ci'],
      });
      console.log(`Initialized agent-rail in ${res.rootAbs}`);
      console.log(`Detected stacks (${res.stacks.length}): ${res.stacks.map((s) => `${s.label}@${s.dir}`).join(', ') || 'none (generic)'}`);
      if (res.written.length) console.log(`  Written: ${res.written.join(', ')}`);
      if (res.skipped.length) console.log(`  Skipped (exists, use --force to overwrite): ${res.skipped.join(', ')}`);
      break;
    }
    case 'verify': {
      const dir = positional[0] || process.cwd();
      const res = runVerify(dir, { quick: flags.quick, verbose: flags.verbose });
      console.log(`=== agent-rail verify (${res.source}) ===`);
      if (res.total === 0) {
        console.log('No runnable checks found. Run `agent-rail init` or add checks to agent-rail.json.');
        process.exit(0);
      }
      for (const r of res.results) {
        const detail = r.error ? ` — ${r.error}` : '';
        console.log(`  [${r.ok ? 'PASS' : 'FAIL'}] ${r.name} (${r.durationMs}ms)${detail}`);
      }
      console.log(`Summary: ${res.passed}/${res.total} passed, ${res.failed} failed`);
      process.exitCode = res.ok ? 0 : 1;
      break;
    }
    case 'audit': {
      const dir = positional[0] || process.cwd();
      let shardSize = 30;
      if (flags['shard-size'] !== undefined) {
        shardSize = Number(flags['shard-size']);
        if (!Number.isInteger(shardSize) || shardSize <= 0) {
          throw new Error(`Invalid --shard-size: "${flags['shard-size']}". Expected a positive integer.`);
        }
      }
      const res = runAudit(dir, {
        maxFilesPerShard: shardSize,
        includeTests: flags['include-tests'],
      });
      if (flags.json) {
        // Do not call process.exit(0) here — let Node drain >64KB stdout pipes cleanly.
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      console.log(`agent-rail audit | cwd=${res.cwd}`);
      console.log(
        `Coverage [${res.source}]: Scanned=${res.coverage.scanned} + Excluded=${res.coverage.excluded} === Total=${res.coverage.total} (verified=${res.coverage.verified})`
      );
      const langs = Object.entries(res.languages)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k}:${v}`)
        .join(', ');
      console.log(`Languages: ${langs || 'none'}`);
      console.log(
        `Excluded: ${Object.entries(res.excludedByReason)
          .filter(([, v]) => v > 0)
          .map(([k, v]) => `${k}:${v}`)
          .join(', ') || 'none'}`
      );
      console.log(`Shards: ${res.shards.count} disjoint shards (partitionVerified=${res.shards.partitionVerified}, totalLOC=${res.totalLOC})`);
      if (res.topLargest.length > 0) {
        console.log('Top largest source files:');
        for (const f of res.topLargest) {
          console.log(`  - ${String(f.loc).padStart(5)}L [${f.lang}] ${f.path}`);
        }
      }
      break;
    }
    case 'scan': {
      const dir = positional[0] || process.cwd();
      let engines = null;
      if (flags.engines !== undefined) {
        engines = flags.engines.split(',').map((s) => s.trim()).filter(Boolean);
        if (engines.length === 0) {
          throw new Error('--engines requires at least one engine id (e.g. --engines semgrep,gitleaks,ruff)');
        }
      }
      const res = runScan(dir, {
        engines,
        includeTests: flags['include-tests'],
        semgrepConfig: flags['semgrep-config'] || 'auto',
      });
      const failed =
        res.summary.withFindings > 0 ||
        res.summary.errors > 0 ||
        (flags.strict && res.summary.missingTools > 0);
      if (flags.json) {
        console.log(JSON.stringify(res, null, 2));
        process.exitCode = failed ? 1 : 0;
        break;
      }
      console.log(`agent-rail scan | cwd=${res.cwd}`);
      console.log(
        `Coverage [${res.source}]: Scanned=${res.coverage.scanned} + Excluded=${res.coverage.excluded} === Total=${res.coverage.total} (verified=${res.coverage.verified})`
      );
      console.log('AST/SAST Engines:');
      for (const e of res.engines) {
        if (e.status === 'MISSING_TOOL') {
          console.log(`  [MISSING_TOOL] ${e.id.padEnd(12)} ${e.label} -> install: ${e.installHint}`);
        } else if (e.status === 'ERROR') {
          console.log(`  [ERROR]        ${e.id.padEnd(12)} (${e.durationMs}ms) ${e.error}`);
        } else {
          console.log(`  [${e.status.padEnd(8)}]     ${e.id.padEnd(12)} findings=${e.findingsCount} (${e.durationMs}ms)`);
        }
      }
      if (res.findings.length > 0) {
        console.log(`Findings (${res.findings.length}, HIGH=${res.summary.bySeverity.HIGH}, MEDIUM=${res.summary.bySeverity.MEDIUM}, LOW=${res.summary.bySeverity.LOW}):`);
        for (const f of res.findings.slice(0, 50)) {
          console.log(`  - [${f.severity}] (${f.engine}:${f.ruleId}) ${f.file}:${f.line} — ${f.message}`);
        }
        if (res.findings.length > 50) {
          console.log(`  ... and ${res.findings.length - 50} more (use --json for full list)`);
        }
      }
      console.log(
        `Summary: engines=${res.summary.totalEngines} (pass=${res.summary.passed}, findings=${res.summary.withFindings}, missing=${res.summary.missingTools}, errors=${res.summary.errors}), totalFindings=${res.summary.totalFindings}`
      );
      process.exitCode = failed ? 1 : 0;
      break;
    }
    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exit(1);
  }
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
