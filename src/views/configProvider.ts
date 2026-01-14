import * as vscode from "vscode";
import { randomBytes } from "crypto";
import { getConfigPanelHtml } from "../webview/configPanel";
import { ensureOutputChannel } from "../utils/output";
import { getStoredLabelConfig, saveStoredLabelConfig } from "../context";

function createNonce(): string {
  return randomBytes(16).toString("base64").replace(/[^A-Za-z0-9]+/g, "");
}

export class PatchflowConfigProvider implements vscode.WebviewViewProvider {
  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void | Thenable<void> {
    webviewView.webview.options = {
      enableScripts: true,
    };
    webviewView.webview.html = this.getHtml(webviewView.webview);

    const postInit = () => {
      const config = vscode.workspace.getConfiguration("patchflow");
      const labelConcurrency =
        config.get<number>("labelMaxConcurrency", 30) ?? 30;
      const flowConcurrency =
        config.get<number>("flowAnalysisMaxConcurrency", 10) ?? 10;
      const stored = getStoredLabelConfig();
      webviewView.webview.postMessage({
        type: "init",
        payload: { ...stored, labelConcurrency, flowConcurrency },
      });
    };

    postInit();
    const disposable = vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("patchflow.labelMaxConcurrency") ||
        event.affectsConfiguration("patchflow.flowAnalysisMaxConcurrency")
      ) {
        postInit();
      }
    });
    webviewView.onDidDispose(() => {
      disposable.dispose();
    });

    webviewView.webview.onDidReceiveMessage(async (message) => {
      if (message?.type !== "save") {
        return;
      }
      const payload = message.payload ?? {};
      const apiBase: string | undefined =
        typeof payload.apiBase === "string" && payload.apiBase.trim()
          ? payload.apiBase.trim()
          : undefined;
      const apiKey: string | undefined =
        typeof payload.apiKey === "string" && payload.apiKey.trim()
          ? payload.apiKey.trim()
          : undefined;
      const model: string | undefined =
        typeof payload.model === "string" && payload.model.trim()
          ? payload.model.trim()
          : undefined;
      const labelConcurrency = Number(payload.labelConcurrency);
      const flowConcurrency = Number(payload.flowConcurrency);
      const channel = ensureOutputChannel();
      if (
        !apiBase ||
        !apiKey ||
        !model ||
        !Number.isFinite(labelConcurrency) ||
        !Number.isFinite(flowConcurrency)
      ) {
        channel.appendLine("[Patchflow][error] 配置参数不完整，无法保存。");
        webviewView.webview.postMessage({
          type: "status",
          payload: {
            kind: "error",
            text: "配置参数不完整，请检查后重试。",
          },
        });
        return;
      }
      await saveStoredLabelConfig({
        apiBase,
        apiKey,
        model,
      });
      const config = vscode.workspace.getConfiguration("patchflow");
      await Promise.all([
        config.update(
          "labelMaxConcurrency",
          Math.max(1, Math.min(200, Math.floor(labelConcurrency))),
          vscode.ConfigurationTarget.Global,
        ),
        config.update(
          "flowAnalysisMaxConcurrency",
          Math.max(1, Math.min(200, Math.floor(flowConcurrency))),
          vscode.ConfigurationTarget.Global,
        ),
      ]);
      channel.appendLine("[Patchflow] 已保存 LLM 配置。");
      webviewView.webview.postMessage({
        type: "status",
        payload: {
          kind: "success",
          text: "配置已保存。",
        },
      });
    });
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = createNonce();
    const styles = webview.cspSource;
    return getConfigPanelHtml(nonce, styles);
  }
}
