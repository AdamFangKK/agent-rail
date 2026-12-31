import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAudit } from './audit.mjs';

/**
 * Cross-platform binary lookup in env.PATH (zero runtime deps, works identically on POSIX & Windows).
 */
export function findExecutable(binName, env = process.env) {
  const pathVal = env.PATH ?? env.Path ?? '';
  if (!pathVal) return null;
  const dirs = pathVal.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, binName + ext);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile()) {
          if (process.platform !== 'win32') {
            fs.accessSync(candidate, fs.constants.X_OK);
          }
          return candidate;
        }
      } catch {
        // continue searching PATH
      }
    }
  }
  return null;
}

function normalizeSeverity(raw) {
  const s = String(raw || '').toUpperCase();
  if (s === 'ERROR' || s === 'CRITICAL' || s === 'HIGH') return 'HIGH';
  if (s === 'WARNING' || s === 'WARN' || s === 'MEDIUM') return 'MEDIUM';
  if (s === 'INFO' || s === 'LOW' || s === 'STYLE') return 'LOW';
  return 'MEDIUM';
}

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

function toRelPath(rootAbs, targetPath) {
  if (!targetPath) return '';
  const realRoot = safeRealpath(rootAbs);
  const abs = path.isAbsolute(targetPath) ? targetPath : path.resolve(realRoot, targetPath);
  const rel = path.relative(realRoot, safeRealpath(abs));
  return rel.replace(/\\/g, '/');
}

function runCommandSync(binPath, args, { cwd, env, timeoutMs }) {
  const needsWinCmdShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath);
  return spawnSync(binPath, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    ...(needsWinCmdShell ? { shell: true } : {}),
  });
}

