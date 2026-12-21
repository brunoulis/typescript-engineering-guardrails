import fs from 'node:fs';
import path from 'node:path';
import { isUnpinnedDenoSpecifier } from '../rules/deno.js';
import { inside } from './project-discovery.js';

export type DepStatus = 'OK' | 'NOT_INSTALLED' | 'LOCK_DRIFT' | 'UNLOCKED' | 'UNPINNED';

export interface DepEntry {
  name: string;
  section: 'dependencies' | 'devDependencies' | 'peerDependencies' | 'deno-imports';
  declared: string;
  locked: string | null;
  installed: string | null;
  status: DepStatus;
  stackKey: boolean;
}

export interface DuplicateVersion {
  name: string;
  topVersion: string | null;
  nestedVersions: string[];
}

export interface DepsReport {
  root: string;
  hasPackageJson: boolean;
  hasDenoConfig: boolean;
  denoWorkspaceMembers: string[];
  packageManager: string | null;
  engines: Record<string, string>;
  lockfiles: string[];
  lockfileVersion: number | null;
  overridesCount: number;
  entries: DepEntry[];
  duplicates: DuplicateVersion[];
  counts: { total: number; ok: number; drift: number; missing: number; unlocked: number; unpinned: number };
}

const STACK_PACKAGES = new Set([
  'typescript', 'hono', '@hono/zod-validator', 'drizzle-orm', 'drizzle-kit',
  'better-auth', 'zod', 'valibot', 'pg', 'postgres', 'oracledb',
  '@types/node', 'vitest', 'eslint', '@biomejs/biome', 'oxlint',
]);

function readObject(file: string): Record<string, unknown> | null {
  if (!fs.existsSync(file)) return null;
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024) return null;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function asStringMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function stripJsoncComments(text: string): string {
  // Minimal JSONC comment stripper preserving string literals.
  return text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, match =>
    match.startsWith('"') ? match : '',
  );
}

