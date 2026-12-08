import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cospanHomeDir,
  realpathNative,
  workspaceTrajectoryDir,
} from '../../runtime/targets/config.mjs';
import { readTextRetry } from '../../runtime/jobs/state-lock.mjs';
import { resolveFamilyTrajectories } from '../../runtime/jobs/repo-family.mjs';
import { pidAlive } from '../../runtime/jobs/store.mjs';

// Snapshot state headers and family registrations, never per-job artifacts. Drop vanished files
// after each inventory so a long-lived sidecar doesn't retain deleted trajectories or homes.
const snapshots = new Map();

function readSnapshot(file, project) {
  try {
    const stat = fs.statSync(file);
    const cached = snapshots.get(file);
    if (cached?.mtimeMs === stat.mtimeMs && cached.ino === stat.ino && cached.size === stat.size) {
      return cached.value;
    }
    const value = project(JSON.parse(readTextRetry(file)));
    snapshots.set(file, { mtimeMs: stat.mtimeMs, ino: stat.ino, size: stat.size, value });
    return value;
  } catch {
    snapshots.delete(file);
    return null;
  }
}

export function trajectoryHeaders(dir) {
  return (
    readSnapshot(path.join(dir, 'state.json'), (s) =>
      Array.isArray(s?.jobs) ? s.jobs.filter((j) => typeof j?.id === 'string') : []
    ) || []
  );
}

