import * as vscode from "vscode";
import { fetch as undiciFetch, Headers, FormData, Request } from "undici";

import { initExtensionContext } from "./context";
import { registerCommands } from "./commands";
import { PatchflowTreeProvider } from "./views/workflowTree";
import { FlowReviewTreeProvider } from "./views/flowReviewTree";
import { PatchflowConfigProvider } from "./views/configProvider";

const globalWithFetch = globalThis as typeof globalThis & {
  fetch?: typeof fetch;
  Headers?: typeof Headers;
  Request?: typeof Request;
  FormData?: typeof FormData;
};

if (typeof globalWithFetch.fetch !== "function") {
  globalWithFetch.fetch = undiciFetch as typeof fetch;
  globalWithFetch.Headers = Headers as typeof Headers;
  globalWithFetch.Request = Request as typeof Request;
  globalWithFetch.FormData = FormData as typeof FormData;
}

export function activate(context: vscode.ExtensionContext) {
  initExtensionContext(context);

  const treeProvider = new PatchflowTreeProvider();
  const riskProvider = new FlowReviewTreeProvider();
  const configProvider = new PatchflowConfigProvider();

  registerCommands(context, { treeProvider, riskProvider });

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("patchflowOverview", treeProvider),
    vscode.window.registerWebviewViewProvider(
      "patchflowConfig",
      configProvider,
    ),
    vscode.window.registerTreeDataProvider("patchflowRiskReview", riskProvider),
  );
}

export function deactivate() {}
