export function getConfigPanelHtml(nonce: string, styles: string): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${styles} https:; script-src 'nonce-${nonce}'; style-src ${styles} 'unsafe-inline';" />
    <style>
      :root {
        color-scheme: light dark;
        font-family: "SF Pro Display", "Segoe UI", system-ui, sans-serif;
      }
      body { padding: 0.6rem 0.8rem; }
      form {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        width: 100%;
        max-width: 520px;
        margin: 0 auto;
      }
      label {
        display: block;
        margin-bottom: 0.25rem;
        font-size: 0.82rem;
        letter-spacing: 0.02em;
        color: var(--vscode-descriptionForeground);
      }
      input[type="text"],
      input[type="password"],
      input[type="number"],
      select {
        width: 100%;
        box-sizing: border-box;
        border-radius: 8px;
        border: 1px solid rgba(130, 130, 130, 0.25);
        background: color-mix(
          in srgb,
          var(--vscode-editor-background),
          var(--vscode-editor-foreground) 6%
        );
        padding: 0.55rem 0.7rem;
        color: var(--vscode-editor-foreground);
        font-size: 0.88rem;
        outline: none;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
      }
      input:focus,
      select:focus {
        border-color: var(--vscode-focusBorder, #4fc3f7);
        box-shadow: 0 0 0 1px var(--vscode-focusBorder, #4fc3f7);
      }
      button {
        width: 100%;
        padding: 0.45rem;
        border-radius: 6px;
        border: 1px solid var(--vscode-button-border, var(--vscode-button-background));
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        font-weight: 600;
        cursor: pointer;
      }
      .form-card {
        border: 1px solid rgba(130,130,130,0.25);
        border-radius: 12px;
        padding: 1rem;
        background: color-mix(
          in srgb,
          var(--vscode-editor-background),
          var(--vscode-editor-foreground) 4%
        );
      }
      .form-card h2 {
        margin: 0 0 0.8rem;
        font-size: 0.95rem;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--vscode-descriptionForeground);
      }
      .field-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 1rem;
      }
      .field-group.full {
        grid-column: 1 / -1;
      }
      .section {
        margin-bottom: 1.2rem;
        padding: 0.6rem;
        border: 1px solid rgba(130,130,130,0.2);
        border-radius: 8px;
      }
      .section h2 {
        margin: 0 0 0.6rem;
        font-size: 0.9rem;
        text-transform: uppercase;
        letter-spacing: 0.05em;
      }
      .tool-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.4rem;
      }
      .badge {
        font-size: 0.7rem;
        text-transform: uppercase;
        padding: 0.15rem 0.4rem;
        border-radius: 999px;
        border: 1px solid rgba(130,130,130,0.4);
      }
      .tool-content {
        display: flex;
        flex-direction: column;
        gap: 0.6rem;
      }
      .tool-placeholder {
        border: 1px dashed rgba(130,130,130,0.4);
        border-radius: 8px;
        padding: 0.8rem;
        background: rgba(130,130,130,0.05);
      }
      .tool-placeholder p {
        margin: 0.2rem 0;
        font-size: 0.85rem;
      }
      .agents-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 0.6rem;
      }
      .agent-card {
        border: 1px solid rgba(130,130,130,0.3);
        border-radius: 8px;
        padding: 0.5rem 0.6rem;
      }
      .agent-card h3 {
        margin: 0 0 0.3rem;
        font-size: 0.85rem;
      }
      .agent-card p {
        margin: 0;
        font-size: 0.78rem;
        opacity: 0.8;
      }
      .status {
        margin-top: 0.8rem;
        font-size: 0.8rem;
      }
    </style>
  </head>
  <body>
    <form id="config-form">
      <section class="form-card">
        <h2>Agent Pipeline Settings</h2>
        <div class="field-grid">
          <div class="field-group full">
            <label for="apiBase">API Base URL</label>
            <input id="apiBase" type="text" placeholder="https://openrouter.ai/api/v1" required />
          </div>
          <div class="field-group full">
            <label for="model">Model Name</label>
            <input id="model" type="text" placeholder="e.g. claude-3.5" required />
          </div>
          <div class="field-group full">
            <label for="apiKey">API Key</label>
            <input id="apiKey" type="password" placeholder="sk-..." required />
          </div>
        </div>
      </section>

      <section class="form-card">
        <h2>Concurrency</h2>
        <div class="field-grid">
          <div class="field-group">
            <label for="labelConcurrency">Labeling Max Concurrency</label>
            <input id="labelConcurrency" type="number" min="1" max="200" step="1" value="30" required />
          </div>
          <div class="field-group">
            <label for="flowConcurrency">Flow Analysis Max Concurrency</label>
            <input id="flowConcurrency" type="number" min="1" max="200" step="1" value="10" required />
          </div>
        </div>
      </section>

      <section class="section">
        <div class="tool-header">
          <h2>Graph Builders</h2>
          <span class="badge">Coming Soon</span>
        </div>
        <div class="tool-content">
          <div>
            <label for="graphBuilder">Preferred Builder</label>
            <select id="graphBuilder">
              <option value="joern" selected>Joern (active)</option>
              <option value="codeql" disabled>CodeQL — coming soon</option>
              <option value="custom" disabled>Custom Engine — coming soon</option>
            </select>
            <small style="opacity:0.7;">We'll light these up once additional pipelines ship.</small>
          </div>
          <div class="tool-placeholder">
            <p><strong>Joern</strong> production-ready today.</p>
            <p><strong>CodeQL</strong> integration queued up.</p>
            <p><strong>Custom engines</strong> planned — always coming soon ✨.</p>
          </div>
        </div>
      </section>

      <section class="section">
        <div class="tool-header">
          <h2>Agents</h2>
          <span class="badge">Coming Soon</span>
        </div>
        <div class="tool-content">
          <div class="agents-grid">
            <div class="agent-card">
              <h3>API Labeler</h3>
              <p>Currently 1 agent handles model & prompt orchestration.</p>
            </div>
            <div class="agent-card">
              <h3>Flow Analysis</h3>
              <p>Uses 3 chained agents for triage, validation, insights.</p>
            </div>
            <div class="agent-card">
              <h3>Your Custom Agents</h3>
              <p>Coming soon: add/remove agents, tune prompts & tools.</p>
            </div>
          </div>
          <div class="tool-placeholder">
            <p>Roadmap: let you wire your own prompts, models, and helper tools per agent slot.</p>
            <p>Goal: one-click duplication of our baseline agents, full customization after.</p>
          </div>
        </div>
      </section>

      <button type="submit">Save</button>
    </form>
    <div class="status" id="status"></div>
    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const form = document.getElementById('config-form');
      const apiBaseEl = document.getElementById('apiBase');
      const modelEl = document.getElementById('model');
      const apiKeyEl = document.getElementById('apiKey');
      const labelConcurrencyEl = document.getElementById('labelConcurrency');
      const flowConcurrencyEl = document.getElementById('flowConcurrency');
      const statusEl = document.getElementById('status');

      window.addEventListener('message', (event) => {
        const message = event.data;
        if (message.type === 'init') {
          const data = message.payload || {};
          if (data.apiBase) apiBaseEl.value = data.apiBase;
          if (data.model) modelEl.value = data.model;
          if (data.apiKey) apiKeyEl.value = data.apiKey;
          if (typeof data.labelConcurrency === 'number') {
            labelConcurrencyEl.value = data.labelConcurrency;
          }
          if (typeof data.flowConcurrency === 'number') {
            flowConcurrencyEl.value = data.flowConcurrency;
          }
        }
        if (message.type === 'status') {
          const { kind, text } = message.payload || {};
          statusEl.textContent = text || '';
          statusEl.style.color = kind === 'error' ? '#f87171' : '#22c55e';
        }
      });

      form.addEventListener('submit', (event) => {
        event.preventDefault();
        vscode.postMessage({
          type: 'save',
          payload: {
            apiBase: apiBaseEl.value.trim(),
            model: modelEl.value.trim(),
            apiKey: apiKeyEl.value.trim(),
            labelConcurrency: labelConcurrencyEl.value,
            flowConcurrency: flowConcurrencyEl.value,
          }
        });
      });

      vscode.postMessage({ type: 'ready' });
    </script>
  </body>
</html>`;
}
