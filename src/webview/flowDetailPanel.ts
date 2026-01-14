import * as vscode from "vscode";
import { FlowPathNode } from "../flows/types";
import { FlowWithNote } from "../views/flowReview/types";
import { localize, localizeWithParams } from "../i18n";

function createNonce(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from({ length: 32 })
    .map(() => chars.charAt(Math.floor(Math.random() * chars.length)))
    .join("");
}

function toWebviewJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export class FlowDetailPanel {
  private static panel: vscode.WebviewPanel | undefined;
  private static messageSubscription: vscode.Disposable | undefined;
  private static readonly viewType = "patchflowFlowDetail";

  static show(flow: FlowWithNote): void {
    if (!flow) {
      vscode.window.showWarningMessage(
        localize("无法显示 Flow 详情：缺少数据。", "Cannot show flow detail: missing data."),
      );
      return;
    }
    if (!FlowDetailPanel.panel) {
      FlowDetailPanel.panel = vscode.window.createWebviewPanel(
        FlowDetailPanel.viewType,
        FlowDetailPanel.buildTitle(flow),
        vscode.ViewColumn.Beside,
        {
          enableScripts: true,
          retainContextWhenHidden: false,
        },
      );
      FlowDetailPanel.messageSubscription =
        FlowDetailPanel.panel.webview.onDidReceiveMessage((message) =>
          FlowDetailPanel.handleMessage(message),
        );
      FlowDetailPanel.panel.onDidDispose(
        () => {
          FlowDetailPanel.messageSubscription?.dispose();
          FlowDetailPanel.messageSubscription = undefined;
          FlowDetailPanel.panel = undefined;
        },
        undefined,
        [],
      );
    } else {
      FlowDetailPanel.panel.title = FlowDetailPanel.buildTitle(flow);
      FlowDetailPanel.panel.reveal(
        FlowDetailPanel.panel.viewColumn ?? vscode.ViewColumn.Beside,
      );
    }
    FlowDetailPanel.panel.webview.html = FlowDetailPanel.getHtml(
      FlowDetailPanel.panel.webview,
      flow,
    );
  }

  private static handleMessage(message: unknown): void {
    if (
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      typeof (message as { type: unknown }).type !== "string"
    ) {
      return;
    }
    const { type, payload } = message as {
      type: string;
      payload?: FlowPathNode;
    };
    if (type === "openPathNode" && payload) {
      void vscode.commands.executeCommand(
        "patchflow.openFlowLocation",
        payload,
      );
    }
  }

  private static buildTitle(flow: FlowWithNote): string {
    const severity = FlowDetailPanel.getSeverityLabel(flow);
    const src = flow.src ?? localize("(未知)", "(unknown)");
    const sink = flow.sink ?? localize("(未知)", "(unknown)");
    return `${severity} · ${src} → ${sink}`;
  }

  private static getSeverityLabel(flow: FlowWithNote): string {
    return (
      flow.analysis?.decision?.severity ??
      flow.analysis?.summary?.type ??
      localize("未知级别", "Unknown Severity")
    );
  }

  private static getRiskLabel(flow: FlowWithNote): string {
    return (
      flow.analysis?.decision?.vulnerabilityType ??
      flow.analysis?.summary?.type ??
      localize("未知风险", "Unknown Risk")
    );
  }

  private static getHtml(webview: vscode.Webview, flow: FlowWithNote): string {
    const severity = FlowDetailPanel.escapeHtml(FlowDetailPanel.getSeverityLabel(flow));
    const risk = FlowDetailPanel.escapeHtml(FlowDetailPanel.getRiskLabel(flow));
    const src = FlowDetailPanel.escapeHtml(flow.src ?? localize("(未知)", "(unknown)"));
    const sink = FlowDetailPanel.escapeHtml(flow.sink ?? localize("(未知)", "(unknown)"));

    const keyFacts = FlowDetailPanel.renderFactSection(flow);
    const evidence = FlowDetailPanel.renderEvidenceSection(flow);
    const validations = FlowDetailPanel.renderMissingValidationSection(flow);
    const pathNodeList = flow.cleanPathNodes ?? [];
    const pathNodes = FlowDetailPanel.renderPathNodesSection(flow, pathNodeList);
    const notes = FlowDetailPanel.renderNotesSection(flow);

    const sections = [keyFacts, evidence, validations, pathNodes, notes]
      .filter(Boolean)
      .join("\n");

    const csp = webview.cspSource;
    const nonce = createNonce();
    const pathGraphScript = FlowDetailPanel.renderPathGraphScript(
      nonce,
      pathNodeList,
      flow.flowId,
    );

    return `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${csp} https:; style-src ${csp} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style>
      :root {
        color-scheme: light dark;
        font-family: "Segoe UI", "Helvetica Neue", system-ui, sans-serif;
        --bg: var(--vscode-editor-background, #1e1e1e);
        --panel: var(--vscode-sideBar-background, #252526);
        --panel-light: var(--vscode-widget-border, rgba(255, 255, 255, 0.08));
        --text: var(--vscode-editor-foreground, #d4d4d4);
        --muted: var(--vscode-descriptionForeground, #9b9b9b);
        --accent: var(--vscode-focusBorder, #569cd6);
        --border: var(--vscode-panel-border, rgba(255, 255, 255, 0.12));
      }
      body {
        margin: 0;
        padding: 28px;
        background: var(--bg);
        color: var(--text);
      }
      .page {
        max-width: 920px;
        margin: 0 auto;
      }
      .hero {
        border-radius: 8px;
        padding: 20px;
        background: var(--panel);
        border: 1px solid var(--border);
        margin-bottom: 20px;
      }
      .hero h1 {
        margin: 0 0 4px;
        font-size: 1.1rem;
      }
      .hero p {
        margin: 0;
        color: var(--muted);
        font-size: 0.9rem;
      }
      .hero .meta {
        margin-top: 12px;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .badge {
        padding: 4px 10px;
        border-radius: 4px;
        font-size: 0.75rem;
        border: 1px solid var(--border);
        background: color-mix(in srgb, var(--panel) 70%, var(--accent));
        color: var(--text);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .card {
        background: var(--panel);
        border-radius: 8px;
        padding: 18px 20px;
        margin-bottom: 18px;
        border: 1px solid var(--border);
      }
      .card h2 {
        margin-top: 0;
        font-size: 0.85rem;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .fact-list,
      .text-list {
        list-style: none;
        padding-left: 0;
        margin: 0;
      }
      .fact-list li + li,
      .text-list li + li {
        margin-top: 14px;
        padding-top: 14px;
        border-top: 1px solid var(--panel-light);
      }
      .fact-title {
        font-size: 0.85rem;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--muted);
      }
      .fact-value {
        margin: 6px 0 0;
        font-size: 0.92rem;
        line-height: 1.4;
        white-space: pre-wrap;
      }
      .path-list {
        list-style: none;
        padding-left: 0;
        margin: 0;
      }
      .path-node-card {
        overflow: hidden;
      }
      .path-graph {
        position: relative;
        padding-top: 6px;
      }
      .path-track {
        position: absolute;
        left: 14px;
        top: 0;
        bottom: 0;
        width: 1px;
        background: var(--border);
      }
      .path-graph__list {
        list-style: none;
        padding-left: 0;
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .path-node {
        display: flex;
        gap: 16px;
        padding-left: 32px;
        position: relative;
      }
      .path-node button {
        all: unset;
        flex: 1;
        cursor: pointer;
      }
      .path-node__dot {
        position: absolute;
        left: 8px;
        top: 16px;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: var(--accent);
        border: 2px solid var(--bg);
        transition: transform 0.15s ease, box-shadow 0.15s ease;
      }
      .path-node__body {
        background: color-mix(in srgb, var(--panel) 85%, black);
        border: 1px solid var(--panel-light);
        border-radius: 6px;
        padding: 12px 14px;
        transition: border-color 0.15s ease, background 0.15s ease,
          transform 0.15s ease;
      }
      .path-node__title {
        display: flex;
        justify-content: space-between;
        font-size: 0.78rem;
        letter-spacing: 0.02em;
        color: var(--muted);
        margin-bottom: 8px;
      }
      .path-node__code {
        font-family: "Fira Code", "SFMono-Regular", Consolas, monospace;
        font-size: 0.82rem;
        white-space: pre-wrap;
        line-height: 1.4;
      }
      .path-node__body:hover {
        border-color: var(--accent);
        transform: translateX(2px);
      }
      .path-node.is-active .path-node__body {
        border-color: var(--accent);
        background: color-mix(in srgb, var(--accent) 15%, var(--panel));
      }
      .path-node.is-active .path-node__dot {
        transform: scale(1.1);
        box-shadow: 0 0 6px var(--accent);
      }
      .path-node__hint {
        margin-top: 8px;
        font-size: 0.72rem;
        color: var(--muted);
        display: inline-flex;
        align-items: center;
        gap: 6px;
        letter-spacing: 0.04em;
        text-transform: uppercase;
      }
      .path-node__hint::before {
        content: "⇢";
        font-size: 0.9rem;
        color: var(--accent);
      }
      .empty {
        opacity: 0.6;
        font-style: italic;
      }
      @media (max-width: 700px) {
        body { padding: 18px; }
        .hero, .card { padding: 16px; }
        .hero h1 { font-size: 1rem; }
      }
    </style>
  </head>
  <body>
    <div class="page">
      <section class="hero">
        <h1>${src} → ${sink}</h1>
        <p>${risk}</p>
        <div class="meta">
          <span class="badge">${localize("严重度", "Severity")}: ${severity}</span>
        </div>
      </section>
      ${sections || `<p class="empty">${localize("暂无可展示的详情。", "No details available.")}</p>`}
    </div>
    ${pathGraphScript}
  </body>
</html>`;
  }

  private static renderFactSection(flow: FlowWithNote): string | undefined {
    const items: { title: string; value: string }[] = [];
    if (flow.analysis?.summary?.explanation) {
      items.push({
        title: localize("模型解释", "Model Explanation"),
        value: flow.analysis.summary.explanation,
      });
    }
    if (flow.analysis?.decision?.rootCause) {
      items.push({
        title: localize("根因", "Root Cause"),
        value: flow.analysis.decision.rootCause,
      });
    }
    if (flow.analysis?.schema) {
      items.push({ title: "Schema", value: flow.analysis.schema });
    }
    if (flow.analysis?.decision?.fixHint) {
      items.push({
        title: localize("修复建议", "Fix Hint"),
        value: flow.analysis.decision.fixHint,
      });
    }
    if (items.length === 0) {
      return undefined;
    }
    const list = items
      .map(
        (item) => `
        <li>
          <div class="fact-title">${FlowDetailPanel.escapeHtml(item.title)}</div>
          <div class="fact-value">${FlowDetailPanel.escapeHtml(item.value)}</div>
        </li>`,
      )
      .join("");
    return `<section class="card">
      <h2>${localize("关键信息", "Key Details")}</h2>
      <ul class="fact-list">${list}</ul>
    </section>`;
  }

  private static renderEvidenceSection(flow: FlowWithNote): string | undefined {
    const evidence = flow.analysis?.decision?.evidence ?? [];
    if (evidence.length === 0) {
      return undefined;
    }
    const list = evidence
      .map((item, index) => {
        const title = localizeWithParams("证据 #{index}", "Evidence #{index}", {
          index: index + 1,
        });
        return `<li>
          <div class="fact-title">${FlowDetailPanel.escapeHtml(title)}</div>
          <div class="fact-value">${FlowDetailPanel.escapeHtml(item)}</div>
        </li>`;
      })
      .join("");
    return `<section class="card">
      <h2>${localizeWithParams(
        "证据线索 ({count})",
        "Evidence Cues ({count})",
        { count: evidence.length },
      )}</h2>
      <ul class="fact-list">${list}</ul>
    </section>`;
  }

  private static renderMissingValidationSection(flow: FlowWithNote): string | undefined {
    const items = flow.analysis?.decision?.missingValidation ?? [];
    if (items.length === 0) {
      return undefined;
    }
    const list = items
      .map((item, index) => {
        const title = localizeWithParams(
          "缺失校验 #{index}",
          "Missing validation #{index}",
          { index: index + 1 },
        );
        return `<li>
          <div class="fact-title">${FlowDetailPanel.escapeHtml(title)}</div>
          <div class="fact-value">${FlowDetailPanel.escapeHtml(item)}</div>
        </li>`;
      })
      .join("");
    return `<section class="card">
      <h2>${localizeWithParams(
        "缺失校验 ({count})",
        "Missing Validation ({count})",
        { count: items.length },
      )}</h2>
      <ul class="fact-list">${list}</ul>
    </section>`;
  }

  private static renderPathNodesSection(
    flow: FlowWithNote,
    nodes: FlowPathNode[],
  ): string | undefined {
    const header = localizeWithParams(
      "路径节点 ({count})",
      "Path Nodes ({count})",
      { count: nodes.length },
    );
    const empty = localize("暂无路径节点。", "No path nodes.");
    return `<section class="card path-node-card">
      <h2>${header}</h2>
      <div class="path-graph">
        <div class="path-track" aria-hidden="true"></div>
        <ul class="path-graph__list" id="path-graph" data-empty="${FlowDetailPanel.escapeHtml(
          empty,
        )}"></ul>
      </div>
    </section>`;
  }

  private static renderNotesSection(flow: FlowWithNote): string | undefined {
    const entries: { title: string; value: string }[] = [];
    if (flow.note) {
      entries.push({
        title: localize("审查笔记", "Review Note"),
        value: flow.note,
      });
    }
    if (flow.autoReviewNote) {
      entries.push({
        title: localize("自动裁决", "Auto Decision"),
        value: flow.autoReviewNote,
      });
    }
    if (entries.length === 0) {
      return undefined;
    }
    const list = entries
      .map(
        (entry) => `<li>
        <div class="fact-title">${FlowDetailPanel.escapeHtml(entry.title)}</div>
        <div class="fact-value">${FlowDetailPanel.escapeHtml(entry.value)}</div>
      </li>`,
      )
      .join("");
    return `<section class="card">
      <h2>${localizeWithParams(
        "审查笔记 ({count})",
        "Review Notes ({count})",
        { count: entries.length },
      )}</h2>
      <ul class="fact-list">${list}</ul>
    </section>`;
  }

  private static renderPathGraphScript(
    nonce: string,
    nodes: FlowPathNode[],
    flowId?: string,
  ): string {
    const unknown = localize("(未知代码)", "(unknown code)");
    const serialized = nodes.map((node, index) => ({
      ...node,
      __index: index + 1,
      __location: FlowDetailPanel.formatLocation(node),
      __code: node.code ?? unknown,
    }));
    const labels = {
      nodeLabel: localize("路径节点 #{index}", "Path Node #{index}"),
      jumpHint: localize("点击跳转代码", "Jump to code"),
      fileLabel: localize("路径", "Path"),
    };
    return `<script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const FLOW_ID = ${JSON.stringify(flowId ?? null)};
      const savedState = (typeof vscode.getState === 'function' && vscode.getState()) || {};
      const initialScroll =
        savedState && savedState.flowId === FLOW_ID ? savedState.scrollTop ?? 0 : 0;
      window.addEventListener('load', () => {
        if (typeof initialScroll === 'number' && initialScroll > 0) {
          window.scrollTo(0, initialScroll);
        }
      });
      const persistScroll = () => {
        if (typeof vscode.setState === 'function') {
          vscode.setState({ flowId: FLOW_ID, scrollTop: window.scrollY });
        }
      };
      window.addEventListener('scroll', () => {
        persistScroll();
      });
      window.addEventListener('beforeunload', persistScroll);

      const PATH_NODES = ${toWebviewJson(serialized)};
      const PATH_LABELS = ${toWebviewJson(labels)};
      const graphRoot = document.getElementById("path-graph");
      if (graphRoot) {
        if (!PATH_NODES.length) {
          const empty = graphRoot.dataset.empty || "";
          graphRoot.innerHTML = '<li class="empty">' + empty + '</li>';
        } else {
          const frag = document.createDocumentFragment();
          PATH_NODES.forEach((node, index) => {
            const item = document.createElement("li");
            item.className = "path-node";
            item.dataset.index = String(index);
            const button = document.createElement("button");
            const body = document.createElement("div");
            body.className = "path-node__body";
            const title = document.createElement("div");
            title.className = "path-node__title";
            const label = PATH_LABELS.nodeLabel.replace("{index}", node.__index ?? index + 1);
            title.textContent = label;
            const location = document.createElement("span");
            location.textContent = node.__location || "";
            title.appendChild(location);
            const code = document.createElement("div");
            code.className = "path-node__code";
            code.textContent = node.__code || "";
            const hint = document.createElement("div");
            hint.className = "path-node__hint";
            hint.textContent = PATH_LABELS.jumpHint;
            body.appendChild(title);
            body.appendChild(code);
            body.appendChild(hint);
            const dot = document.createElement("span");
            dot.className = "path-node__dot";
            button.appendChild(body);
            item.appendChild(dot);
            item.appendChild(button);
            button.addEventListener("click", () => {
              graphRoot
                .querySelectorAll(".path-node")
                .forEach((nodeEl) => nodeEl.classList.remove("is-active"));
              item.classList.add("is-active");
              vscode.postMessage({ type: "openPathNode", payload: node });
            });
            frag.appendChild(item);
          });
          graphRoot.appendChild(frag);
        }
      }
    </script>`;
  }

  private static formatLocation(node?: FlowPathNode): string {
    if (!node?.file) {
      return localize("未知位置", "unknown location");
    }
    const fileName = node.file.split(/[\\/]/).pop() ?? node.file;
    return node.line ? `${fileName}:${node.line}` : fileName;
  }

  private static escapeHtml(raw?: string): string {
    if (!raw) {
      return "";
    }
    return raw
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
}
