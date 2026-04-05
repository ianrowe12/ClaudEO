// ClaudeEO Dashboard — Vanilla JS Client
// No build step, no framework.

(function () {
  'use strict';

  // ---- State ----

  let state = null;
  let selectedRunNumber = null;
  let elapsedTimer = null;
  let eventSource = null;
  let settingsData = null;   // { settings, locks }
  let settingsOpen = false;
  let reposData = null;        // { repos: [], activeRepoId: null }
  let historyData = [];        // RunHistoryEntry[]
  let selectedHistoryId = null; // viewing a past run

  // ---- DOM refs ----

  const $headerTitle = document.getElementById('header-title');
  const $headerElapsed = document.getElementById('header-elapsed');
  const $headerCost = document.getElementById('header-cost');
  const $sidebar = document.getElementById('sidebar');
  const $main = document.getElementById('main');
  const $settingsPanel = document.getElementById('settings-panel');
  const $settingsOverlay = document.getElementById('settings-overlay');
  const $settingsBody = document.getElementById('settings-panel-body');
  const $warningBanner = document.getElementById('warning-banner');
  const $btnStopAll = document.getElementById('btn-stop-all');
  const $repoNav = document.getElementById('repo-nav');
  const $runNav = document.getElementById('run-nav');
  const $historyNav = document.getElementById('history-nav');

  // ---- Bootstrap ----

  fetchState().then(() => {
    connectSSE();
    startElapsedTimer();
  });

  fetchSettings();
  fetchRepos();

  // ---- Data fetching ----

  async function fetchState() {
    try {
      const res = await fetch('/api/state');
      state = await res.json();
      onStateLoaded();
    } catch (err) {
      console.error('Failed to fetch state:', err);
      $main.innerHTML = '<div class="empty-state">'
        + '<div class="empty-state-title">Failed to connect to server</div>'
        + '<div class="empty-state-hint">Make sure the ClaudeEO dashboard server is running.</div>'
        + '</div>';
    }
  }

  function connectSSE() {
    if (eventSource) {
      eventSource.close();
    }
    eventSource = new EventSource('/api/events');

    // Any event type triggers a full re-fetch for simplicity and correctness.
    const eventTypes = ['state_update', 'plan_ready', 'agent_complete', 'run_complete', 'pause', 'error'];
    eventTypes.forEach((type) => {
      eventSource.addEventListener(type, () => {
        fetchState();
      });
    });

    // Settings updates get their own handler
    eventSource.addEventListener('settings_update', () => {
      fetchSettings();
    });

    eventSource.onerror = () => {
      // EventSource will auto-reconnect; nothing to do here.
    };
  }

  // ---- Rendering ----

  function onStateLoaded() {
    if (!state) return;

    // Header
    $headerTitle.textContent = state.gameplanTitle || state.gameplanPath;
    $headerCost.textContent = formatCost(state.totalCostUsd);
    updateElapsed();

    // Show/hide the Stop All button based on running agents
    updateStopAllVisibility();

    // Auto-select a run if none selected or if selected run no longer exists
    if (selectedRunNumber === null || !state.runs.find((r) => r.runNumber === selectedRunNumber)) {
      autoSelectRun();
    }

    renderSidebar(state);

    // Don't overwrite main area if viewing a historic run
    if (selectedHistoryId) return;

    // Preserve message input values before re-render
    var savedInputs = saveMessageInputs();

    const run = state.runs.find((r) => r.runNumber === selectedRunNumber);
    if (run) {
      renderRun(run, false);
    } else {
      $main.innerHTML = '<div class="empty-state">'
        + '<div class="empty-state-title">No active gameplan run</div>'
        + '<div class="empty-state-hint">Start one from the CLI:<br><code>claudio run &lt;gameplan.md&gt;</code></div>'
        + '</div>';
    }

    // Restore message input values after re-render
    restoreMessageInputs(savedInputs);
  }

  function updateStopAllVisibility() {
    if (!state || !$btnStopAll) return;
    var hasRunning = false;
    for (var i = 0; i < state.runs.length; i++) {
      var run = state.runs[i];
      if (!run.agents) continue;
      for (var j = 0; j < run.agents.length; j++) {
        var phase = run.agents[j].phase;
        if (phase === 'planning' || phase === 'executing') {
          hasRunning = true;
          break;
        }
      }
      if (hasRunning) break;
    }
    $btnStopAll.style.display = hasRunning ? '' : 'none';
  }

  function saveMessageInputs() {
    var saved = {};
    var inputs = document.querySelectorAll('.message-input[id^="msg-input-"]');
    for (var i = 0; i < inputs.length; i++) {
      saved[inputs[i].id] = inputs[i].value;
    }
    return saved;
  }

  function restoreMessageInputs(saved) {
    if (!saved) return;
    var keys = Object.keys(saved);
    for (var i = 0; i < keys.length; i++) {
      var el = document.getElementById(keys[i]);
      if (el) {
        el.value = saved[keys[i]];
      }
    }
  }

  function autoSelectRun() {
    if (!state || state.runs.length === 0) {
      selectedRunNumber = null;
      return;
    }
    // Pick the first non-completed, non-failed run; fallback to last run
    const active = state.runs.find(
      (r) => r.phase !== 'completed' && r.phase !== 'failed'
    );
    selectedRunNumber = active ? active.runNumber : state.runs[state.runs.length - 1].runNumber;
  }

  function renderSidebar(state) {
    // Render run list into the #run-nav container (sidebar structure is now in HTML)
    let html = '';
    if (state.runs.length === 0) {
      html = '<div class="sidebar-empty">No runs yet</div>';
    } else {
      for (const run of state.runs) {
        const active = run.runNumber === selectedRunNumber ? ' active' : '';
        html += `
          <div class="run-item${active}" data-run="${run.runNumber}" onclick="window.__selectRun(${run.runNumber})">
            <span class="dot ${run.phase}"></span>
            <span class="run-label">Run ${run.runNumber}: ${escapeHtml(run.title)}</span>
            <span class="run-phase">${formatPhase(run.phase)}</span>
          </div>`;
      }
    }
    $runNav.innerHTML = html;
  }

  function renderRun(run, isHistoric) {
    let html = '';

    // History banner when viewing a past run
    if (isHistoric) {
      html += '<div class="history-banner">';
      html += '<span>Viewing history</span>';
      html += '<button onclick="window.__backToLive()">Back to live</button>';
      html += '</div>';
    }

    // Run header with approve-all button
    html += '<div class="run-header">';
    html += `<h2>Run ${run.runNumber}: ${escapeHtml(run.title)}</h2>`;
    if (!isHistoric && run.phase === 'reviewing') {
      html += `<button class="btn btn-success" onclick="window.__approveRun(${run.runNumber})">Approve All</button>`;
    }
    html += '</div>';

    // Status banner for completed/failed
    if (run.phase === 'completed') {
      html += '<div class="run-status-banner completed">Run completed successfully</div>';
    } else if (run.phase === 'failed') {
      html += '<div class="run-status-banner failed">Run failed</div>';
    }

    // Pause banner (only for live runs)
    if (!isHistoric && run.pause) {
      html += renderPauseBanner(run);
    }

    // Agent cards or empty state
    if (run.agents.length === 0) {
      html += '<div class="empty-state" style="height:auto;padding:60px 0;">';
      html += '<div class="empty-state-title">Waiting for agents...</div>';
      html += '<div class="empty-state-hint">Agents will appear here once planning begins.</div>';
      html += '</div>';
    } else {
      html += '<div class="agents-grid">';
      for (const agent of run.agents) {
        html += renderAgent(agent, run.phase, isHistoric);
      }
      html += '</div>';
    }

    // Merge agent section
    if (run.mergeAgent) {
      html += '<div class="merge-section">';
      html += '<h3>Merge Agent</h3>';
      html += '<div class="agents-grid">';
      html += renderAgent(run.mergeAgent, run.phase, isHistoric);
      html += '</div>';
      html += '</div>';
    }

    // Keyboard hint (only for live reviewing runs)
    if (!isHistoric && run.phase === 'reviewing') {
      html += '<div class="keyboard-hint">';
      html += '<span><kbd>a</kbd> Approve all agents</span>';
      html += '<span><kbd>Esc</kbd> Close settings</span>';
      html += '</div>';
    }

    $main.innerHTML = html;
  }

  function renderPhaseProgress(phase) {
    // Phase stepper: Plan -> Review -> Execute -> Done
    var steps = [
      { key: 'plan',    label: 'Plan' },
      { key: 'review',  label: 'Review' },
      { key: 'execute', label: 'Execute' },
      { key: 'done',    label: 'Done' },
    ];

    // Map agent phase to step states
    // Each step can be: 'gray' (pending), 'done' (green), 'active' (blue, pulsing), 'error' (red)
    var stepStates = ['gray', 'gray', 'gray', 'gray'];

    switch (phase) {
      case 'pending':
        // all gray
        break;
      case 'planning':
        stepStates[0] = 'active';
        break;
      case 'waiting_input':
        stepStates[0] = 'active'; // still in plan or execute, awaiting user input
        break;
      case 'plan_ready':
        stepStates[0] = 'done';
        stepStates[1] = 'active';
        break;
      case 'plan_approved':
        stepStates[0] = 'done';
        stepStates[1] = 'done';
        break;
      case 'executing':
        stepStates[0] = 'done';
        stepStates[1] = 'done';
        stepStates[2] = 'active';
        break;
      case 'completed':
        stepStates[0] = 'done';
        stepStates[1] = 'done';
        stepStates[2] = 'done';
        stepStates[3] = 'done';
        break;
      case 'failed':
        // Find last active step and mark it red
        stepStates[0] = 'done';
        stepStates[1] = 'done';
        stepStates[2] = 'error';
        break;
      case 'plan_rejected':
        stepStates[0] = 'done';
        stepStates[1] = 'error';
        break;
      default:
        // Unknown phase — treat as pending
        break;
    }

    var html = '<div class="phase-stepper">';
    for (var i = 0; i < steps.length; i++) {
      if (i > 0) {
        // Connector line: done if the step after it is done or active
        var lineClass = 'phase-step-line';
        if (stepStates[i] === 'done' || stepStates[i] === 'active' || stepStates[i] === 'error') {
          lineClass += ' done';
        }
        html += '<div class="' + lineClass + '"></div>';
      }
      var dotClass = 'phase-step-dot';
      var stepClass = 'phase-step';
      if (stepStates[i] === 'done') {
        dotClass += ' done';
        stepClass += ' is-done';
      } else if (stepStates[i] === 'active') {
        dotClass += ' active';
        stepClass += ' is-active';
      } else if (stepStates[i] === 'error') {
        dotClass += ' error';
        stepClass += ' is-error';
      }
      html += '<div class="' + stepClass + '">';
      html += '<div class="' + dotClass + '"></div>';
      html += '<span class="phase-step-label">' + steps[i].label + '</span>';
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderAgent(agent, runPhase, isHistoric) {
    let html = `<div class="agent-card">`;

    // Header row
    html += '<div class="agent-card-header">';
    html += `<span class="agent-name">${escapeHtml(agent.name)}</span>`;
    html += `<span class="agent-id">${escapeHtml(agent.agentId)}</span>`;
    if (!isHistoric && (agent.phase === 'planning' || agent.phase === 'executing' || agent.phase === 'waiting_input')) {
      html += `<button class="btn btn-danger-filled btn-sm" onclick="window.__stopAgent('${escapeAttr(agent.agentId)}')">Stop</button>`;
    }
    html += '</div>';

    // Phase stepper
    html += renderPhaseProgress(agent.phase);

    // Meta badges
    html += '<div class="agent-meta">';
    html += `<span class="badge badge-phase badge-${agent.phase}">${formatPhase(agent.phase)}</span>`;
    if (agent.model) {
      // Show a short model name (e.g., "claude-sonnet-4-6" → "sonnet 4.6")
      var shortModel = agent.model.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2');
      html += `<span class="badge badge-model">${escapeHtml(shortModel)}</span>`;
    }
    if (agent.useTeam) {
      html += '<span class="badge badge-team">/team</span>';
    }
    if (agent.isMergeAgent) {
      html += '<span class="badge badge-merge">merge</span>';
    }
    html += '</div>';

    // Cost display — plan, execute (if > 0), total
    const planCost = agent.planCostUsd > 0 ? formatCost(agent.planCostUsd) : '--';
    const totalCostUsd = (agent.planCostUsd || 0) + (agent.executeCostUsd || 0);

    html += '<div class="agent-cost-row">';
    html += `<span class="cost-item">Plan: <span class="cost-value">${planCost}</span></span>`;
    if (agent.executeCostUsd > 0) {
      html += '<span class="cost-sep">|</span>';
      html += `<span class="cost-item">Execute: <span class="cost-value">${formatCost(agent.executeCostUsd)}</span></span>`;
    }
    if (totalCostUsd > 0) {
      html += '<span class="cost-sep">|</span>';
      html += `<span class="cost-item">Total: <span class="cost-total">${formatCost(totalCostUsd)}</span></span>`;
    }
    html += '</div>';

    // Time elapsed
    html += '<div class="agent-time">';
    if (agent.startedAt && agent.completedAt) {
      const duration = agent.completedAt - agent.startedAt;
      html += `Time: <span class="time-value">${formatDuration(duration)}</span>`;
    } else if (agent.startedAt) {
      const elapsed = Date.now() - agent.startedAt;
      html += `Time: <span class="time-value time-live" data-started-at="${agent.startedAt}">${formatDuration(elapsed)}</span>`;
    } else {
      html += 'Time: <span class="time-value">&mdash;</span>';
    }
    html += '</div>';

    // Error
    if (agent.error) {
      html += `<div class="agent-error">${escapeHtml(agent.error)}</div>`;
    }

    // Plan text
    if (agent.planText) {
      html += '<div class="agent-plan">';
      html += '<details>';
      html += '<summary>View plan (inline)</summary>';
      html += `<div class="plan-rendered">${renderMarkdown(agent.planText)}</div>`;
      html += '</details>';
      html += '</div>';
    }

    // Actions row — approve/reject + expand plan on the same line
    if (!isHistoric && agent.phase === 'plan_ready' && runPhase === 'reviewing') {
      html += '<div class="agent-actions">';
      html += `<button class="btn btn-success btn-sm" onclick="window.__approveAgent('${escapeAttr(agent.agentId)}')">Approve</button>`;
      html += `<button class="btn btn-danger btn-sm" onclick="window.__rejectAgent('${escapeAttr(agent.agentId)}')">Reject</button>`;
      if (agent.planText) {
        html += `<button class="btn btn-outline btn-sm" onclick="window.__expandPlan('${escapeAttr(agent.agentId)}', '${escapeAttr(agent.name)}')">Expand Plan</button>`;
      }
      html += '</div>';
    } else if (agent.planText) {
      html += '<div class="agent-actions">';
      html += `<button class="btn btn-outline btn-sm" onclick="window.__expandPlan('${escapeAttr(agent.agentId)}', '${escapeAttr(agent.name)}')">Expand Plan</button>`;
      html += '</div>';
    }

    // Pending question UI
    if (!isHistoric && agent.pendingQuestion && agent.phase === 'waiting_input') {
      var safeId = escapeAttr(agent.agentId);
      html += '<div class="agent-question">';
      html += '<div class="question-header">Claude is asking:</div>';
      for (var qi = 0; qi < agent.pendingQuestion.questions.length; qi++) {
        var q = agent.pendingQuestion.questions[qi];
        html += '<div class="question-text">' + escapeHtml(q.question) + '</div>';
        html += '<div class="question-options">';
        for (var oi = 0; oi < q.options.length; oi++) {
          var opt = q.options[oi];
          var isRec = q.recommended && opt.label === q.recommended;
          html += '<button class="btn btn-sm ' + (isRec ? 'btn-primary' : 'btn-outline') + '" '
            + 'onclick="window.__selectOption(\'' + safeId + '\', \'' + escapeAttr(q.question) + '\', \'' + escapeAttr(opt.label) + '\')">'
            + escapeHtml(opt.label)
            + (isRec ? ' *' : '')
            + '</button>';
        }
        html += '</div>';
        html += '<div class="question-free">';
        html += '<input type="text" class="message-input" placeholder="Or type a custom answer..." id="q-input-' + safeId + '" '
          + 'onkeydown="if(event.key===\'Enter\') window.__answerQuestion(\'' + safeId + '\', \'' + escapeAttr(q.question) + '\')">';
        html += '<button class="btn btn-primary btn-sm" onclick="window.__answerQuestion(\'' + safeId + '\', \'' + escapeAttr(q.question) + '\')">Send</button>';
        html += '</div>';
      }
      html += '</div>';
    }

    // Message input (only for executing agents on live runs)
    if (!isHistoric && agent.phase === 'executing') {
      var safeId2 = escapeAttr(agent.agentId);
      html += '<div class="agent-message">';
      html += `<input type="text" class="message-input" placeholder="Send message to agent..." id="msg-input-${safeId2}" onkeydown="if(event.key==='Enter') window.__sendMessage('${safeId2}')">`;
      html += `<button class="btn btn-primary btn-sm" id="msg-btn-${safeId2}" onclick="window.__sendMessage('${safeId2}')">Send</button>`;
      html += '</div>';
      html += `<div id="msg-feedback-${safeId2}"></div>`;
    }

    html += '</div>';
    return html;
  }

  function renderPauseBanner(run) {
    let html = '<div class="pause-banner">';
    html += '<h3>Run Paused</h3>';
    html += `<p>${escapeHtml(run.pause.description)}</p>`;
    if (run.pause.userInput === null) {
      html += '<div class="pause-input-group">';
      html += `<input type="text" id="pause-input-${run.runNumber}" placeholder="Enter your decision..." onkeydown="if(event.key==='Enter')window.__submitPause(${run.runNumber})" />`;
      html += `<button class="btn btn-primary btn-sm" onclick="window.__submitPause(${run.runNumber})">Submit</button>`;
      html += '</div>';
    } else {
      html += `<p style="color: var(--accent-green);">Response: ${escapeHtml(run.pause.userInput)}</p>`;
    }
    html += '</div>';
    return html;
  }

  // ---- Actions ----

  window.__selectRun = function (runNumber) {
    selectedRunNumber = runNumber;
    // Clear history view when switching to a live run
    if (selectedHistoryId) {
      selectedHistoryId = null;
      if (reposData && reposData.activeRepoId) {
        renderHistory(reposData.activeRepoId);
      }
    }
    onStateLoaded();
  };

  window.__approveAgent = async function (agentId) {
    try {
      await fetch(`/api/agents/${encodeURIComponent(agentId)}/approve`, {
        method: 'POST',
      });
    } catch (err) {
      console.error('Failed to approve agent:', err);
    }
  };

  window.__rejectAgent = async function (agentId) {
    const feedback = prompt('Rejection feedback (optional):');
    if (feedback === null) return; // cancelled
    try {
      await fetch(`/api/agents/${encodeURIComponent(agentId)}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feedback: feedback || undefined }),
      });
    } catch (err) {
      console.error('Failed to reject agent:', err);
    }
  };

  window.__approveRun = async function (runNumber) {
    try {
      await fetch(`/api/runs/${runNumber}/approve`, {
        method: 'POST',
      });
    } catch (err) {
      console.error('Failed to approve run:', err);
    }
  };

  window.__submitPause = async function (runNumber) {
    const input = document.getElementById(`pause-input-${runNumber}`);
    if (!input) return;
    const value = input.value.trim();
    if (!value) return;
    try {
      await fetch(`/api/pause/${runNumber}/continue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: value }),
      });
    } catch (err) {
      console.error('Failed to submit pause input:', err);
    }
  };

  // ---- Agent Control Actions ----

  window.__stopAgent = async function (agentId) {
    if (!confirm('Stop agent ' + agentId + '?')) return;
    try {
      await fetch('/api/agents/' + encodeURIComponent(agentId) + '/stop', {
        method: 'POST',
      });
      await fetchState();
    } catch (err) {
      console.error('Failed to stop agent:', err);
    }
  };

  window.__stopAll = async function () {
    if (!confirm('Stop ALL running agents?')) return;
    try {
      await fetch('/api/stop-all', {
        method: 'POST',
      });
      await fetchState();
    } catch (err) {
      console.error('Failed to stop all agents:', err);
    }
  };

  window.__sendMessage = async function (agentId) {
    var input = document.getElementById('msg-input-' + agentId);
    var btn = document.getElementById('msg-btn-' + agentId);
    var feedbackEl = document.getElementById('msg-feedback-' + agentId);
    if (!input) return;
    var message = input.value.trim();
    if (!message) return;

    // Disable button to prevent double-sends
    if (btn) btn.disabled = true;

    try {
      var res = await fetch('/api/agents/' + encodeURIComponent(agentId) + '/message', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message: message }),
      });
      // Clear input and show feedback on success
      if (res.ok) {
        input.value = '';
        if (feedbackEl) {
          feedbackEl.innerHTML = '<span class="message-sent">Sent!</span>';
        }
      } else {
        console.error('Failed to send message:', res.status);
      }
    } catch (err) {
      console.error('Failed to send message:', err);
    } finally {
      // Re-enable button after a short delay
      if (btn) {
        setTimeout(function () { btn.disabled = false; }, 500);
      }
    }
  };

  // ---- Repos ----

  async function fetchRepos() {
    try {
      const res = await fetch('/api/repos');
      if (!res.ok) {
        console.warn('Repos endpoint returned', res.status);
        return;
      }
      reposData = await res.json();
      renderRepoNav();

      // Auto-fetch history for the active repo
      if (reposData.activeRepoId) {
        fetchHistory(reposData.activeRepoId);
      }
    } catch (err) {
      console.warn('Failed to fetch repos:', err);
    }
  }

  function renderRepoNav() {
    if (!reposData || !reposData.repos || reposData.repos.length === 0) {
      $repoNav.innerHTML = '<div class="sidebar-empty">No projects</div>';
      return;
    }

    let html = '';
    for (const repo of reposData.repos) {
      const isActive = repo.id === reposData.activeRepoId;
      const activeClass = isActive ? ' active' : '';
      const dotClass = isActive ? 'active-dot' : 'inactive-dot';
      html += `
        <div class="repo-item${activeClass}" onclick="window.__activateRepo('${escapeAttr(repo.id)}')">
          <span class="repo-dot ${dotClass}"></span>
          <span class="repo-name">${escapeHtml(repo.name)}</span>
          <button class="repo-remove" onclick="event.stopPropagation(); window.__removeRepo('${escapeAttr(repo.id)}')" title="Remove project">&times;</button>
        </div>`;
    }
    $repoNav.innerHTML = html;
  }

  window.__activateRepo = async function (id) {
    try {
      await fetch('/api/repos/' + encodeURIComponent(id) + '/activate', {
        method: 'POST',
      });
      await fetchRepos();
    } catch (err) {
      console.error('Failed to activate repo:', err);
    }
  };

  window.__showAddRepo = function () {
    const name = prompt('Project name:');
    if (!name) return;
    const path = prompt('Project path (absolute):');
    if (!path) return;
    addRepo(name.trim(), path.trim());
  };

  async function addRepo(name, path) {
    try {
      await fetch('/api/repos', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: name, path: path }),
      });
      await fetchRepos();
    } catch (err) {
      console.error('Failed to add repo:', err);
    }
  }

  window.__removeRepo = async function (id) {
    if (!confirm('Remove this project from the dashboard?')) return;
    try {
      await fetch('/api/repos/' + encodeURIComponent(id), {
        method: 'DELETE',
      });
      await fetchRepos();
    } catch (err) {
      console.error('Failed to remove repo:', err);
    }
  };

  // ---- History ----

  async function fetchHistory(repoId) {
    try {
      const res = await fetch('/api/repos/' + encodeURIComponent(repoId) + '/history');
      if (!res.ok) {
        console.warn('History endpoint returned', res.status);
        historyData = [];
        renderHistory(repoId);
        return;
      }
      historyData = await res.json();
      renderHistory(repoId);
    } catch (err) {
      console.warn('Failed to fetch history:', err);
      historyData = [];
      renderHistory(repoId);
    }
  }

  function renderHistory(repoId) {
    if (!historyData || historyData.length === 0) {
      $historyNav.innerHTML = '<div class="sidebar-empty">No past runs</div>';
      return;
    }

    let html = '';
    for (const entry of historyData) {
      const viewingClass = entry.id === selectedHistoryId ? ' viewing' : '';
      const statusDot = getHistoryStatusDot(entry.status);
      const date = formatHistoryDate(entry.startedAt);
      const title = entry.title || 'Untitled run';
      const cost = typeof entry.totalCostUsd === 'number' ? formatCost(entry.totalCostUsd) : '--';
      const safeRepoId = escapeAttr(repoId || (reposData && reposData.activeRepoId) || '');
      html += `
        <div class="history-item${viewingClass}" onclick="window.__viewHistoricRun('${safeRepoId}', '${escapeAttr(entry.id)}')">
          <div class="history-item-left">
            <span class="dot ${statusDot}"></span>
            <div class="history-item-info">
              <span class="history-item-title">${escapeHtml(title)}</span>
              <span class="history-item-meta">${escapeHtml(date)}</span>
            </div>
          </div>
          <span class="history-item-cost">${cost}</span>
        </div>`;
    }
    $historyNav.innerHTML = html;
  }

  function getHistoryStatusDot(status) {
    if (status === 'completed') return 'completed';
    if (status === 'failed') return 'failed';
    if (status === 'in_progress') return 'executing';
    return 'pending';
  }

  function formatHistoryDate(timestamp) {
    if (!timestamp) return '';
    const d = new Date(timestamp);
    const month = d.toLocaleString('default', { month: 'short' });
    const day = d.getDate();
    const hours = d.getHours();
    const minutes = pad(d.getMinutes());
    return month + ' ' + day + ', ' + hours + ':' + minutes;
  }

  window.__viewHistoricRun = async function (repoId, runId) {
    try {
      const res = await fetch('/api/repos/' + encodeURIComponent(repoId) + '/history/' + encodeURIComponent(runId));
      if (!res.ok) {
        console.error('Failed to fetch historic run:', res.status);
        return;
      }
      const historicState = await res.json();
      selectedHistoryId = runId;

      // Re-render the history nav to show the "viewing" highlight
      renderHistory(repoId);

      // Render the historic run in the main area
      // The historic state may have a runs array or be a single run object
      if (historicState.runs && historicState.runs.length > 0) {
        renderRun(historicState.runs[0], true);
      } else if (historicState.runNumber !== undefined) {
        renderRun(historicState, true);
      } else {
        $main.innerHTML = '<div class="history-banner"><span>Viewing history</span><button onclick="window.__backToLive()">Back to live</button></div><div class="empty-state" style="height:auto;padding:40px 0;">No run data available</div>';
      }
    } catch (err) {
      console.error('Failed to load historic run:', err);
    }
  };

  window.__backToLive = function () {
    selectedHistoryId = null;
    // Re-render history to clear the viewing highlight
    if (reposData && reposData.activeRepoId) {
      renderHistory(reposData.activeRepoId);
    }
    // Re-render the current live state
    onStateLoaded();
  };

  // ---- Settings ----

  window.__toggleSettings = function () {
    settingsOpen = !settingsOpen;
    if (settingsOpen) {
      $settingsPanel.classList.add('open');
      $settingsOverlay.classList.add('open');
    } else {
      $settingsPanel.classList.remove('open');
      $settingsOverlay.classList.remove('open');
    }
  };

  async function fetchSettings() {
    try {
      const res = await fetch('/api/settings');
      if (!res.ok) {
        // Server may not support settings yet — silently ignore
        console.warn('Settings endpoint returned', res.status);
        return;
      }
      settingsData = await res.json();
      renderSettings(settingsData.settings, settingsData.locks);
      updateWarningBanner(settingsData.settings);
    } catch (err) {
      console.warn('Failed to fetch settings:', err);
    }
  }

  function renderSettings(settings, locks) {
    if (!settings) return;

    locks = locks || {};
    let html = '';

    // ---- Budget Cap ----
    const budgetEnabled = settings.budgetCap && settings.budgetCap.enabled;
    const budgetAmount = (settings.budgetCap && settings.budgetCap.amount) || '';
    const budgetLocked = locks.budgetCap === true;

    html += '<div class="toggle-row toggle-row-expanded">';
    html += '<div class="toggle-row-top">';
    html += '<div class="toggle-label">';
    html += '<span>Budget Cap</span>';
    if (budgetLocked) {
      html += '<small>Set via CLI <span class="lock-icon" title="Locked — set via CLI">&#128274;</span></small>';
    } else {
      html += '<small>Limit total spend for this session</small>';
    }
    html += '</div>';
    html += '<div class="toggle-right">';
    html += '<button class="toggle-switch' + (budgetEnabled ? ' active' : '') + (budgetLocked ? ' locked' : '') + '" '
      + 'onclick="window.__toggleBudgetCap()" '
      + (budgetLocked ? 'disabled' : '')
      + ' aria-label="Toggle budget cap"></button>';
    html += '</div>';
    html += '</div>';

    // Budget amount input (visible when enabled)
    if (budgetEnabled) {
      html += '<div class="budget-sub">';
      html += '<div class="budget-input-group">';
      html += '<label>$</label>';
      html += '<input type="number" class="budget-input" id="budget-amount" '
        + 'value="' + escapeAttr(String(budgetAmount)) + '" '
        + 'min="0" step="0.01" placeholder="0.00" '
        + (budgetLocked ? 'disabled' : '')
        + ' onchange="window.__updateBudgetAmount(this.value)" />';
      html += '</div>';
      html += '</div>';
    }

    html += '</div>';

    // ---- Auto-Approve Plans ----
    const autoApprove = settings.autoApprovePlans === true;
    const autoApproveLocked = locks.autoApprovePlans === true;

    html += '<div class="toggle-row">';
    html += '<div class="toggle-label">';
    html += '<span>Auto-Approve Plans</span>';
    if (autoApproveLocked) {
      html += '<small>Set via CLI <span class="lock-icon" title="Locked — set via CLI">&#128274;</span></small>';
    } else {
      html += '<small>Plans will execute without manual review</small>';
    }
    html += '</div>';
    html += '<div class="toggle-right">';
    html += '<button class="toggle-switch' + (autoApprove ? ' active' : '') + (autoApproveLocked ? ' locked' : '') + '" '
      + 'onclick="window.__toggleAutoApprove()" '
      + (autoApproveLocked ? 'disabled' : '')
      + ' aria-label="Toggle auto-approve plans"></button>';
    html += '</div>';
    html += '</div>';

    // ---- Auto-Continue Pauses ----
    const autoContinue = settings.autoContinuePauses === true;
    const autoContinueLocked = locks.autoContinuePauses === true;

    html += '<div class="toggle-row">';
    html += '<div class="toggle-label">';
    html += '<span>Auto-Continue Pauses</span>';
    if (autoContinueLocked) {
      html += '<small>Set via CLI <span class="lock-icon" title="Locked — set via CLI">&#128274;</span></small>';
    } else {
      html += '<small>Automatically resume when agents pause</small>';
    }
    html += '<small style="color:var(--text-muted);margin-top:2px;">Decision pauses (requiring your input) will still block even when enabled.</small>';
    html += '</div>';
    html += '<div class="toggle-right">';
    html += '<button class="toggle-switch' + (autoContinue ? ' active' : '') + (autoContinueLocked ? ' locked' : '') + '" '
      + 'onclick="window.__toggleAutoContinue()" '
      + (autoContinueLocked ? 'disabled' : '')
      + ' aria-label="Toggle auto-continue pauses"></button>';
    html += '</div>';
    html += '</div>';

    // Auto-select recommended toggle
    var autoSelect = settings.autoSelectRecommended === true;
    html += '<div class="toggle-row">';
    html += '<div class="toggle-label">';
    html += '<span>Auto-Select Recommended</span>';
    html += '<small>When Claude asks a question, auto-pick the recommended option</small>';
    html += '</div>';
    html += '<div class="toggle-right">';
    html += '<button class="toggle-switch' + (autoSelect ? ' active' : '') + '" '
      + 'onclick="window.__toggleAutoSelect()"'
      + ' aria-label="Toggle auto-select recommended"></button>';
    html += '</div>';
    html += '</div>';

    $settingsBody.innerHTML = html;
  }

  function updateWarningBanner(settings) {
    if (!settings) return;
    if (settings.autoApprovePlans === true) {
      $warningBanner.style.display = '';
    } else {
      $warningBanner.style.display = 'none';
    }
  }

  async function updateSetting(key, value) {
    try {
      const body = {};
      body[key] = value;
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        console.error('Failed to update setting:', res.status);
        return false;
      }
      // Re-fetch settings to confirm the update
      await fetchSettings();
      return true;
    } catch (err) {
      console.error('Failed to update setting:', err);
      return false;
    }
  }

  // ---- Settings toggle handlers ----

  window.__toggleBudgetCap = async function () {
    if (!settingsData) return;
    const current = settingsData.settings.budgetCap || { enabled: false, amount: 0 };
    const newEnabled = !current.enabled;
    await updateSetting('budgetCap', {
      enabled: newEnabled,
      amount: current.amount || 0,
    });
  };

  window.__updateBudgetAmount = async function (value) {
    if (!settingsData) return;
    const amount = parseFloat(value) || 0;
    await updateSetting('budgetCap', {
      enabled: true,
      amount: amount,
    });
  };

  window.__toggleAutoApprove = async function () {
    if (!settingsData) return;
    const current = settingsData.settings.autoApprovePlans === true;
    const newValue = !current;

    if (newValue) {
      const confirmed = confirm(
        'Plans will be approved without review. Agents run with full permissions. Continue?'
      );
      if (!confirmed) return;
    }

    await updateSetting('autoApprovePlans', newValue);
  };

  window.__toggleAutoContinue = async function () {
    if (!settingsData) return;
    const current = settingsData.settings.autoContinuePauses === true;
    await updateSetting('autoContinuePauses', !current);
  };

  window.__toggleAutoSelect = async function () {
    if (!settingsData) return;
    var current = settingsData.settings.autoSelectRecommended === true;
    await updateSetting('autoSelectRecommended', !current);
  };

  window.__answerQuestion = async function (agentId, questionText) {
    var input = document.getElementById('q-input-' + agentId);
    if (!input) return;
    var answer = input.value.trim();
    if (!answer) return;
    var answers = {};
    answers[questionText] = answer;
    try {
      await fetch('/api/agents/' + encodeURIComponent(agentId) + '/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers: answers }),
      });
      fetchState();
    } catch (err) {
      console.error('Failed to answer question:', err);
    }
  };

  window.__selectOption = async function (agentId, questionText, optionLabel) {
    var answers = {};
    answers[questionText] = optionLabel;
    try {
      await fetch('/api/agents/' + encodeURIComponent(agentId) + '/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers: answers }),
      });
      fetchState();
    } catch (err) {
      console.error('Failed to select option:', err);
    }
  };

  // ---- Elapsed Timer ----

  function startElapsedTimer() {
    elapsedTimer = setInterval(updateElapsed, 1000);
  }

  function updateElapsed() {
    if (!state) return;
    const end = state.completedAt || Date.now();
    const elapsed = end - state.startedAt;
    $headerElapsed.textContent = formatDuration(elapsed);

    // Update live agent time elements in-place (no full re-render)
    var liveTimers = document.querySelectorAll('.time-live[data-started-at]');
    for (var i = 0; i < liveTimers.length; i++) {
      var startedAt = parseInt(liveTimers[i].getAttribute('data-started-at'), 10);
      if (startedAt) {
        liveTimers[i].textContent = formatDuration(Date.now() - startedAt);
      }
    }
  }

  // ---- Keyboard Shortcuts ----

  document.addEventListener('keydown', function (e) {
    // Ignore if focus is in an input, textarea, or contenteditable
    var tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) {
      return;
    }

    // Escape: close settings panel if open
    if (e.key === 'Escape') {
      if (settingsOpen) {
        window.__toggleSettings();
      }
      return;
    }

    // 'a' key: approve all agents in current run if in reviewing phase
    if (e.key === 'a' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!state || selectedHistoryId) return;
      var run = state.runs.find(function (r) { return r.runNumber === selectedRunNumber; });
      if (run && run.phase === 'reviewing') {
        window.__approveRun(run.runNumber);
      }
      return;
    }
  });

  // ---- Formatting Helpers ----

  function formatCost(usd) {
    return '$' + usd.toFixed(2);
  }

  function formatDuration(ms) {
    if (ms < 0) ms = 0;
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) {
      return `${hours}:${pad(minutes)}:${pad(seconds)}`;
    }
    return `${minutes}:${pad(seconds)}`;
  }

  function pad(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatPhase(phase) {
    return phase.replace(/_/g, ' ');
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;');
  }

  function escapeAttr(str) {
    return escapeHtml(str);
  }

  // ---- Markdown rendering ----

  function renderMarkdown(text) {
    if (!text) return '';
    if (typeof marked !== 'undefined' && marked.parse) {
      try {
        return marked.parse(text);
      } catch {
        return '<pre>' + escapeHtml(text) + '</pre>';
      }
    }
    return '<pre>' + escapeHtml(text) + '</pre>';
  }

  // ---- Plan modal ----

  var planTexts = {}; // agentId -> planText (stored for modal access)

  window.__expandPlan = function (agentId, agentName) {
    var text = planTexts[agentId];
    if (!text && state) {
      for (var i = 0; i < state.runs.length; i++) {
        var r = state.runs[i];
        for (var j = 0; j < r.agents.length; j++) {
          if (r.agents[j].agentId === agentId) {
            text = r.agents[j].planText;
          }
        }
        if (r.mergeAgent && r.mergeAgent.agentId === agentId) {
          text = r.mergeAgent.planText;
        }
      }
    }
    if (!text) return;

    var $overlay = document.getElementById('plan-modal-overlay');
    var $title = document.getElementById('plan-modal-title');
    var $body = document.getElementById('plan-modal-body');

    $title.textContent = 'Agent ' + agentId + ': ' + agentName;
    $body.innerHTML = renderMarkdown(text);
    $overlay.classList.add('open');
    document.body.style.overflow = 'hidden';
  };

  window.__closePlanModal = function () {
    var $overlay = document.getElementById('plan-modal-overlay');
    $overlay.classList.remove('open');
    document.body.style.overflow = '';
  };

  // Close modal on Escape
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      var $overlay = document.getElementById('plan-modal-overlay');
      if ($overlay && $overlay.classList.contains('open')) {
        window.__closePlanModal();
        e.stopPropagation();
      }
    }
  });

})();
