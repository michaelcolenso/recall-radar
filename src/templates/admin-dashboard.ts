function statLabel(k: string): string {
  const labels: Record<string, string> = {
    makes: "Makes",
    models: "Models",
    vehicleYears: "Vehicle Years",
    recalls: "Recalls",
    enrichment: "Enriched",
  };
  return labels[k] ?? k;
}

const ADMIN_CSS = `
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f1f5f9; min-height: 100vh; }
  a { color: #60a5fa; text-decoration: none; }
  a:hover { color: #93c5fd; }
  button { font: inherit; cursor: pointer; background: none; border: none; color: inherit; }
  .hidden { display: none !important; }
  .nav { background: #1e293b; border-bottom: 1px solid #334155; padding: 0.75rem 1rem; }
  .nav-inner, .main { max-width: 64rem; margin: 0 auto; }
  .nav-inner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; }
  .brand { display: flex; align-items: center; gap: 0.75rem; font-weight: 600; }
  .sep { color: #64748b; }
  .token-wrap { display: flex; align-items: center; gap: 0.5rem; }
  .input, select { background: #334155; color: #f1f5f9; border: 1px solid #475569; border-radius: 0.375rem; padding: 0.5rem 0.75rem; font-size: 0.875rem; width: 100%; }
  .token-input { width: 13rem; padding: 0.375rem 0.75rem; }
  .input:focus, select:focus { outline: none; border-color: #3b82f6; }
  .main { padding: 2rem 1rem; display: flex; flex-direction: column; gap: 2rem; }
  .sec-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 1rem; }
  .sec-head h2 { margin: 0; font-size: 1.125rem; font-weight: 600; }
  .grid-5 { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.75rem; }
  .grid-4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0.75rem; }
  .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 1.5rem; }
  .grid-2-tight { display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 0.5rem; padding: 1rem 1.25rem; }
  .stat-val { font-size: 1.5rem; font-weight: 700; color: #ffffff; }
  .stat-val-sm { font-size: 1.125rem; font-weight: 700; color: #ffffff; word-break: break-word; }
  .stat-lbl { font-size: 0.75rem; color: #94a3b8; margin-top: 0.25rem; }
  .form-stack { display: flex; flex-direction: column; gap: 0.75rem; }
  .field-lbl { display: block; font-size: 0.75rem; color: #94a3b8; margin-bottom: 0.25rem; }
  .muted { color: #64748b; }
  .btn-primary, .btn-emerald { width: 100%; border-radius: 0.375rem; padding: 0.5rem 1rem; font-size: 0.875rem; font-weight: 500; color: #ffffff; }
  .btn-primary { background: #2563eb; }
  .btn-primary:hover { background: #3b82f6; }
  .btn-emerald { background: #059669; }
  .btn-emerald:hover { background: #10b981; }
  .link-btn { font-size: 0.875rem; color: #60a5fa; }
  .link-btn:hover { color: #93c5fd; }
  .link-btn-muted { font-size: 0.875rem; color: #94a3b8; }
  .err { color: #f87171; font-size: 0.875rem; margin-top: 0.5rem; }
  .ok-box { background: rgba(51,65,85,0.5); border-radius: 0.375rem; padding: 0.75rem; font-size: 0.75rem; margin-top: 0.75rem; }
  .ok-title { color: #34d399; font-weight: 600; margin: 0 0 0.25rem; }
  .mono { font-family: ui-monospace, monospace; word-break: break-all; }
  .table-wrap { background: #1e293b; border: 1px solid #334155; border-radius: 0.5rem; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
  thead { background: rgba(51,65,85,0.5); color: #94a3b8; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; }
  th, td { padding: 0.75rem 1rem; text-align: left; border-top: 1px solid #334155; }
  thead th { border-top: none; }
  .badge { display: inline-block; padding: 0.125rem 0.5rem; border-radius: 0.25rem; font-size: 0.75rem; font-weight: 500; }
  .b-blue { background: #1e3a8a; color: #93c5fd; }
  .b-green { background: #064e3b; color: #6ee7b7; }
  .b-yellow { background: #713f12; color: #fde047; }
  .b-orange { background: #7c2d12; color: #fdba74; }
  .b-red { background: #7f1d1d; color: #fca5a5; }
  .b-slate { background: #334155; color: #cbd5e1; }
  pre { margin: 0.5rem 0 0; white-space: pre-wrap; color: #cbd5e1; font-size: 0.75rem; }
`;

