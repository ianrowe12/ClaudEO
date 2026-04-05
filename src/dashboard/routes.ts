import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { DashboardStateProvider, ApprovalCallbacks } from './server.js';
import type { SSEEvent } from '../state/types.js';
import type { DashboardSettings } from '../state/settings-types.js';

export function createRoutes(
  stateProvider: DashboardStateProvider,
  approvalCallbacks: ApprovalCallbacks,
  _authToken?: string,
): Hono {
  const app = new Hono();

  // Full state snapshot
  app.get('/api/state', (c) => {
    return c.json(stateProvider.getState());
  });

  // Server-Sent Events stream
  app.get('/api/events', (c) => {
    return streamSSE(c, async (stream) => {
      let eventId = 0;

      const listener = (event: SSEEvent) => {
        eventId++;
        stream.writeSSE({
          id: String(eventId),
          event: event.type,
          data: JSON.stringify(event.data),
        }).catch(() => {
          // Stream closed by client — ignore write errors
        });
      };

      stateProvider.onStateChange(listener);

      // Keep the connection alive until the client disconnects.
      // Hono's streamSSE will resolve the returned promise when the
      // client closes, so we await a never-resolving promise that the
      // abort signal will reject.
      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          stateProvider.offStateChange(listener);
          resolve();
        });
      });
    });
  });

  // Approve an entire run
  app.post('/api/runs/:run/approve', (c) => {
    const runNumber = parseInt(c.req.param('run'), 10);
    if (isNaN(runNumber)) {
      return c.json({ error: { code: 'INVALID_RUN', message: 'Invalid run number' } }, 400);
    }
    approvalCallbacks.onApproveRun(runNumber);
    return c.json({ ok: true });
  });

  // Approve a single agent (idempotency guard: must be in plan_ready phase)
  app.post('/api/agents/:id/approve', (c) => {
    const agentId = c.req.param('id');
    try {
      const agent = stateProvider.getAgentState(agentId);
      if (agent.phase !== 'plan_ready') {
        return c.json({ ok: false, reason: 'Agent not in plan_ready phase' }, 409);
      }
    } catch {
      return c.json({ error: { code: 'AGENT_NOT_FOUND', message: `Agent "${agentId}" not found` } }, 404);
    }
    approvalCallbacks.onApproveAgent(agentId);
    return c.json({ ok: true });
  });

  // Reject a single agent (idempotency guard: must be in plan_ready phase)
  app.post('/api/agents/:id/reject', async (c) => {
    const agentId = c.req.param('id');
    try {
      const agent = stateProvider.getAgentState(agentId);
      if (agent.phase !== 'plan_ready') {
        return c.json({ ok: false, reason: 'Agent not in plan_ready phase' }, 409);
      }
    } catch {
      return c.json({ error: { code: 'AGENT_NOT_FOUND', message: `Agent "${agentId}" not found` } }, 404);
    }
    const body = await c.req.json<{ feedback?: string }>().catch(() => ({} as { feedback?: string }));
    approvalCallbacks.onRejectAgent(agentId, body.feedback);
    return c.json({ ok: true });
  });

  // Submit input for a paused run
  app.post('/api/pause/:run/continue', async (c) => {
    const runNumber = parseInt(c.req.param('run'), 10);
    if (isNaN(runNumber)) {
      return c.json({ error: { code: 'INVALID_RUN', message: 'Invalid run number' } }, 400);
    }
    const body = await c.req.json<{ input: string }>().catch(() => ({ input: '' }));
    approvalCallbacks.onPauseContinue(runNumber, body.input);
    return c.json({ ok: true });
  });

  // GET /api/settings - Returns settings + locks
  app.get('/api/settings', (c) => {
    return c.json({
      settings: stateProvider.getSettings(),
      locks: stateProvider.getLocks(),
    });
  });

  // PUT /api/settings - Update settings (partial merge), auth required
  app.put('/api/settings', async (c) => {
    const body = await c.req.json<Partial<DashboardSettings>>().catch(() => ({}));
    const updated = approvalCallbacks.onSettingsUpdate(body);
    return c.json({ settings: updated, locks: stateProvider.getLocks() });
  });

  // GET /api/repos
  app.get('/api/repos', (c) => {
    return c.json(stateProvider.getRepoRegistry());
  });

  // POST /api/repos (auth required - already handled by middleware)
  app.post('/api/repos', async (c) => {
    const body = await c.req.json<{ name: string; path: string }>().catch(() => ({ name: '', path: '' }));
    if (!body.name || !body.path) {
      return c.json({ error: 'name and path required' }, 400);
    }
    const entry = approvalCallbacks.onRegisterRepo(body.name, body.path);
    return c.json(entry);
  });

  // DELETE /api/repos/:id (auth required)
  app.delete('/api/repos/:id', (c) => {
    const id = c.req.param('id');
    approvalCallbacks.onRemoveRepo(id);
    return c.json({ ok: true });
  });

  // POST /api/repos/:id/activate (auth required)
  app.post('/api/repos/:id/activate', (c) => {
    const id = c.req.param('id');
    approvalCallbacks.onActivateRepo(id);
    return c.json({ ok: true });
  });

  // POST /api/agents/:id/stop — Kill a running agent
  app.post('/api/agents/:id/stop', (c) => {
    const id = c.req.param('id');
    const stopped = approvalCallbacks.onStopAgent(id);
    return c.json({ ok: stopped });
  });

  // POST /api/agents/:id/message — Send message to running agent
  app.post('/api/agents/:id/message', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json<{ message: string }>().catch(() => ({ message: '' }));
    if (!body.message) return c.json({ error: 'message required' }, 400);
    const sent = approvalCallbacks.onSendMessage(id, body.message);
    return c.json({ ok: sent });
  });

  // POST /api/agents/:id/answer — Respond to a pending question
  app.post('/api/agents/:id/answer', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json<{ answers: Record<string, string> }>().catch(() => ({ answers: {} }));
    const answered = approvalCallbacks.onAnswerQuestion(id, body.answers);
    return c.json({ ok: answered });
  });

  // POST /api/stop-all — Stop all running agents
  app.post('/api/stop-all', (c) => {
    approvalCallbacks.onStopAll();
    return c.json({ ok: true });
  });

  // GET /api/repos/:id/history
  app.get('/api/repos/:id/history', async (c) => {
    const id = c.req.param('id');
    const history = await stateProvider.getRunHistory(id);
    return c.json(history);
  });

  // GET /api/repos/:id/history/:runId
  app.get('/api/repos/:id/history/:runId', async (c) => {
    const repoId = c.req.param('id');
    const runId = c.req.param('runId');
    const state = await stateProvider.getHistoricState(repoId, runId);
    if (!state) return c.json({ error: 'Not found' }, 404);
    return c.json(state);
  });

  return app;
}
