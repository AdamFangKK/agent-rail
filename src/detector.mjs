import fs from 'node:fs';
import path from 'node:path';

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function detectNodePkgManager(dir) {
  if (fs.existsSync(path.join(dir, 'bun.lock')) || fs.existsSync(path.join(dir, 'bun.lockb'))) return 'bun';
  if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(dir, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

function buildNodeStack(relDir, absDir) {
  const pkg = readJsonSafe(path.join(absDir, 'package.json'));
  if (!pkg) return null;
  const scripts = pkg.scripts || {};
  const pm = detectNodePkgManager(absDir);
  const runPrefix = pm === 'npm' ? 'npm run' : `${pm} run`;
  const checks = [];

  if (scripts.typecheck) {
    checks.push({ name: `typecheck (${relDir})`, cmd: `${runPrefix} typecheck`, cwd: relDir, quick: true });
  } else if (fs.existsSync(path.join(absDir, 'tsconfig.json'))) {
    checks.push({ name: `tsc (${relDir})`, cmd: 'npx tsc --noEmit', cwd: relDir, quick: true });
  }

  if (scripts.test) {
    checks.push({ name: `test (${relDir})`, cmd: pm === 'npm' ? 'npm test' : `${pm} test`, cwd: relDir, quick: true });
  }
  if (scripts.build) {
    checks.push({ name: `build (${relDir})`, cmd: `${runPrefix} build`, cwd: relDir, quick: false });
  }

  return {
    id: 'node',
    label: fs.existsSync(path.join(absDir, 'tsconfig.json')) ? 'TypeScript / Node.js' : 'Node.js',
    dir: relDir,
    packageManager: pm,
    invariantTool: 'fast-check',
    deadCodeTool: scripts.knip ? `${runPrefix} knip` : 'npx knip',
    checks,
  };
}

function buildGoStack(relDir, absDir) {
  if (!fs.existsSync(path.join(absDir, 'go.mod'))) return null;
  return {
    id: 'go',
    label: 'Go',
    dir: relDir,
    invariantTool: 'go test -fuzz / rapid',
    deadCodeTool: 'go vet ./...',
    checks: [
      { name: `go-vet (${relDir})`, cmd: 'go vet ./...', cwd: relDir, quick: true },
      { name: `go-race-test (${relDir})`, cmd: 'go test -race -count=1 ./...', cwd: relDir, quick: true },
    ],
  };
}

function buildPythonStack(relDir, absDir) {
  const hasPy =
    fs.existsSync(path.join(absDir, 'pyproject.toml')) ||
    fs.existsSync(path.join(absDir, 'requirements.txt')) ||
    fs.existsSync(path.join(absDir, 'setup.py'));
  if (!hasPy) return null;
  return {
    id: 'python',
    label: 'Python',
    dir: relDir,
    invariantTool: 'hypothesis',
    deadCodeTool: 'ruff / vulture',
    checks: [
      { name: `pytest (${relDir})`, cmd: 'pytest', cwd: relDir, quick: true },
    ],
  };
}

function buildRustStack(relDir, absDir) {
  if (!fs.existsSync(path.join(absDir, 'Cargo.toml'))) return null;
  return {
    id: 'rust',
    label: 'Rust',
    dir: relDir,
    invariantTool: 'proptest / kani',
    deadCodeTool: 'cargo clippy',
    checks: [
      { name: `cargo-check (${relDir})`, cmd: 'cargo check', cwd: relDir, quick: true },
      { name: `cargo-test (${relDir})`, cmd: 'cargo test', cwd: relDir, quick: true },
    ],
  };
}

function buildJavaStack(relDir, absDir) {
  if (fs.existsSync(path.join(absDir, 'pom.xml'))) {
    return {
      id: 'java-maven',
      label: 'Java (Maven)',
      dir: relDir,
      invariantTool: 'jqwik',
      deadCodeTool: 'SpotBugs',
      checks: [{ name: `mvn-test (${relDir})`, cmd: 'mvn -q test', cwd: relDir, quick: true }],
    };
  }
  if (fs.existsSync(path.join(absDir, 'build.gradle')) || fs.existsSync(path.join(absDir, 'build.gradle.kts'))) {
    return {
      id: 'java-gradle',
      label: 'Java/Kotlin (Gradle)',
      dir: relDir,
      invariantTool: 'jqwik',
      deadCodeTool: 'SpotBugs',
      checks: [{ name: `gradle-test (${relDir})`, cmd: './gradlew test', cwd: relDir, quick: true }],
    };
  }
  return null;
}

const SKIP_SUBDIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  'out',
]);

/**
 * Automatically detects single-stack and multi-stack monorepos (root + 1-2 levels of common subdirs).
 */
export function detectStacks(projectDir) {
  const rootAbs = path.resolve(projectDir);
  const candidateDirs = ['.'];

  // Inspect immediate child directories (e.g. web/, web/default/, backend/, services/)
  try {
    for (const entry of fs.readdirSync(rootAbs, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_SUBDIRS.has(entry.name)) continue;
      candidateDirs.push(entry.name);
      // Check one extra nesting level for workspace layouts like web/default
      const childAbs = path.join(rootAbs, entry.name);
      try {
        for (const sub of fs.readdirSync(childAbs, { withFileTypes: true })) {
          if (!sub.isDirectory() || sub.name.startsWith('.') || SKIP_SUBDIRS.has(sub.name)) continue;
          const relSub = path.posix.join(entry.name, sub.name);
          if (
            fs.existsSync(path.join(childAbs, sub.name, 'package.json')) ||
            fs.existsSync(path.join(childAbs, sub.name, 'go.mod')) ||
            fs.existsSync(path.join(childAbs, sub.name, 'pyproject.toml')) ||
            fs.existsSync(path.join(childAbs, sub.name, 'Cargo.toml'))
          ) {
            candidateDirs.push(relSub);
          }
        }
      } catch {
        // ignore unreadable nested dir
      }
    }
  } catch {
    // ignore unreadable root
  }

  const stacks = [];
  for (const relDir of candidateDirs) {
    const absDir = path.join(rootAbs, relDir);
    const detected = [
      buildGoStack(relDir, absDir),
      buildNodeStack(relDir, absDir),
      buildPythonStack(relDir, absDir),
      buildRustStack(relDir, absDir),
      buildJavaStack(relDir, absDir),
    ].filter(Boolean);
    stacks.push(...detected);
  }

  return stacks;
}