export function adminDashboard(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Recalled Rides Admin</title>
  <meta name="robots" content="noindex,nofollow"/>
  <style>${ADMIN_CSS}</style>
</head>
<body>

<nav class="nav">
  <div class="nav-inner">
    <div class="brand">
      <a href="/">← Site</a>
      <span class="sep">/</span>
      <span>Recalled Rides Admin</span>
    </div>
    <div class="token-wrap">
      <input
        id="token-input"
        type="password"
        placeholder="Admin token"
        class="input token-input"
        aria-label="Admin token"
      />
      <span id="token-status" class="stat-lbl"></span>
    </div>
  </div>
</nav>

<main class="main">

  <section>
    <div class="sec-head">
      <h2>Database Stats</h2>
      <button id="refresh-btn" class="link-btn">Refresh</button>
    </div>
    <div id="stats-grid" class="grid-5">
      ${['makes','models','vehicleYears','recalls','enrichment'].map(k => `
      <div class="card">
        <div id="stat-${k}" class="stat-val">—</div>
        <div class="stat-lbl">${statLabel(k)}</div>
      </div>`).join('')}
    </div>
    <p id="stats-error" class="err hidden"></p>
  </section>

  <section>
    <div class="sec-head">
      <h2>Enrichment Quality</h2>
      <button id="enrich-stats-btn" class="link-btn">Load</button>
    </div>
    <div class="grid-4" id="enrich-stats-grid">
      <div class="card">
        <div id="enrich-cov" class="stat-val">—</div>
        <div class="stat-lbl">Coverage</div>
      </div>
      <div class="card">
        <div id="enrich-avg" class="stat-val">—</div>
        <div class="stat-lbl">Avg Quality</div>
      </div>
      <div class="card">
        <div id="enrich-model" class="stat-val-sm">—</div>
        <div class="stat-lbl">Primary Model</div>
      </div>
      <div class="card">
        <div id="enrich-fail" class="stat-val">—</div>
        <div class="stat-lbl">Pending Failures</div>
      </div>
    </div>
    <p id="enrich-stats-error" class="err hidden"></p>
  </section>

  <section class="grid-2">
    <div class="card">
      <h2 style="margin:0 0 1rem;font-size:1rem;">Trigger Ingestion</h2>
      <form id="ingest-form" class="form-stack">
        <div>
          <label class="field-lbl">Mode</label>
          <select name="mode">
            <option value="backfill">backfill — full history 2015→present</option>
            <option value="delta">delta — only stale records</option>
            <option value="full">full — all popular makes (recent years)</option>
            <option value="single-make">single-make</option>
            <option value="makes-only">makes-only</option>
          </select>
        </div>
        <div>
          <label class="field-lbl">Target Make <span class="muted">(optional, for single-make)</span></label>
          <input name="targetMake" type="text" placeholder="e.g. Toyota" class="input"/>
        </div>
        <div class="grid-2-tight">
          <div>
            <label class="field-lbl">Year Start</label>
            <input name="yearStart" type="number" placeholder="2015" class="input"/>
          </div>
          <div>
            <label class="field-lbl">Year End</label>
            <input name="yearEnd" type="number" placeholder="2026" class="input"/>
          </div>
        </div>
        <div>
          <label class="field-lbl">Delta Threshold <span class="muted">(hours, for delta mode — default 144)</span></label>
          <input name="deltaThresholdHours" type="number" placeholder="144" class="input"/>
        </div>
        <button type="submit" class="btn-primary">Run Ingestion</button>
      </form>
      <div id="ingest-result" class="hidden"></div>
    </div>

    <div class="card">
      <h2 style="margin:0 0 1rem;font-size:1rem;">Trigger Enrichment</h2>
      <form id="enrich-form" class="form-stack">
        <div>
          <label class="field-lbl">Batch Size</label>
          <input name="batchSize" type="number" placeholder="8" value="8" class="input"/>
        </div>
        <div>
          <label class="field-lbl">Target Make <span class="muted">(optional)</span></label>
          <input name="targetMake" type="text" placeholder="e.g. Ford" class="input"/>
        </div>
        <div>
          <label class="field-lbl">Concurrency</label>
          <input name="concurrency" type="number" placeholder="3" value="3" class="input"/>
        </div>
        <button type="submit" class="btn-emerald">Run Enrichment</button>
      </form>
      <div id="enrich-result" class="hidden"></div>
    </div>
  </section>

  <section>
    <div class="sec-head">
      <h2>Monetization</h2>
      <button id="money-btn" class="link-btn">Load</button>
    </div>
    <div class="grid-4">
      <div class="card">
        <div id="money-clicks" class="stat-val">—</div>
        <div class="stat-lbl">Affiliate Clicks (30d)</div>
      </div>
      <div class="card">
        <div id="money-subs" class="stat-val">—</div>
        <div class="stat-lbl">Active Subscribers</div>
      </div>
      <div class="card">
        <div id="money-signups" class="stat-val">—</div>
        <div class="stat-lbl">Signups (7d)</div>
      </div>
      <div class="card">
        <div id="money-digest" class="stat-val-sm">—</div>
        <div class="stat-lbl">Last Digest</div>
      </div>
    </div>
    <div id="money-detail" class="stat-lbl"></div>
    <p id="money-error" class="err hidden"></p>
  </section>

  <section>
    <div class="sec-head">
      <h2>Recent Pipeline Runs</h2>
      <div style="display:flex;align-items:center;gap:0.5rem;">
        <button id="sync-btn" class="link-btn">Sync Status</button>
        <span class="sep">·</span>
        <button id="prune-btn" class="link-btn-muted">Prune Stale</button>
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Workflow ID</th>
            <th>Type</th>
            <th>Status</th>
            <th>Started</th>
            <th>Completed</th>
          </tr>
        </thead>
        <tbody id="runs-tbody">
          <tr><td colspan="5" style="text-align:center;" class="muted">Enter your admin token above to load pipeline runs.</td></tr>
        </tbody>
      </table>
    </div>
    <p id="runs-error" class="err hidden"></p>
  </section>

</main>

<script>
  const TOKEN_KEY = 'rr_admin_token';
  const tokenInput = document.getElementById('token-input');
  const tokenStatus = document.getElementById('token-status');

  function getToken() {
    return localStorage.getItem(TOKEN_KEY) || '';
  }

  function headers() {
    return { 'Authorization': 'Bearer ' + getToken(), 'Content-Type': 'application/json' };
  }

  tokenInput.value = getToken();
  tokenInput.addEventListener('change', () => {
    localStorage.setItem(TOKEN_KEY, tokenInput.value.trim());
    tokenStatus.textContent = 'Saved';
    setTimeout(() => { tokenStatus.textContent = ''; }, 1500);
    loadAll();
  });

  async function loadStats() {
    const err = document.getElementById('stats-error');
    err.classList.add('hidden');
    if (!getToken()) { showStatsError('Enter your admin token above.'); return; }
    try {
      const r = await fetch('/api/admin/stats', { headers: headers() });
      if (r.status === 401) { showStatsError('Unauthorized — check your token.'); return; }
      if (!r.ok) { showStatsError('Error ' + r.status); return; }
      const d = await r.json();
      document.getElementById('stat-makes').textContent = fmt(d.makes);
      document.getElementById('stat-models').textContent = fmt(d.models);
      document.getElementById('stat-vehicleYears').textContent = fmt(d.vehicleYears);
      document.getElementById('stat-recalls').textContent = fmt(d.recalls);
      document.getElementById('stat-enrichment').textContent = (d.enrichmentCoverage ?? 0) + '%';
    } catch {
      showStatsError('Network error');
    }
  }

  function showStatsError(msg) {
    const err = document.getElementById('stats-error');
    err.textContent = msg;
    err.classList.remove('hidden');
  }

  async function loadRuns() {
    const tbody = document.getElementById('runs-tbody');
    const err = document.getElementById('runs-error');
    err.classList.add('hidden');
    if (!getToken()) return;
    try {
      const r = await fetch('/api/admin/status', { headers: headers() });
      if (r.status === 401) { tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;" class="err">Unauthorized</td></tr>'; return; }
      if (!r.ok) { tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;" class="muted">Error ' + r.status + '</td></tr>'; return; }
      const d = await r.json();
      const runs = d.recentRuns || [];
      if (!runs.length) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;" class="muted">No runs yet</td></tr>';
        return;
      }
      tbody.innerHTML = runs.map(run => \`
        <tr>
          <td class="mono" style="font-size:0.75rem;">\${escHtml(run.workflow_id || run.id || '—')}</td>
          <td>\${typeBadge(run.type)}</td>
          <td>\${statusBadge(run.status)}</td>
          <td class="muted" style="font-size:0.75rem;">\${fmtDate(run.started_at)}</td>
          <td class="muted" style="font-size:0.75rem;">\${run.completed_at ? fmtDate(run.completed_at) : '—'}</td>
        </tr>
      \`).join('');
    } catch {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;" class="muted">Network error</td></tr>';
    }
  }

  document.getElementById('ingest-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = { mode: fd.get('mode') };
    if (fd.get('targetMake')) body.targetMake = fd.get('targetMake');
    if (fd.get('yearStart')) body.yearStart = parseInt(fd.get('yearStart'));
    if (fd.get('yearEnd')) body.yearEnd = parseInt(fd.get('yearEnd'));
    if (fd.get('deltaThresholdHours')) body.deltaThresholdHours = parseInt(fd.get('deltaThresholdHours'));
    showResult('ingest', null, 'running');
    try {
      const r = await fetch('/api/admin/ingest', { method: 'POST', headers: headers(), body: JSON.stringify(body) });
      const d = await r.json();
      if (r.status === 401) { showResult('ingest', 'Unauthorized — check your token.', 'error'); return; }
      showResult('ingest', d, r.ok ? 'ok' : 'error');
      if (r.ok) loadRuns();
    } catch {
      showResult('ingest', 'Network error', 'error');
    }
  });

  document.getElementById('enrich-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = {};
    if (fd.get('batchSize')) body.batchSize = parseInt(fd.get('batchSize'));
    if (fd.get('targetMake')) body.targetMake = fd.get('targetMake');
    if (fd.get('concurrency')) body.concurrency = parseInt(fd.get('concurrency'));
    showResult('enrich', null, 'running');
    try {
      const r = await fetch('/api/admin/enrich', { method: 'POST', headers: headers(), body: JSON.stringify(body) });
      const d = await r.json();
      if (r.status === 401) { showResult('enrich', 'Unauthorized — check your token.', 'error'); return; }
      showResult('enrich', d, r.ok ? 'ok' : 'error');
      if (r.ok) loadRuns();
    } catch {
      showResult('enrich', 'Network error', 'error');
    }
  });

  function showResult(prefix, data, state) {
    const el = document.getElementById(prefix + '-result');
    el.classList.remove('hidden');
    if (state === 'running') {
      el.innerHTML = '<p class="stat-lbl">Starting…</p>';
    } else if (state === 'error') {
      const msg = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
      el.innerHTML = '<p class="err">' + escHtml(msg) + '</p>';
    } else {
      const wfId = data.workflowId || '';
      const type = prefix === 'ingest' ? 'ingest' : 'enrich';
      el.innerHTML = \`
        <div class="ok-box">
          <p class="ok-title">Workflow started</p>
          <p class="mono" style="margin:0 0 0.5rem;">\${escHtml(wfId)}</p>
          \${wfId ? \`<button type="button" class="link-btn" data-status-url="/api/admin/\${type}/\${encodeURIComponent(wfId)}">Check status →</button><pre class="hidden"></pre>\` : ''}
        </div>
      \`;
      const btn = el.querySelector('[data-status-url]');
      if (btn) {
        btn.addEventListener('click', async () => {
          const pre = el.querySelector('pre');
          pre.classList.remove('hidden');
          pre.textContent = 'Checking…';
          try {
            const resp = await fetch(btn.getAttribute('data-status-url'), { headers: headers() });
            pre.textContent = JSON.stringify(await resp.json(), null, 2);
          } catch {
            pre.textContent = 'Failed to fetch workflow status.';
          }
        });
      }
    }
  }

  function fmt(n) { return n == null ? '—' : Number(n).toLocaleString(); }
  function fmtDate(s) { if (!s) return '—'; try { return new Date(s).toLocaleString(); } catch { return s; } }
  function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

  function typeBadge(t) {
    const cls = t === 'ingestion' ? 'b-blue' : 'b-green';
    return \`<span class="badge \${cls}">\${escHtml(t || '—')}</span>\`;
  }

  function statusBadge(s) {
    const map = { started: 'b-yellow', completed: 'b-green', 'completed-with-errors': 'b-orange', failed: 'b-red' };
    const cls = map[s] || 'b-slate';
    return \`<span class="badge \${cls}">\${escHtml(s || '—')}</span>\`;
  }

  document.getElementById('sync-btn').addEventListener('click', async () => {
    const btn = document.getElementById('sync-btn');
    btn.textContent = 'Syncing…';
    try {
      const r = await fetch('/api/admin/sync', { method: 'POST', headers: headers() });
      const d = await r.json();
      btn.textContent = \`Synced \${d.synced} / Updated \${d.updated}\`;
    } catch {
      btn.textContent = 'Error';
    }
    setTimeout(() => { btn.textContent = 'Sync Status'; }, 2500);
    loadRuns();
  });

  document.getElementById('prune-btn').addEventListener('click', async () => {
    const btn = document.getElementById('prune-btn');
    btn.textContent = 'Pruning…';
    try {
      const r = await fetch('/api/admin/prune', { method: 'POST', headers: headers() });
      const d = await r.json();
      btn.textContent = \`Pruned \${d.pruned}\`;
    } catch {
      btn.textContent = 'Error';
    }
    setTimeout(() => { btn.textContent = 'Prune Stale'; }, 2500);
    loadRuns();
  });

  async function loadEnrichStats() {
    const err = document.getElementById('enrich-stats-error');
    err.classList.add('hidden');
    try {
      const r = await fetch('/api/admin/enrichment-stats', { headers: headers() });
      if (!r.ok) { err.textContent = 'Error ' + r.status; err.classList.remove('hidden'); return; }
      const d = await r.json();
      document.getElementById('enrich-cov').textContent = (d.coverage?.pct ?? '—') + '%';
      document.getElementById('enrich-avg').textContent = d.quality?.avg != null ? d.quality.avg + '/100' : '—';
      const primary = d.models?.[0];
      document.getElementById('enrich-model').textContent = primary ? primary.model + ' (' + fmt(primary.count) + ')' : '—';
      document.getElementById('enrich-fail').textContent = fmt(d.failures?.unresolved);
    } catch {
      err.textContent = 'Network error';
      err.classList.remove('hidden');
    }
  }
  document.getElementById('enrich-stats-btn').addEventListener('click', loadEnrichStats);

  async function loadMoneyStats() {
    const err = document.getElementById('money-error');
    err.classList.add('hidden');
    try {
      const [affR, alertsR] = await Promise.all([
        fetch('/api/admin/affiliate-stats', { headers: headers() }),
        fetch('/api/admin/alerts/stats', { headers: headers() }),
      ]);
      if (affR.status === 401 || alertsR.status === 401) { err.textContent = 'Unauthorized — check your token.'; err.classList.remove('hidden'); return; }
      const aff = affR.ok ? await affR.json() : null;
      const alerts = alertsR.ok ? await alertsR.json() : null;
      if (aff) {
        const total30 = (aff.byPartner || []).reduce((s, p) => s + p.clicks, 0);
        document.getElementById('money-clicks').textContent = fmt(total30);
      }
      if (alerts) {
        document.getElementById('money-subs').textContent = fmt(alerts.byStatus?.active ?? 0);
        document.getElementById('money-signups').textContent = fmt(alerts.signupsLast7d ?? 0);
        const run = (alerts.recentDigestRuns || [])[0];
        document.getElementById('money-digest').textContent = run ? run.status + ' · ' + fmt(run.emails_sent) + ' sent' : 'never run';
        const parts = [];
        if (aff && aff.byPartner) parts.push('Clicks by partner: ' + (aff.byPartner.map(p => p.partner + ' ' + p.clicks).join(', ') || 'none'));
        parts.push('Subs: ' + Object.entries(alerts.byStatus || {}).map(([k, v]) => k + ' ' + v).join(', '));
        parts.push('Complaint rate: ' + ((alerts.complaintRate ?? 0) * 100).toFixed(2) + '%');
        document.getElementById('money-detail').textContent = parts.join(' · ');
      }
    } catch {
      err.textContent = 'Network error';
      err.classList.remove('hidden');
    }
  }
  document.getElementById('money-btn').addEventListener('click', loadMoneyStats);

  document.getElementById('refresh-btn').addEventListener('click', loadAll);

  function loadAll() { loadStats(); loadRuns(); }
  if (getToken()) loadAll();
</script>
</body>
</html>`;
}
