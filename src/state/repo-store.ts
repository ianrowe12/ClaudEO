import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { log } from '../utils/logger.js';
import type { RepoEntry, RunHistoryEntry, RepoRegistry } from './repo-types.js';
import type { GamePlanState } from './types.js';

const GLOBAL_DIR = join(homedir(), '.claudio');
const REGISTRY_FILE = 'repos.json';

export class RepoStore {
  private registry: RepoRegistry;

  constructor(registry?: RepoRegistry) {
    this.registry = registry ?? { repos: [], activeRepoId: null };
  }

  getRegistry(): RepoRegistry { return this.registry; }

  registerRepo(name: string, path: string): RepoEntry {
    // Check if repo already registered by path
    const existing = this.registry.repos.find(r => r.path === path);
    if (existing) {
      existing.lastActiveAt = Date.now();
      this.persistSync();
      return existing;
    }

    const entry: RepoEntry = {
      id: randomUUID(),
      name,
      path,
      addedAt: Date.now(),
      lastActiveAt: Date.now(),
    };
    this.registry.repos.push(entry);
    this.persistSync();
    log.info(`Registered repo: ${name} at ${path}`);
    return entry;
  }

  removeRepo(id: string): void {
    this.registry.repos = this.registry.repos.filter(r => r.id !== id);
    if (this.registry.activeRepoId === id) {
      this.registry.activeRepoId = null;
    }
    this.persistSync();
  }

  setActiveRepo(id: string): void {
    const repo = this.registry.repos.find(r => r.id === id);
    if (!repo) throw new Error(`Repo ${id} not found`);
    this.registry.activeRepoId = id;
    repo.lastActiveAt = Date.now();
    this.persistSync();
  }

  findRepoByPath(path: string): RepoEntry | undefined {
    return this.registry.repos.find(r => r.path === path);
  }

  // Read run history from <repoPath>/.claudio/history/index.json
  async getRunHistory(repoId: string): Promise<RunHistoryEntry[]> {
    const repo = this.registry.repos.find(r => r.id === repoId);
    if (!repo) return [];

    const indexPath = join(repo.path, '.claudio', 'history', 'index.json');
    try {
      const raw = await readFile(indexPath, 'utf-8');
      return JSON.parse(raw) as RunHistoryEntry[];
    } catch {
      return [];
    }
  }

  // Read full state for a specific past run
  async getHistoricState(repoId: string, runId: string): Promise<GamePlanState | null> {
    const repo = this.registry.repos.find(r => r.id === repoId);
    if (!repo) return null;

    const statePath = join(repo.path, '.claudio', 'history', `${runId}.json`);
    try {
      const raw = await readFile(statePath, 'utf-8');
      return JSON.parse(raw) as GamePlanState;
    } catch {
      return null;
    }
  }

  private persistSync(): void {
    this.persist().catch(err => log.warn(`Failed to persist repo registry: ${err}`));
  }

  async persist(): Promise<void> {
    await mkdir(GLOBAL_DIR, { recursive: true });
    await writeFile(join(GLOBAL_DIR, REGISTRY_FILE), JSON.stringify(this.registry, null, 2), 'utf-8');
  }

  static async load(): Promise<RepoStore> {
    try {
      const raw = await readFile(join(GLOBAL_DIR, REGISTRY_FILE), 'utf-8');
      const registry = JSON.parse(raw) as RepoRegistry;
      return new RepoStore(registry);
    } catch {
      return new RepoStore();
    }
  }
}
