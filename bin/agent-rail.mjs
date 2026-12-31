#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectAdapters, installAdapters, uninstallAdapters } from '../src/adapters.mjs';
import { runAudit } from '../src/audit.mjs';
import { initProject } from '../src/init.mjs';
import { runVerify } from '../src/verify.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));

function printHelp() {
  console.log(`agent-rail v${pkg.version} — Cross-platform, cross-agent, stack-adaptive AI guardrails

Usage:
  agent-rail install [--all] [--tools=antigravity,claude-code,codex,cursor,windsurf,opencode] [--lang=en|zh] [--dry-run]
  agent-rail status
  agent-rail uninstall [--tools=...]
  agent-rail init [dir] [--force] [--no-ci]
  agent-rail verify [dir] [--quick]
  agent-rail audit [dir] [--json] [--shard-size=30]

Examples:
  npx agent-rail install            # Auto-detect installed AI agents and sync global constitution
  npx agent-rail install --lang=zh  # Install Chinese constitution
  npx agent-rail init               # Auto-detect stacks in cwd -> AGENTS.md + agent-rail.json + CI
  npx agent-rail verify --quick     # Run fast deterministic checks
  npx agent-rail audit              # 100% file coverage manifest & disjoint shards
`);
}

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (const arg of args) {
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        flags[arg.slice(2)] = true;
      }
    } else if (arg === '-h') {
      flags.help = true;
    } else if (arg === '-v') {
      flags.version = true;
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

const [command, ...rest] = process.argv.slice(2);
const { flags, positional } = parseFlags(rest);

if (!command || command === 'help' || flags.help || command === '--help' || command === '-h') {
  printHelp();
  process.exit(0);
}
if (command === '--version' || command === '-v' || flags.version) {
  console.log(pkg.version);
  process.exit(0);
}

switch (command) {
  case 'install': {
    const tools = flags.tools ? String(flags.tools).split(',').map((s) => s.trim()).filter(Boolean) : null;
    const res = installAdapters({
      tools,
      all: Boolean(flags.all),
      lang: flags.lang || 'en',
      dryRun: Boolean(flags['dry-run']),
    });
    console.log(`Source constitution: ${res.sourcePath}`);
    if (res.results.length === 0) {
      console.log('No installed AI agent directories detected. Re-run with --all or --tools=claude-code,codex,cursor');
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
    for (const r of rows) {
      console.log(`${r.id.padEnd(13)} detected=${String(r.detected).padEnd(5)} status=${r.status.padEnd(16)} mode=${r.mode.padEnd(12)} ${r.targetPath}`);
    }
    break;
  }
  case 'uninstall': {
    const tools = flags.tools ? String(flags.tools).split(',').map((s) => s.trim()).filter(Boolean) : null;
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
      force: Boolean(flags.force),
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
    const res = runVerify(dir, { quick: Boolean(flags.quick) });
    console.log(`\n=== agent-rail verify (${res.source}) ===`);
    if (res.total === 0) {
      console.log('No runnable checks found. Run `agent-rail init` or add checks to agent-rail.json.');
      process.exit(0);
    }
    for (const r of res.results) {
      console.log(`  [${r.ok ? 'PASS' : 'FAIL'}] ${r.name} (${r.durationMs}ms)`);
    }
    console.log(`Summary: ${res.passed}/${res.total} passed, ${res.failed} failed`);
    process.exit(res.ok ? 0 : 1);
    break;
  }
  case 'audit': {
    const dir = positional[0] || process.cwd();
    const shardSize = flags['shard-size'] ? Number(flags['shard-size']) : 30;
    const res = runAudit(dir, { maxFilesPerShard: Number.isFinite(shardSize) && shardSize > 0 ? shardSize : 30 });
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
      process.exit(0);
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
        .map(([k, v]) => `${k}:${v}`)
        .join(', ')}`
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
  default:
    console.error(`Unknown command: ${command}`);
    printHelp();
    process.exit(1);
}