const ENGINE_REGISTRY = [
  {
    id: 'semgrep',
    label: 'Semgrep (Multi-language AST/SAST)',
    binary: 'semgrep',
    installHint: 'pip install semgrep  # or: brew install semgrep',
    appliesTo: () => true,
    run(binPath, ctx) {
      const args = [
        'scan',
        '--config',
        ctx.semgrepConfig || 'auto',
        '--json',
        '--quiet',
        '--metrics=off',
        '.',
      ];
      const proc = runCommandSync(binPath, args, ctx);
      if (proc.error) {
        return { status: 'ERROR', error: proc.error.message, findings: [] };
      }
      let parsed;
      try {
        parsed = JSON.parse(proc.stdout || '{}');
      } catch {
        const stderr = (proc.stderr || '').trim().slice(0, 400);
        return {
          status: 'ERROR',
          error: stderr || `semgrep exited with status ${proc.status} and non-JSON output`,
          findings: [],
        };
      }
      const findings = (parsed.results || []).map((r) => ({
        engine: 'semgrep',
        ruleId: r.check_id || 'semgrep',
        severity: normalizeSeverity(r.extra?.severity),
        file: toRelPath(ctx.cwd, r.path),
        line: r.start?.line || 0,
        message: (r.extra?.message || '').trim(),
      }));
      const fatalErrors = (parsed.errors || []).filter((e) => e.level === 'error');
      if (findings.length === 0 && proc.status !== 0) {
        const msg =
          fatalErrors[0]?.message ||
          (proc.stderr || proc.stdout || `semgrep exited with status ${proc.status}`).trim().slice(0, 400);
        return { status: 'ERROR', error: msg, findings: [] };
      }
      return { status: findings.length > 0 ? 'FINDINGS' : 'PASS', findings };
    },
  },
  {
    id: 'gitleaks',
    label: 'Gitleaks (Secrets & Credential Scanner)',
    binary: 'gitleaks',
    installHint: 'brew install gitleaks  # or: go install github.com/gitleaks/gitleaks/v8@latest',
    appliesTo: () => true,
    run(binPath, ctx) {
      const reportFile = path.join(
        os.tmpdir(),
        `agent-rail-gitleaks-${process.pid}-${Date.now()}.json`
      );
      try {
        const args = [
          'detect',
          '--source',
          '.',
          '--no-git',
          '--no-banner',
          '--report-format',
          'json',
          '--report-path',
          reportFile,
        ];
        const proc = runCommandSync(binPath, args, ctx);
        if (proc.error) {
          return { status: 'ERROR', error: proc.error.message, findings: [] };
        }
        // gitleaks exits 0 (no leaks) or 1 (leaks found); other codes are runtime errors.
        if (proc.status !== 0 && proc.status !== 1) {
          return {
            status: 'ERROR',
            error: (proc.stderr || proc.stdout || `gitleaks exit ${proc.status}`).trim().slice(0, 400),
            findings: [],
          };
        }
        let items = [];
        if (fs.existsSync(reportFile)) {
          const raw = fs.readFileSync(reportFile, 'utf8').trim();
          if (raw) items = JSON.parse(raw);
        }
        const findings = (Array.isArray(items) ? items : []).map((r) => ({
          engine: 'gitleaks',
          ruleId: r.RuleID || 'secret',
          severity: 'HIGH',
          file: toRelPath(ctx.cwd, r.File),
          line: r.StartLine || 0,
          message: r.Description || `Potential secret detected (${r.RuleID || 'secret'})`,
        }));
        return { status: findings.length > 0 ? 'FINDINGS' : 'PASS', findings };
      } finally {
        try {
          fs.rmSync(reportFile, { force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    },
  },
  {
    id: 'go-vet',
    label: 'go vet (Go Official AST Analyzer)',
    binary: 'go',
    installHint: 'https://go.dev/dl/',
    appliesTo: (audit, cwd) => Boolean(audit.languages.go) && fs.existsSync(path.join(cwd, 'go.mod')),
    run(binPath, ctx) {
      const proc = runCommandSync(binPath, ['vet', './...'], ctx);
      if (proc.error) {
        return { status: 'ERROR', error: proc.error.message, findings: [] };
      }
      if (proc.status === 0) {
        return { status: 'PASS', findings: [] };
      }
      const lines = `${proc.stdout || ''}\n${proc.stderr || ''}`.split(/\r?\n/);
      const findings = [];
      for (const line of lines) {
        const m = line.match(/^([^:\s][^:]*\.go):(\d+)(?::\d+)?:\s+(.+)$/);
        if (m) {
          findings.push({
            engine: 'go-vet',
            ruleId: 'go-vet',
            severity: 'MEDIUM',
            file: toRelPath(ctx.cwd, m[1]),
            line: Number(m[2]),
            message: m[3].trim(),
          });
        }
      }
      if (findings.length === 0) {
        return {
          status: 'ERROR',
          error: (proc.stderr || proc.stdout || `go vet exit ${proc.status}`).trim().slice(0, 400),
          findings: [],
        };
      }
      return { status: 'FINDINGS', findings };
    },
  },
  {
    id: 'govulncheck',
    label: 'govulncheck (Go Call-Graph Vulnerability Scanner)',
    binary: 'govulncheck',
    installHint: 'go install golang.org/x/vuln/cmd/govulncheck@latest',
    appliesTo: (audit, cwd) => Boolean(audit.languages.go) && fs.existsSync(path.join(cwd, 'go.mod')),
    run(binPath, ctx) {
      const proc = runCommandSync(binPath, ['-format', 'text', './...'], ctx);
      if (proc.error) {
        return { status: 'ERROR', error: proc.error.message, findings: [] };
      }
      if (proc.status === 0) {
        return { status: 'PASS', findings: [] };
      }
      const output = `${proc.stdout || ''}\n${proc.stderr || ''}`;
      const findings = [];
      const vulnMatches = output.matchAll(/Vulnerability #\d+:\s+(GO-\d+-\d+)\s*\n([^\n]*)/g);
      for (const m of vulnMatches) {
        findings.push({
          engine: 'govulncheck',
          ruleId: m[1],
          severity: 'HIGH',
          file: 'go.mod',
          line: 0,
          message: (m[2] || m[1]).trim(),
        });
      }
      if (findings.length === 0) {
        return {
          status: 'ERROR',
          error: output.trim().slice(0, 400) || `govulncheck exit ${proc.status}`,
          findings: [],
        };
      }
      return { status: 'FINDINGS', findings };
    },
  },
  {
    id: 'ruff',
    label: 'Ruff (Python AST Security & Bug Rules)',
    binary: 'ruff',
    installHint: 'pip install ruff  # or: brew install ruff',
    appliesTo: (audit) => Boolean(audit.languages.python),
    run(binPath, ctx) {
      const proc = runCommandSync(
        binPath,
        ['check', '--select', 'S,F,B', '--output-format', 'json', '.'],
        ctx
      );
      if (proc.error) {
        return { status: 'ERROR', error: proc.error.message, findings: [] };
      }
      let items;
      try {
        items = JSON.parse(proc.stdout || '[]');
      } catch {
        return {
          status: 'ERROR',
          error: (proc.stderr || `ruff exit ${proc.status}`).trim().slice(0, 400),
          findings: [],
        };
      }
      const findings = (Array.isArray(items) ? items : []).map((r) => ({
        engine: 'ruff',
        ruleId: r.code || 'ruff',
        severity: String(r.code || '').startsWith('S') ? 'HIGH' : 'MEDIUM',
        file: toRelPath(ctx.cwd, r.filename),
        line: r.location?.row || 0,
        message: (r.message || '').trim(),
      }));
      if (findings.length === 0 && proc.status !== 0) {
        return {
          status: 'ERROR',
          error: (proc.stderr || proc.stdout || `ruff exited with status ${proc.status}`).trim().slice(0, 400),
          findings: [],
        };
      }
      return { status: findings.length > 0 ? 'FINDINGS' : 'PASS', findings };
    },
  },
  {
    id: 'bandit',
    label: 'Bandit (Python AST Security Scanner)',
    binary: 'bandit',
    installHint: 'pip install bandit',
    appliesTo: (audit) => Boolean(audit.languages.python),
    run(binPath, ctx) {
      const proc = runCommandSync(binPath, ['-r', '.', '-f', 'json', '-q'], ctx);
      if (proc.error) {
        return { status: 'ERROR', error: proc.error.message, findings: [] };
      }
      let parsed;
      try {
        parsed = JSON.parse(proc.stdout || '{}');
      } catch {
        return {
          status: 'ERROR',
          error: (proc.stderr || `bandit exit ${proc.status}`).trim().slice(0, 400),
          findings: [],
        };
      }
      const findings = (parsed.results || []).map((r) => ({
        engine: 'bandit',
        ruleId: r.test_id || 'bandit',
        severity: normalizeSeverity(r.issue_severity),
        file: toRelPath(ctx.cwd, r.filename),
        line: r.line_number || 0,
        message: (r.issue_text || '').trim(),
      }));
      if (findings.length === 0 && proc.status !== 0) {
        return {
          status: 'ERROR',
          error: (proc.stderr || proc.stdout || `bandit exited with status ${proc.status}`).trim().slice(0, 400),
          findings: [],
        };
      }
      return { status: findings.length > 0 ? 'FINDINGS' : 'PASS', findings };
    },
  },
  {
    id: 'shellcheck',
    label: 'ShellCheck (Shell Script AST Analyzer)',
    binary: 'shellcheck',
    installHint: 'brew install shellcheck  # or: apt install shellcheck',
    appliesTo: (audit) => Boolean(audit.languages.shell),
    run(binPath, ctx) {
      const shellFiles = (ctx.audit.scannedFiles || [])
        .filter((f) => f.lang === 'shell')
        .map((f) => f.path);
      if (shellFiles.length === 0) {
        return { status: 'PASS', findings: [] };
      }
      const proc = runCommandSync(binPath, ['-f', 'json', '--', ...shellFiles], ctx);
      if (proc.error) {
        return { status: 'ERROR', error: proc.error.message, findings: [] };
      }
      let items;
      try {
        items = JSON.parse(proc.stdout || '[]');
      } catch {
        return {
          status: 'ERROR',
          error: (proc.stderr || `shellcheck exit ${proc.status}`).trim().slice(0, 400),
          findings: [],
        };
      }
      const findings = (Array.isArray(items) ? items : []).map((r) => ({
        engine: 'shellcheck',
        ruleId: `SC${r.code}`,
        severity: normalizeSeverity(r.level),
        file: toRelPath(ctx.cwd, r.file),
        line: r.line || 0,
        message: (r.message || '').trim(),
      }));
      if (findings.length === 0 && proc.status !== 0) {
        return {
          status: 'ERROR',
          error: (proc.stderr || proc.stdout || `shellcheck exited with status ${proc.status}`).trim().slice(0, 400),
          findings: [],
        };
      }
      return { status: findings.length > 0 ? 'FINDINGS' : 'PASS', findings };
    },
  },
];

export const AVAILABLE_ENGINES = ENGINE_REGISTRY.map((e) => e.id);

/**
 * Orchestrates 100% file coverage audit + industry-standard AST/SAST engines.
 * Never fakes 0 findings when a scanner binary is missing: reports MISSING_TOOL explicitly.
 */
export function runScan(
  projectDir,
  {
    engines = null,
    includeTests = false,
    timeoutMs = 120_000,
    semgrepConfig = 'auto',
    env = process.env,
  } = {}
) {
  const audit = runAudit(projectDir, { includeTests, includeScannedFiles: true });
  const rootAbs = audit.cwd;

  let selected;
  if (engines && engines.length > 0) {
    const unknown = engines.filter((id) => !AVAILABLE_ENGINES.includes(id));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown scan engine(s): ${unknown.join(', ')}. Supported: ${AVAILABLE_ENGINES.join(', ')}`
      );
    }
    const want = new Set(engines);
    selected = ENGINE_REGISTRY.filter((e) => want.has(e.id));
  } else {
    selected = ENGINE_REGISTRY.filter((e) => e.appliesTo(audit, rootAbs));
  }

  const engineResults = [];
  const allFindings = [];

  for (const engine of selected) {
    const started = Date.now();
    const binPath = findExecutable(engine.binary, env);
    if (!binPath) {
      engineResults.push({
        id: engine.id,
        label: engine.label,
        status: 'MISSING_TOOL',
        findingsCount: null,
        durationMs: Date.now() - started,
        installHint: engine.installHint,
      });
      continue;
    }

    const res = engine.run(binPath, {
      cwd: rootAbs,
      env,
      timeoutMs,
      semgrepConfig,
      audit,
    });
    const findings = res.findings || [];
    allFindings.push(...findings);
    engineResults.push({
      id: engine.id,
      label: engine.label,
      status: res.status,
      findingsCount: res.status === 'ERROR' ? null : findings.length,
      durationMs: Date.now() - started,
      ...(res.error ? { error: res.error } : {}),
    });
  }

  const summary = {
    totalEngines: engineResults.length,
    passed: engineResults.filter((e) => e.status === 'PASS').length,
    withFindings: engineResults.filter((e) => e.status === 'FINDINGS').length,
    missingTools: engineResults.filter((e) => e.status === 'MISSING_TOOL').length,
    errors: engineResults.filter((e) => e.status === 'ERROR').length,
    totalFindings: allFindings.length,
    bySeverity: {
      HIGH: allFindings.filter((f) => f.severity === 'HIGH').length,
      MEDIUM: allFindings.filter((f) => f.severity === 'MEDIUM').length,
      LOW: allFindings.filter((f) => f.severity === 'LOW').length,
    },
  };

  return {
    cwd: rootAbs,
    source: audit.source,
    coverage: audit.coverage,
    languages: audit.languages,
    excludedByReason: audit.excludedByReason,
    engines: engineResults,
    summary,
    findings: allFindings,
  };
}
