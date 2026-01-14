export function getConfigPanelHtml(nonce: string, styles: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${styles} https:; script-src 'nonce-${nonce}'; style-src ${styles} 'unsafe-inline';" />
    <style>
      :root {
        color-scheme: light dark;
        font-family: "SF Pro Display", "Segoe UI", system-ui, sans-serif;
      }
      body { padding: 0.6rem 0.8rem; }
      label { display: block; margin-bottom: 0.2rem; font-size: 0.85rem; opacity: 0.8; }
      input[type="text"], input[type="password"] {
        width: 100%;
        padding: 0.4rem;
        border-radius: 6px;
        border: 1px solid rgba(130,130,130,0.4);
        margin-bottom: 0.8rem;
      }
      button {
        width: 100%;
        padding: 0.45rem;
        border-radius: 6px;
        border: none;
        background: linear-gradient(120deg, #2563eb, #0ea5e9);
        color: white;
        font-weight: 600;
        cursor: pointer;
      }
      .status {
        margin-top: 0.8rem;
        font-size: 0.8rem;
      }
    </style>
  </head>
  <body>
    <form id="config-form">
      <label for="apiBase">API Base URL</label>
      <input id="apiBase" type="text" placeholder="https://openrouter.ai/api/v1" required />

      <label for="model">模型名称</label>
      <input id="model" type="text" placeholder="例如：claude-3.5" required />

      <label for="apiKey">API Key</label>
      <input id="apiKey" type="password" placeholder="sk-..." required />

      <label for="labelConcurrency">方法打标最大并发</label>
      <input id="labelConcurrency" type="number" min="1" max="200" step="1" value="30" required />

      <label for="flowConcurrency">Flow 分析最大并发</label>
      <input id="flowConcurrency" type="number" min="1" max="200" step="1" value="10" required />

      <button type="submit">保存</button>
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
