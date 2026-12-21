import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EXCLUDED_DIRS } from '../constants/defaults.js';
import { inside } from './project-discovery.js';

export interface GitChangedResult {
  files: string[];
  baseRef: string;
  isGitRepo: boolean;
  error?: string;
}

function runGit(root: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function isTsSource(filePath: string): boolean {
  return /\.[cm]?tsx?$/.test(filePath) && !/\.d\.[cm]?ts$/.test(filePath);
}

function hasExcludedDir(relPath: string): boolean {
  const parts = relPath.split(/[\\/]/);
  return parts.slice(0, -1).some(part => EXCLUDED_DIRS.has(part));
}

export function gitHeadRevision(root: string): string | null {
  const result = runGit(root, ['rev-parse', 'HEAD']);
  if (result.status !== 0) return null;
  const sha = result.stdout.trim();
  return sha.length > 0 ? sha : null;
}

export function gitChangedFiles(root: string, baseRef = 'HEAD'): GitChangedResult {
  const canonicalRoot = fs.realpathSync.native(path.resolve(root));
  const top = runGit(canonicalRoot, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) {
    return { files: [], baseRef, isGitRepo: false, error: 'Not inside a Git repository' };
  }
  const verify = runGit(canonicalRoot, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
  const rawPaths = new Set<string>();
  const collectLines = (output: string): void => {
    for (const line of output.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length > 0) rawPaths.add(trimmed);
    }
  };
  if (verify.status === 0) {
    const diff = runGit(canonicalRoot, ['diff', '--name-only', '--diff-filter=ACMRTUXB', baseRef, '--', '.']);
    if (diff.status !== 0) {
      return { files: [], baseRef, isGitRepo: true, error: diff.stderr.trim() || `git diff failed against ${baseRef}` };
    }
    collectLines(diff.stdout);
  } else if (baseRef === 'HEAD') {
    // Unborn HEAD: compare index against empty tree via --cached.
    const cached = runGit(canonicalRoot, ['diff', '--cached', '--name-only', '--diff-filter=ACMRTUXB', '--', '.']);
    if (cached.status !== 0) {
      return { files: [], baseRef, isGitRepo: true, error: cached.stderr.trim() || 'git diff --cached failed' };
    }
    collectLines(cached.stdout);
  } else {
    return { files: [], baseRef, isGitRepo: true, error: `Unknown Git base revision: ${baseRef}` };
  }
  const untracked = runGit(canonicalRoot, ['ls-files', '--others', '--exclude-standard', '--', '.']);
  if (untracked.status !== 0) {
    return { files: [], baseRef, isGitRepo: true, error: untracked.stderr.trim() || 'git ls-files failed' };
  }
  collectLines(untracked.stdout);

  const repoTop = fs.realpathSync.native(top.stdout.trim());
  const files = new Set<string>();
  for (const repoRel of rawPaths) {
    const abs = path.resolve(repoTop, repoRel);
    if (!inside(canonicalRoot, abs)) continue;
    const rel = path.relative(canonicalRoot, abs).split(path.sep).join('/');
    if (!isTsSource(rel) || hasExcludedDir(rel)) continue;
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) continue;
    files.add(abs);
  }
  return { files: [...files].sort(), baseRef, isGitRepo: true };
}
