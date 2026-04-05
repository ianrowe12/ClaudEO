import crypto from 'node:crypto';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createRoutes } from './routes.js';
import { log } from '../utils/logger.js';
import type { GamePlanState, AgentState, RunState, SSEEvent } from '../state/types.js';
import type { DashboardSettings, SettingsLocks } from '../state/settings-types.js';
import type { RepoEntry, RunHistoryEntry, RepoRegistry } from '../state/repo-types.js';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export interface DashboardStateProvider {
  getState(): GamePlanState;
  getAgentState(agentId: string): AgentState;
  onStateChange(listener: (event: SSEEvent) => void): void;
  offStateChange(listener: (event: SSEEvent) => void): void;
  updateAgent(agentId: string, updates: Partial<AgentState>): void;
  updateRun(runNumber: number, updates: Partial<RunState>): void;
  getSettings(): DashboardSettings;
  getLocks(): SettingsLocks;
  getRepoRegistry(): RepoRegistry;
  getRunHistory(repoId: string): Promise<RunHistoryEntry[]>;
  getHistoricState(repoId: string, runId: string): Promise<GamePlanState | null>;
}

export interface ApprovalCallbacks {
  onApproveAgent(id: string): void;
  onRejectAgent(id: string, feedback?: string): void;
  onApproveRun(run: number): void;
  onPauseContinue(run: number, input: string): void;
  onSettingsUpdate(settings: Partial<DashboardSettings>): DashboardSettings;
  onRegisterRepo(name: string, path: string): RepoEntry;
  onRemoveRepo(id: string): void;
  onActivateRepo(id: string): void;
  onStopAgent(id: string): boolean;
  onStopAll(): void;
  onSendMessage(id: string, message: string): boolean;
  onAnswerQuestion(id: string, answers: Record<string, string>): boolean;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, 'public');

export let dashboardAuthToken: string = '';

export async function startDashboard(
  stateProvider: DashboardStateProvider,
  approvalCallbacks: ApprovalCallbacks,
  port: number = 3141,
): Promise<void> {
  const token = crypto.randomBytes(24).toString('hex');
  dashboardAuthToken = token;
  log.info('Dashboard auth token: ' + token);

  const app = new Hono();

  // Mount API routes
  const routes = createRoutes(stateProvider, approvalCallbacks, token);
  app.route('/', routes);

  // Serve static files from public/ directory
  // We resolve relative to this file so it works in both src/ (tsx) and dist/ builds.
  // @hono/node-server serve-static needs a `root` relative to cwd, so we compute it.
  const relativePath = path.relative(process.cwd(), publicDir);
  app.use(
    '/*',
    serveStatic({
      root: relativePath,
    }),
  );

  serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
    log.success(`Dashboard running at http://127.0.0.1:${port}`);
  });
}