function readJsoncObject(file: string): Record<string, unknown> | null {
  if (!fs.existsSync(file)) return null;
  try {
    const raw: unknown = JSON.parse(stripJsoncComments(fs.readFileSync(file, 'utf8')));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function readInstalledVersion(root: string, name: string): string | null {
  const pkgPath = path.join(root, 'node_modules', ...name.split('/'), 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const real = fs.realpathSync(pkgPath);
    if (!inside(root, real)) return null;
    const obj = readObject(pkgPath);
    return typeof obj?.['version'] === 'string' ? obj['version'] : null;
  } catch {
    return null;
  }
}

export function inspectDeps(root: string): DepsReport {
  const canonicalRoot = fs.realpathSync.native(path.resolve(root));
  const pkg = readObject(path.join(canonicalRoot, 'package.json'));
  const lock = readObject(path.join(canonicalRoot, 'package-lock.json'));
  const denoConfig = readJsoncObject(path.join(canonicalRoot, 'deno.json'))
    ?? readJsoncObject(path.join(canonicalRoot, 'deno.jsonc'));
  const denoLock = readObject(path.join(canonicalRoot, 'deno.lock'));

  const lockfiles: string[] = [];
  for (const name of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'deno.lock']) {
    if (fs.existsSync(path.join(canonicalRoot, name))) lockfiles.push(name);
  }

  const topLocked = new Map<string, string>();
  const nestedVersions = new Map<string, Set<string>>();
  if (lock?.['packages'] && typeof lock['packages'] === 'object' && !Array.isArray(lock['packages'])) {
    for (const [pkgKey, meta] of Object.entries(lock['packages'] as Record<string, unknown>)) {
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) continue;
      const version = (meta as Record<string, unknown>)['version'];
      if (typeof version !== 'string') continue;
      if (!pkgKey.startsWith('node_modules/')) continue;
      const lastIdx = pkgKey.lastIndexOf('node_modules/');
      const depName = pkgKey.slice(lastIdx + 'node_modules/'.length);
      if (lastIdx === 0) {
        topLocked.set(depName, version);
      } else {
        const set = nestedVersions.get(depName) ?? new Set<string>();
        set.add(version);
        nestedVersions.set(depName, set);
      }
    }
  }

  const duplicates: DuplicateVersion[] = [];
  for (const [name, versions] of [...nestedVersions.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const top = topLocked.get(name) ?? null;
    const differing = [...versions].filter(v => v !== top).sort();
    if (differing.length > 0) {
      duplicates.push({ name, topVersion: top, nestedVersions: differing });
    }
  }

  const entries: DepEntry[] = [];
  if (pkg) {
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
      const map = asStringMap(pkg[section]);
      for (const [name, declared] of Object.entries(map)) {
        const locked = topLocked.get(name) ?? null;
        const installed = readInstalledVersion(canonicalRoot, name);
        let status: DepStatus;
        if (installed === null) {
          status = 'NOT_INSTALLED';
        } else if (locked !== null && installed !== locked) {
          status = 'LOCK_DRIFT';
        } else if (locked === null && lock !== null) {
          status = 'UNLOCKED';
        } else {
          status = 'OK';
        }
        entries.push({ name, section, declared, locked, installed, status, stackKey: STACK_PACKAGES.has(name) });
      }
    }
  }

  const denoWorkspaceMembers: string[] = [];
  if (denoConfig) {
    const ws = denoConfig['workspace'];
    if (Array.isArray(ws)) {
      for (const m of ws) if (typeof m === 'string') denoWorkspaceMembers.push(m);
    } else if (ws && typeof ws === 'object' && Array.isArray((ws as Record<string, unknown>)['members'])) {
      for (const m of (ws as Record<string, unknown>)['members'] as unknown[]) {
        if (typeof m === 'string') denoWorkspaceMembers.push(m);
      }
    }
    const denoSpecifiers = asStringMap(denoLock?.['specifiers']);
    const denoRegistryPackages = new Map<string, Set<string>>();
    for (const reg of ['jsr', 'npm'] as const) {
      const table = denoLock?.[reg];
      if (!table || typeof table !== 'object' || Array.isArray(table)) continue;
      for (const key of Object.keys(table as Record<string, unknown>)) {
        const afterScope = key.startsWith('@') ? key.indexOf('/') + 1 : 0;
        const verAt = key.indexOf('@', afterScope);
        if (verAt <= 0) continue;
        const pkgName = `${reg}:${key.slice(0, verAt)}`;
        const ver = key.slice(verAt + 1).split('_')[0] ?? '';
        if (!ver) continue;
        const set = denoRegistryPackages.get(pkgName) ?? new Set<string>();
        set.add(ver);
        denoRegistryPackages.set(pkgName, set);
      }
    }
    for (const [pkgName, vers] of [...denoRegistryPackages.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (vers.size > 1) {
        const sorted = [...vers].sort();
        duplicates.push({ name: pkgName, topVersion: sorted[0] ?? null, nestedVersions: sorted.slice(1) });
      }
    }

    const imports = asStringMap(denoConfig['imports']);
    const hasDenoLock = denoLock !== null;
    for (const [name, declared] of Object.entries(imports)) {
      if (declared.startsWith('./') || declared.startsWith('../')) continue;
      const isRegistry = declared.startsWith('npm:') || declared.startsWith('jsr:');
      const unpinned = isRegistry && isUnpinnedDenoSpecifier(declared);
      const rawLocked = denoSpecifiers[declared];
      const locked = rawLocked ? (rawLocked.split('_')[0] ?? rawLocked) : null;
      let status: DepStatus;
      if (unpinned) {
        status = 'UNPINNED';
      } else if (locked !== null) {
        status = 'OK';
      } else if (hasDenoLock && isRegistry) {
        status = 'UNLOCKED';
      } else {
        status = hasDenoLock ? 'OK' : 'UNLOCKED';
      }
      entries.push({
        name,
        section: 'deno-imports',
        declared,
        locked,
        installed: null,
        status,
        stackKey: STACK_PACKAGES.has(name),
      });
    }
  }

  entries.sort((a, b) => Number(b.stackKey) - Number(a.stackKey) || a.name.localeCompare(b.name));
  const counts = {
    total: entries.length,
    ok: entries.filter(e => e.status === 'OK').length,
    drift: entries.filter(e => e.status === 'LOCK_DRIFT').length,
    missing: entries.filter(e => e.status === 'NOT_INSTALLED').length,
    unlocked: entries.filter(e => e.status === 'UNLOCKED').length,
    unpinned: entries.filter(e => e.status === 'UNPINNED').length,
  };
  const overrides = pkg?.['overrides'] && typeof pkg['overrides'] === 'object' ? Object.keys(pkg['overrides'] as Record<string, unknown>).length : 0;

  return {
    root: canonicalRoot,
    hasPackageJson: pkg !== null,
    hasDenoConfig: denoConfig !== null,
    denoWorkspaceMembers,
    packageManager: typeof pkg?.['packageManager'] === 'string' ? pkg['packageManager'] : null,
    engines: asStringMap(pkg?.['engines']),
    lockfiles,
    lockfileVersion: typeof lock?.['lockfileVersion'] === 'number' ? lock['lockfileVersion'] : null,
    overridesCount: overrides,
    entries,
    duplicates,
    counts,
  };
}

export function formatDepsAgent(report: DepsReport, showAll = false): string {
  const engines = Object.entries(report.engines).map(([k, v]) => `${k}=${v}`).join(',') || 'none';
  const wsNote = report.denoWorkspaceMembers.length ? `, workspace=[${report.denoWorkspaceMembers.join(', ')}]` : '';
  const lines = [
    `ts-rails-audit deps ${report.root}: ${report.counts.total} dep(s) (ok=${report.counts.ok}, drift=${report.counts.drift}, missing=${report.counts.missing}, unlocked=${report.counts.unlocked}, unpinned=${report.counts.unpinned}), dup=${report.duplicates.length}`,
    `meta: engines=${engines}, lockfiles=[${report.lockfiles.join(', ') || 'none'}]${report.overridesCount ? `, overrides=${report.overridesCount}` : ''}${wsNote}`,
  ];
  const shown = showAll
    ? report.entries
    : report.entries.filter(e => e.stackKey || e.status !== 'OK');
  for (const e of shown.slice(0, 40)) {
    lines.push(`${e.status.padEnd(13)} ${e.name} declared=${e.declared} locked=${e.locked ?? '-'} installed=${e.installed ?? '-'}`);
  }
  if (!showAll && shown.length === 0) lines.push('all declared dependencies match lockfile and node_modules');
  for (const d of report.duplicates.slice(0, 10)) {
    lines.push(`DUPLICATE     ${d.name} top=${d.topVersion ?? '-'} nested=[${d.nestedVersions.join(', ')}]`);
  }
  return lines.join('\n');
}

export function formatDepsText(report: DepsReport, showAll = false): string {
  const lines = [
    `R0a Dependency Inventory: ${report.root}`,
    `Lockfiles: ${report.lockfiles.join(', ') || 'none'}${report.lockfileVersion !== null ? ` (v${report.lockfileVersion})` : ''}`,
    `Engines: ${Object.entries(report.engines).map(([k, v]) => `${k} ${v}`).join(', ') || 'unspecified'}`,
    `Counts: total=${report.counts.total}, ok=${report.counts.ok}, drift=${report.counts.drift}, missing=${report.counts.missing}, unlocked=${report.counts.unlocked}, unpinned=${report.counts.unpinned}, duplicates=${report.duplicates.length}`,
  ];
  const shown = showAll ? report.entries : report.entries.filter(e => e.stackKey || e.status !== 'OK');
  if (shown.length > 0) {
    lines.push('');
    for (const e of shown) {
      lines.push(`[${e.status}] ${e.name} (${e.section}) — declared=${e.declared}, locked=${e.locked ?? '-'}, installed=${e.installed ?? '-'}`);
    }
  }
  if (report.duplicates.length > 0) {
    lines.push('', 'Nested duplicate versions:');
    for (const d of report.duplicates) {
      lines.push(`  - ${d.name}: top=${d.topVersion ?? '-'}, nested=${d.nestedVersions.join(', ')}`);
    }
  }
  return lines.join('\n');
}

export function formatDepsPr(report: DepsReport, showAll = false): string {
  const lines = [
    `### R0a Dependency Inventory`,
    '',
    `Lockfiles: \`${report.lockfiles.join(', ') || 'none'}\` · Total: \`${report.counts.total}\` · Drift: \`${report.counts.drift}\` · Missing: \`${report.counts.missing}\` · Duplicates: \`${report.duplicates.length}\``,
  ];
  const shown = showAll ? report.entries : report.entries.filter(e => e.stackKey || e.status !== 'OK');
  if (shown.length > 0) {
    lines.push('', '| Package | Status | Declared | Locked | Installed |', '| --- | --- | --- | --- | --- |');
    for (const e of shown.slice(0, 40)) {
      lines.push(`| \`${e.name}\` | ${e.status} | \`${e.declared}\` | \`${e.locked ?? '-'}\` | \`${e.installed ?? '-'}\` |`);
    }
  }
  return lines.join('\n');
}
