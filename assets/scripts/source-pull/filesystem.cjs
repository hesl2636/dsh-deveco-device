'use strict';

// Windows PowerShell 5.1 uses .NET Framework file APIs without long-path
// support. Keep the CLI/BAT contract, but perform staging moves and cleanup
// with the Node.js runtime already required by DevEco Device CLI.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const TRANSIENT_MOVE_ERRORS = new Set(['EACCES', 'EBUSY', 'EPERM']);
// Never graft repository metadata through a copied directory link.
const VCS_METADATA = new Set(['.git', '.deveco-git']);

function absolute(value, name) {
  if (!value || !path.isAbsolute(value)) throw new Error(`${name} must be an absolute local path.`);
  return path.resolve(value);
}

function pause(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function pathKey(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function assertContained(root, candidate, description, scope) {
  if (!isInside(root, candidate)) {
    throw new Error(`${description} must stay inside ${scope || 'the checkout'}: ${candidate}`);
  }
}

function readGitBlob(gitExecutable, gitDirectory, oid) {
  const result = spawnSync(gitExecutable, [`--git-dir=${gitDirectory}`, 'cat-file', 'blob', oid], {
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Git cat-file failed: ${result.stderr.toString('utf8').trim()}`);
  return result.stdout;
}

// A manifest workspace composes independent Git projects, so repository-relative
// links may point outside their own checkout (third_party/musl links into
// base/startup/init). Such a target only resolves at the final workspace layout:
// the staging checkout keeps the core.symlinks=false placeholder and the
// workspace-wide pass materializes it later. Workspace-root containment applies.
function readSymlinkEntries(gitExecutable, gitDirectory, workTree, commit, workspaceRoot) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('Invalid checkout commit.');
  const result = spawnSync(gitExecutable, [
    `--git-dir=${gitDirectory}`, 'ls-tree', '-r', '-z', commit, '--',
  ], { maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Git ls-tree failed: ${result.stderr.toString('utf8').trim()}`);
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries = [];
  for (const record of result.stdout.toString('utf8').split('\0')) {
    if (!record) continue;
    const match = record.match(/^120000 blob ([a-f0-9]{40,64})\t([\s\S]+)$/);
    if (!match) continue;
    const name = decoder.decode(Buffer.from(match[2], 'utf8'));
    if (name.startsWith('/') || name.includes('\\') || name.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new Error(`Unsafe symbolic-link path in Git tree: ${name}`);
    }
    const linkPath = path.resolve(workTree, ...name.split('/'));
    assertContained(workTree, linkPath, 'Symbolic-link path');
    const target = decoder.decode(readGitBlob(gitExecutable, gitDirectory, match[1]));
    if (!target || target.includes('\0') || path.isAbsolute(target) || /^[A-Za-z]:/.test(target)) {
      throw new Error(`Unsupported symbolic-link target at ${name}: ${target}`);
    }
    const targetPath = path.resolve(path.dirname(linkPath), ...target.split('/'));
    if (!isInside(workTree, targetPath)) {
      // Inside the staging checkout this relative target is meaningless; only the
      // final workspace layout gives it its place. Keep the placeholder for the
      // workspace-wide pass instead of failing the checkout.
      if (!workspaceRoot) continue;
      assertContained(workspaceRoot, targetPath, `Symbolic-link target at ${name}`, 'the workspace');
    }
    entries.push({ name, linkPath, target, targetPath });
  }
  return entries;
}

// core.symlinks=false avoids Windows privilege requirements but checks out link
// blobs as path text. Replace only untouched placeholders, preserving local edits
// when an existing managed checkout is repaired by a later source sync.
function materializeSymlinks(gitExecutable, gitDirectory, workTree, commit, workspaceRoot) {
  const root = absolute(workTree, 'Work tree');
  const entries = readSymlinkEntries(gitExecutable, gitDirectory, root, commit, workspaceRoot);
  const byPath = new Map();
  for (const entry of entries) {
    const key = pathKey(entry.linkPath);
    if (byPath.has(key)) throw new Error(`Conflicting symbolic-link paths: ${entry.name}`);
    byPath.set(key, entry);
  }
  const state = new Map();
  const materialize = (entry) => {
    const key = pathKey(entry.linkPath);
    if (state.get(key) === 'done') return;
    if (state.get(key) === 'visiting') throw new Error(`Symbolic-link cycle at ${entry.name}`);
    state.set(key, 'visiting');
    let placeholder;
    try {
      placeholder = fs.lstatSync(entry.linkPath);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
      state.set(key, 'done');
      return;
    }
    if (!placeholder.isFile() || !fs.readFileSync(entry.linkPath).equals(Buffer.from(entry.target, 'utf8'))) {
      state.set(key, 'done');
      return;
    }
    const targetEntry = byPath.get(pathKey(entry.targetPath));
    if (targetEntry) materialize(targetEntry);
    for (const nested of entries) {
      if (nested !== entry && isInside(entry.targetPath, nested.linkPath)) materialize(nested);
    }
    let stat;
    try {
      stat = fs.statSync(entry.targetPath);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
      state.set(key, 'done');
      return;
    }
    if (stat.isFile()) {
      fs.copyFileSync(entry.targetPath, entry.linkPath);
      fs.chmodSync(entry.linkPath, stat.mode);
    } else if (stat.isDirectory()) {
      if (isInside(entry.targetPath, entry.linkPath)) throw new Error(`Symbolic-link directory cycle at ${entry.name}`);
      fs.unlinkSync(entry.linkPath);
      fs.cpSync(entry.targetPath, entry.linkPath, {
        recursive: true, force: false, errorOnExist: true,
        // A cross-project directory link must not copy the target's .git either.
        filter: (source) => !VCS_METADATA.has(pathKey(path.basename(source))),
      });
    } else {
      throw new Error(`Unsupported symbolic-link target type at ${entry.name}`);
    }
    state.set(key, 'done');
  };
  for (const entry of entries) materialize(entry);
}

// Cross-project links are only meaningful in the final workspace layout, after
// every project checkout has been published. Materialize the placeholders that
// the per-checkout pass intentionally left behind, still confined to the
// workspace root, and tolerate targets whose project or file is absent (the
// placeholder then stays, exactly like a link to a missing path).
function materializeWorkspaceSymlinks(gitExecutable, workspaceRoot, stateDirectory) {
  const root = absolute(workspaceRoot, 'Workspace root');
  const planPath = path.join(absolute(stateDirectory, 'Source state directory'), 'plan.json');
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read the saved source plan '${planPath}': ${error && error.message ? error.message : String(error)}`);
  }
  if (!plan || plan.schema !== 1 || !Array.isArray(plan.projects)) {
    throw new Error('Unsupported or invalid saved source plan.');
  }
  for (const project of plan.projects) {
    if (!project || typeof project.path !== 'string' || !project.path) {
      throw new Error('Invalid project path in the saved source plan.');
    }
    const workTree = path.resolve(root, ...project.path.split('/'));
    if (!isInside(root, workTree)) throw new Error(`Project path escapes the workspace: '${project.path}'`);
    // Only a published checkout can own symlink entries.
    if (!fs.existsSync(path.join(workTree, '.git'))) continue;
    const head = spawnSync(gitExecutable, ['-c', 'core.longpaths=true', '-C', workTree, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' });
    if (head.error) throw head.error;
    if (head.status !== 0) {
      throw new Error(`Git rev-parse failed in '${workTree}': ${(head.stderr || '').trim()}`);
    }
    materializeSymlinks(gitExecutable, path.join(workTree, '.git'), workTree, (head.stdout || '').trim(), root);
  }
}

function move(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  let lastError;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.renameSync(source, destination);
      return;
    } catch (error) {
      lastError = error;
      if (!TRANSIENT_MOVE_ERRORS.has(error && error.code)) throw error;
      // Git has exited, but antivirus/search indexers can briefly keep a handle.
      pause(Math.min(100 * (attempt + 1), 500));
    }
  }
  throw lastError;
}

function main() {
  const [operation, ...args] = process.argv.slice(2);
  if (operation === 'kind' && args.length === 1) {
    const target = absolute(args[0], 'Target');
    try {
      const stat = fs.lstatSync(target);
      const kind = stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'directory' : 'file';
      process.stdout.write(`${kind}\n`);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
      process.stdout.write('missing\n');
    }
    return;
  }
  if (operation === 'remove' && args.length === 1) {
    fs.rmSync(absolute(args[0], 'Target'), {
      recursive: true, force: true, maxRetries: 8, retryDelay: 100,
    });
    return;
  }
  if (operation === 'move' && args.length === 2) {
    move(absolute(args[0], 'Source'), absolute(args[1], 'Destination'));
    return;
  }
  if (operation === 'materialize-symlinks' && (args.length === 4 || args.length === 5)) {
    materializeSymlinks(
      absolute(args[0], 'Git executable'), absolute(args[1], 'Git directory'),
      absolute(args[2], 'Work tree'), args[3],
      args.length === 5 ? absolute(args[4], 'Workspace root') : undefined,
    );
    return;
  }
  if (operation === 'materialize-workspace-symlinks' && args.length === 3) {
    materializeWorkspaceSymlinks(
      absolute(args[0], 'Git executable'), absolute(args[1], 'Workspace root'),
      absolute(args[2], 'Source state directory'),
    );
    return;
  }
  throw new Error('Usage: filesystem.cjs kind <path> | remove <path> | move <source> <destination> | materialize-symlinks <git.exe> <git-dir> <work-tree> <commit> [<workspace-root>] | materialize-workspace-symlinks <git.exe> <workspace-root> <state-dir>');
}

try {
  main();
} catch (error) {
  const message = error && error.message ? error.message : String(error);
  process.stderr.write(`Windows filesystem operation failed: ${message}\n`);
  process.exitCode = 1;
}
