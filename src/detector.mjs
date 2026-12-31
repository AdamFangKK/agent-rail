import fs from 'node:fs';
import path from 'node:path';

const STACK_MARKERS = [
  'go.mod',
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'setup.py',
  'setup.cfg',
  'pytest.ini',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
];

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Walks upward from absDir to rootAbs so workspace packages inherit their parent lockfile
 * (e.g. web/bun.lock + web/default/package.json).
 */
function detectNodePkgManager(absDir, rootAbs) {
  let cursor = absDir;
  while (true) {
    if (fs.existsSync(path.join(cursor, 'bun.lock')) || fs.existsSync(path.join(cursor, 'bun.lockb'))) {
      return { pm: 'bun', lockfileDir: path.relative(rootAbs, cursor).replace(/\\/g, '/') || '.' };
    }
    if (fs.existsSync(path.join(cursor, 'pnpm-lock.yaml'))) {
      return { pm: 'pnpm', lockfileDir: path.relative(rootAbs, cursor).replace(/\\/g, '/') || '.' };
    }
    if (fs.existsSync(path.join(cursor, 'yarn.lock'))) {
      return { pm: 'yarn', lockfileDir: path.relative(rootAbs, cursor).replace(/\\/g, '/') || '.' };
    }
    if (fs.existsSync(path.join(cursor, 'package-lock.json'))) {
      return { pm: 'npm', lockfileDir: path.relative(rootAbs, cursor).replace(/\\/g, '/') || '.' };
    }
    if (cursor === rootAbs) break;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return { pm: 'npm', lockfileDir: path.relative(rootAbs, absDir).replace(/\\/g, '/') || '.' };
}

function buildNodeStack(relDir, absDir, rootAbs) {
  const pkg = readJsonSafe(path.join(absDir, 'package.json'));
  if (!pkg) return null;
  const scripts = pkg.scripts || {};
  const { pm, lockfileDir } = detectNodePkgManager(absDir, rootAbs);
  const runPrefix = pm === 'npm' ? 'npm run' : `${pm} run`;
  const checks = [];

  if (scripts.typecheck) {
    checks.push({ name: `typecheck (${relDir})`, cmd: `${runPrefix} typecheck`, cwd: relDir, quick: true });
  } else if (scripts['type-check']) {
    checks.push({ name: `type-check (${relDir})`, cmd: `${runPrefix} type-check`, cwd: relDir, quick: true });
  } else if (fs.existsSync(path.join(absDir, 'tsconfig.json'))) {
    const tsconfig = readJsonSafe(path.join(absDir, 'tsconfig.json'));
    const isSolutionRefs =
      Array.isArray(tsconfig?.references) &&
      tsconfig.references.length > 0 &&
      Array.isArray(tsconfig?.files) &&
      tsconfig.files.length === 0;
    const tscFlags = isSolutionRefs ? 'tsc -b --noEmit' : 'tsc --noEmit';
    const tscCmd = pm === 'bun' ? `bunx ${tscFlags}` : `npx ${tscFlags}`;
    checks.push({ name: `tsc (${relDir})`, cmd: tscCmd, cwd: relDir, quick: true });
  }

  if (scripts.test) {
    // Note: `bun test` invokes Bun's built-in test runner and ignores package.json scripts.test.
    const testCmd = pm === 'bun' ? 'bun run test' : (pm === 'npm' ? 'npm test' : `${pm} test`);
    checks.push({ name: `test (${relDir})`, cmd: testCmd, cwd: relDir, quick: true });
  }
  if (scripts.build) {
    checks.push({ name: `build (${relDir})`, cmd: `${runPrefix} build`, cwd: relDir, quick: false });
  }

  return {
    id: 'node',
    label: fs.existsSync(path.join(absDir, 'tsconfig.json')) ? 'TypeScript / Node.js' : 'Node.js',
    dir: relDir,
    packageManager: pm,
    lockfileDir,
    invariantTool: 'fast-check',
    deadCodeTool: scripts.knip ? `${runPrefix} knip` : 'npx knip',
    checks,
  };
}

function buildGoStack(relDir, absDir) {
  if (!fs.existsSync(path.join(absDir, 'go.mod'))) return null;
  const testCmd = process.platform === 'win32' ? 'go test -count=1 ./...' : 'go test -race -count=1 ./...';
  return {
    id: 'go',
    label: 'Go',
    dir: relDir,
    invariantTool: 'go test -fuzz / rapid',
    deadCodeTool: 'go vet ./...',
    checks: [
      { name: `go-vet (${relDir})`, cmd: 'go vet ./...', cwd: relDir, quick: true },
      { name: `go-test (${relDir})`, cmd: testCmd, cwd: relDir, quick: true },
    ],
  };
}

function findPythonTestDir(absDir) {
  for (const candidate of ['tests', 'test']) {
    const testAbs = path.join(absDir, candidate);
    try {
      const entries = fs.readdirSync(testAbs, { withFileTypes: true });
      if (entries.some((e) => e.isFile() && (/^test_.*\.py$/.test(e.name) || /_test\.py$/.test(e.name)))) {
        return candidate;
      }
    } catch {
      // ignore missing/unreadable test dir
    }
  }
  return null;
}

function buildPythonStack(relDir, absDir) {
  const hasPyConfig =
    fs.existsSync(path.join(absDir, 'pyproject.toml')) ||
    fs.existsSync(path.join(absDir, 'requirements.txt')) ||
    fs.existsSync(path.join(absDir, 'setup.py')) ||
    fs.existsSync(path.join(absDir, 'setup.cfg')) ||
    fs.existsSync(path.join(absDir, 'pytest.ini'));
  const pyTestDir = findPythonTestDir(absDir);
  if (!hasPyConfig && !pyTestDir) return null;

  const pyBin = process.platform === 'win32' ? 'python' : 'python3';
  const check = hasPyConfig
    ? { name: `pytest (${relDir})`, cmd: 'pytest', cwd: relDir, quick: true }
    : {
        name: `unittest (${relDir})`,
        cmd: `${pyBin} -m unittest discover -s ${pyTestDir} -p "test_*.py"`,
        cwd: relDir,
        quick: true,
      };

  return {
    id: 'python',
    label: 'Python',
    dir: relDir,
    invariantTool: 'hypothesis',
    deadCodeTool: 'ruff / vulture',
    checks: [check],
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
    const hasWinWrapper = fs.existsSync(path.join(absDir, 'gradlew.bat'));
    const hasUnixWrapper = fs.existsSync(path.join(absDir, 'gradlew'));
    const gradleCmd =
      process.platform === 'win32'
        ? (hasWinWrapper ? 'gradlew.bat test' : 'gradle test')
        : (hasUnixWrapper ? './gradlew test' : 'gradle test');
    return {
      id: 'java-gradle',
      label: 'Java/Kotlin (Gradle)',
      dir: relDir,
      invariantTool: 'jqwik',
      deadCodeTool: 'SpotBugs',
      checks: [{ name: `gradle-test (${relDir})`, cmd: gradleCmd, cwd: relDir, quick: true }],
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

function hasAnyStackMarker(dir) {
  return STACK_MARKERS.some((marker) => fs.existsSync(path.join(dir, marker))) || Boolean(findPythonTestDir(dir));
}

/**
 * Automatically detects single-stack and multi-stack monorepos (root + 2 levels of subdirs).
 */
export function detectStacks(projectDir) {
  const rootAbs = path.resolve(projectDir);
  const candidateDirs = ['.'];

  try {
    for (const entry of fs.readdirSync(rootAbs, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_SUBDIRS.has(entry.name)) continue;
      const childAbs = path.join(rootAbs, entry.name);
      if (hasAnyStackMarker(childAbs)) {
        candidateDirs.push(entry.name);
      }
      try {
        for (const sub of fs.readdirSync(childAbs, { withFileTypes: true })) {
          if (!sub.isDirectory() || sub.name.startsWith('.') || SKIP_SUBDIRS.has(sub.name)) continue;
          const subAbs = path.join(childAbs, sub.name);
          if (hasAnyStackMarker(subAbs)) {
            candidateDirs.push(path.posix.join(entry.name, sub.name));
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
      buildNodeStack(relDir, absDir, rootAbs),
      buildPythonStack(relDir, absDir),
      buildRustStack(relDir, absDir),
      buildJavaStack(relDir, absDir),
    ].filter(Boolean);
    stacks.push(...detected);
  }

  return stacks;
}