function children(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

function canonical(dir) {
  try {
    return realpathNative(dir);
  } catch {
    return path.resolve(dir);
  }
}

function absolutePath(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  try {
    const value = input.startsWith('file://') ? fileURLToPath(input) : input.trim();
    return path.isAbsolute(value) ? path.resolve(value) : null;
  } catch {
    return null;
  }
}

// A brand-new active worktree can predate its first repo-index registration. Read its Git
// pointer only while resolving host workspace roots; inventorying historical jobs never runs Git.
function workspaceIdentity(input) {
  const candidate = canonical(input);
  let dir = fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()
    ? path.dirname(candidate)
    : candidate;
  while (true) {
    const marker = path.join(dir, '.git');
    const stat = fs.statSync(marker, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return { root: dir, common: canonical(marker) };
    if (stat?.isFile()) {
      const pointer = /^gitdir:\s*(.+)$/mu.exec(fs.readFileSync(marker, 'utf8'))?.[1].trim();
      if (pointer) {
        const gitDir = path.resolve(dir, pointer);
        const link = path.join(gitDir, 'commondir');
        const common = fs.existsSync(link)
          ? path.resolve(gitDir, readTextRetry(link).trim())
          : gitDir;
        return { root: dir, common: canonical(common) };
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return { root: candidate, common: null };
    dir = parent;
  }
}

function indexEntries(record) {
  const common = absolutePath(record?.common_git_dir);
  if (!common || !Array.isArray(record.trajectories)) return [];
  const entries = [];
  // Older main-tree jobs can predate registration of the first linked worktree.
  if (path.basename(common) === '.git') {
    const root = path.dirname(common);
    entries.push([workspaceTrajectoryDir(root), { root, common }]);
  }
  for (const item of record.trajectories) {
    const root = absolutePath(item?.workspace_root);
    const trajectory = absolutePath(item?.trajectory_dir);
    if (root && trajectory) entries.push([trajectory, { root, common }]);
  }
  return entries;
}

function familyRegistrations(home, visited) {
  const byTrajectory = new Map();
  const dir = path.join(home, 'repo-index');
  for (const file of children(dir)) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue;
    const filePath = path.join(dir, file.name);
    visited.add(filePath);
    for (const [trajectory, identity] of readSnapshot(filePath, indexEntries) || []) {
      byTrajectory.set(trajectory, identity);
    }
  }
  return byTrajectory;
}

function isRunning(job) {
  return job.status === 'running' && (!job.pid || pidAlive(job.pid));
}

const inferredRoots = new WeakMap();

function inferredIdentity(jobs, trajectory) {
  if (inferredRoots.has(jobs)) return inferredRoots.get(jobs);
  const job = jobs.find((j) => absolutePath(j?.workspace_root) || absolutePath(j?.cwd));
  const cwd = absolutePath(job?.workspace_root) || absolutePath(job?.cwd);
  let root = cwd;
  // Older records carry only the launch cwd, which can be a subdirectory of the stored root.
  while (root && workspaceTrajectoryDir(root) !== trajectory) {
    const parent = path.dirname(root);
    root = parent === root ? null : parent;
  }
  const identity = cwd && { root: canonical(root || cwd), common: null };
  inferredRoots.set(jobs, identity);
  return identity;
}

function addEntry(families, identity, trajectoryDir, jobs, pinned = false) {
  const { root, common } = identity;
  const key = common || root;
  let family = families.get(key);
  if (!family) {
    family = { common, pinned: false, entries: new Map() };
    families.set(key, family);
  }
  if (pinned) family.pinned = true;
  family.entries.set(root, { workspace_root: root, trajectory_dir: trajectoryDir, jobs });
}

function finalizeFamily(family) {
  const entries = [...family.entries.values()];
  const main =
    family.common && path.basename(family.common) === '.git' ? path.dirname(family.common) : null;
  // Fold first: an extinct worktree may be the only trajectory of a perfectly live repository.
  const surviving =
    main && fs.existsSync(main)
      ? main
      : entries.find((e) => fs.existsSync(e.workspace_root))?.workspace_root ||
        (family.common && fs.existsSync(family.common) ? family.common : null);
  if (!family.pinned && !entries.some((e) => e.jobs.length)) return null;
  const listed = Boolean(family.pinned || surviving);
  const root = surviving || entries[0].workspace_root;
  for (const entry of entries) {
    entry.repo_root = root;
    entry.is_primary = entry.workspace_root === root;
    entry.worktree_name = entry.is_primary ? null : path.basename(entry.workspace_root);
  }
  return { workspace_root: root, entries, pinned: family.pinned, listed };
}

function inventory(inputs) {
  const home = cospanHomeDir();
  const visited = new Set();
  const registrations = familyRegistrations(home, visited);
  const families = new Map();
  for (const input of Array.isArray(inputs) ? inputs : [inputs]) {
    const dir = absolutePath(input);
    if (!dir) continue;
    const identity = workspaceIdentity(dir);
    const trajectory = workspaceTrajectoryDir(identity.root);
    const registered = registrations.get(trajectory) || identity;
    registrations.set(trajectory, registered);
    if (registered.common && path.basename(registered.common) === '.git') {
      const root = path.dirname(registered.common);
      registrations.set(workspaceTrajectoryDir(root), { root, common: registered.common });
    }
    addEntry(families, registered, trajectory, [], true);
  }
  const base = path.join(home, 'trajectories');
  for (const dir of children(base)) {
    if (!dir.isDirectory()) continue;
    const trajectory = path.join(base, dir.name);
    visited.add(path.join(trajectory, 'state.json'));
    const jobs = trajectoryHeaders(trajectory);
    const identity = registrations.get(trajectory) || inferredIdentity(jobs, trajectory);
    if (identity) addEntry(families, identity, trajectory, jobs);
  }
  for (const file of snapshots.keys()) if (!visited.has(file)) snapshots.delete(file);
  return [...families.values()].map(finalizeFamily).filter(Boolean);
}

export function groupJobHeaders(entries) {
  const groups = new Map();
  const seen = new Set();
  for (const entry of entries) {
    for (const job of entry.jobs) {
      if (!job?.id || seen.has(job.id)) continue;
      seen.add(job.id);
      const id = job.target === 'flow' ? job.id : job.flow_id || job.id;
      let group = groups.get(id);
      if (!group) {
        group = { id, owner: entry.repo_root, members: [], running: false, started: 0, latest: 0 };
        groups.set(id, group);
      }
      group.members.push({ job, entry });
      if (job.id === id) group.owner = entry.repo_root;
      if (isRunning(job)) group.running = true;
      const started = Date.parse(job.started_at) || 0;
      group.started = job.id === id ? started : group.started || started;
      group.latest = Math.max(group.latest, started, Date.parse(job.finished_at) || 0);
    }
  }
  return [...groups.values()];
}

export function matchesSession(group, session) {
  return Boolean(session && group.members.some(({ job }) => job.caller_session_id === session));
}

function describeRepo(family) {
  let running = 0;
  let latest = 0;
  for (const group of family.groups) {
    // Counts use the same top-level cards as pagination. A flow can have many running stages.
    running += Number(group.running);
    latest = Math.max(latest, group.latest);
  }
  return {
    workspace_root: family.workspace_root,
    label: path.basename(family.workspace_root) || family.workspace_root,
    pinned: family.pinned,
    running,
    total: family.groups.length,
    latest_at: latest ? new Date(latest).toISOString() : null,
  };
}

function catalog(inputs) {
  const families = inventory(inputs);
  const byOwner = new Map();
  for (const family of families) {
    family.groups = [];
    family.foreignFlowIds = new Set();
    family.pageEntries = new Set(family.entries);
    byOwner.set(family.workspace_root, family);
  }
  const groups = groupJobHeaders(families.flatMap((family) => family.entries));
  for (const group of groups) {
    const owner = byOwner.get(group.owner);
    owner.groups.push(group);
    for (const { entry } of group.members) {
      owner.pageEntries.add(entry);
      if (entry.repo_root !== group.owner)
        byOwner.get(entry.repo_root).foreignFlowIds.add(group.id);
    }
  }
  return families;
}

// One sidebar poll fans out to several repo page requests. Reuse only its family membership;
// each page stats its own state files so newly finished jobs are visible immediately.
let lastCatalog;
const catalogKey = (roots) => JSON.stringify([cospanHomeDir(), roots]);
function lookupFamilies(roots) {
  if (lastCatalog?.key === catalogKey(roots) && Date.now() - lastCatalog.at < 2000) {
    return lastCatalog.families;
  }
  return catalog(roots);
}

export function listGlobalRepos(inputs = process.cwd(), { callerSessionId } = {}) {
  const families = catalog(inputs);
  lastCatalog = { key: catalogKey(inputs), families, at: Date.now() };
  const session = typeof callerSessionId === 'string' ? callerSessionId.trim() : null;
  const sessionCount = families.reduce(
    (count, f) => count + f.groups.filter((g) => matchesSession(g, session)).length,
    0
  );
  const repos = families
    .filter((f) => f.pinned || (f.groups.length && (f.listed || f.groups.some((g) => g.running))))
    .map(describeRepo);
  const names = new Set();
  const duplicates = new Set();
  for (const { label } of repos) {
    if (names.has(label)) duplicates.add(label);
    names.add(label);
  }
  for (const repo of repos) {
    if (duplicates.has(repo.label))
      repo.label = path.join(path.basename(path.dirname(repo.workspace_root)), repo.label);
  }
  repos.sort((a, b) => {
    if (a.pinned || b.pinned) return Number(b.pinned) - Number(a.pinned);
    return (
      Number(Boolean(b.running)) - Number(Boolean(a.running)) ||
      (b.latest_at || '').localeCompare(a.latest_at || '') ||
      a.label.localeCompare(b.label)
    );
  });
  return { repos, session_count: sessionCount };
}

function containsRoot(family, root) {
  return (
    family.workspace_root === root || family.entries.some((entry) => entry.workspace_root === root)
  );
}

export function resolveSidebarRepo(roots, repo) {
  const root = absolutePath(repo);
  return (
    (root && lookupFamilies(roots).find((family) => containsRoot(family, root))?.workspace_root) ||
    null
  );
}

function membersInFamily(family, id) {
  const group = family.groups.find((g) => g.id === id);
  if (group) return [...new Set(group.members.map((m) => m.entry))];
  // A job selected inside a flow must belong to this repo. A foreign parent's flow_id alone
  // never authorizes deleting these children.
  return family.entries.filter((e) => e.jobs.some((j) => j.id === id));
}

export function resolveSidebarJobRoot(roots, repo, id) {
  const hasJob = (entry) =>
    trajectoryHeaders(entry.trajectory_dir).some((j) => j.id === id || j.flow_id === id);
  if (repo == null) {
    // Legacy detail/action calls discover live sibling worktrees even without a repo-index file.
    for (const input of Array.isArray(roots) ? roots : [roots]) {
      const dir = absolutePath(input);
      if (!dir) continue;
      const { root } = workspaceIdentity(dir);
      if (resolveFamilyTrajectories(root).some(hasJob)) return root;
    }
    return null;
  }
  const target = absolutePath(repo);
  if (!target) return null;
  const family = catalog(roots).find((f) => containsRoot(f, target));
  return family && membersInFamily(family, id).length ? family.workspace_root : null;
}

// Consult fresh headers before a mutation. Only a flow owned by the validated repository can
// extend an action to the exact trajectories containing its recorded children.
export function flowMemberEntries(roots, id) {
  return catalog(roots)
    .filter((f) => f.pinned)
    .flatMap((f) => membersInFamily(f, id));
}

export function globalBoardPage(roots, repo) {
  const families = repo ? lookupFamilies(roots) : catalog(roots);
  const workspace = families.find((f) => f.pinned)?.workspace_root || '';
  if (!repo) {
    const groups = families.flatMap((f) => f.groups.map((g) => ({ ...g, pinned: f.pinned })));
    return { workspace, groups };
  }
  const target = absolutePath(repo);
  const family = families.find((f) => containsRoot(f, target));
  if (!family) return { workspace, groups: [] };
  const entries = [...family.pageEntries].map((entry) => ({
    ...entry,
    jobs: trajectoryHeaders(entry.trajectory_dir),
  }));
  // Include children launched from another repository, but show the flow card only at its parent.
  const groups = groupJobHeaders(entries).filter(
    (g) => g.owner === family.workspace_root && !family.foreignFlowIds.has(g.id)
  );
  return { workspace, groups };
}
