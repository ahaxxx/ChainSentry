import * as vscode from "vscode";
import * as path from "path";
import { promises as fs } from "fs";

export type StoredLabelConfig = {
  apiBase?: string;
  apiKey?: string;
  model?: string;
};

export type ProjectPaths = {
  caseId: string;
  projectPath: string;
  outputRoot: string;
  cpgDir: string;
  cpgPath: string;
  apiDir: string;
  apiPath: string;
  cleanApiPath: string;
  labelsDir: string;
  labelsPath: string;
  queryDir: string;
  queryPath: string;
  flowDir: string;
  flowPath: string;
  cleanFlowPath: string;
  flowAnalysisDir: string;
  flowAnalysisPath: string;
};

export type WorkspaceContext = {
  workspaceFolder: vscode.WorkspaceFolder;
  paths: ProjectPaths;
};

const STORAGE_KEYS = {
  apiBase: "patchflow.label.apiBaseStored",
  apiKey: "patchflow.label.apiKeyStored",
  model: "patchflow.label.modelStored",
  reviewNotes: "patchflow.review.notes",
};

let extensionContext: vscode.ExtensionContext | undefined;

export function initExtensionContext(
  context: vscode.ExtensionContext,
): void {
  extensionContext = context;
}

export function getExtensionContext():
  | vscode.ExtensionContext
  | undefined {
  return extensionContext;
}

export function getStoredLabelConfig(): StoredLabelConfig {
  if (!extensionContext) {
    return {};
  }
  return {
    apiBase: extensionContext.globalState.get<string>(STORAGE_KEYS.apiBase),
    apiKey: extensionContext.globalState.get<string>(STORAGE_KEYS.apiKey),
    model: extensionContext.globalState.get<string>(STORAGE_KEYS.model),
  };
}

export async function saveStoredLabelConfig(values: {
  apiBase: string;
  apiKey: string;
  model: string;
}): Promise<void> {
  if (!extensionContext) {
    return;
  }
  await Promise.all([
    extensionContext.globalState.update(STORAGE_KEYS.apiBase, values.apiBase),
    extensionContext.globalState.update(STORAGE_KEYS.apiKey, values.apiKey),
    extensionContext.globalState.update(STORAGE_KEYS.model, values.model),
  ]);
}

export function getStoredReviewNotes(): Record<string, string> {
  if (!extensionContext) {
    return {};
  }
  return (
    extensionContext.globalState.get<Record<string, string>>(
      STORAGE_KEYS.reviewNotes,
    ) ?? {}
  );
}

export async function saveReviewNote(
  flowId: string,
  note: string | undefined,
): Promise<void> {
  if (!extensionContext || !flowId) {
    return;
  }
  const notes = getStoredReviewNotes();
  if (!note || !note.trim()) {
    delete notes[flowId];
  } else {
    notes[flowId] = note.trim();
  }
  await extensionContext.globalState.update(STORAGE_KEYS.reviewNotes, notes);
}

function resolvePath(projectPath: string, targetPath: string): string {
  if (!targetPath) {
    return projectPath;
  }
  return path.isAbsolute(targetPath)
    ? targetPath
    : path.join(projectPath, targetPath);
}

function sanitizeCaseId(value: string): string {
  const trimmed = value.trim();
  const normalized = trimmed.replace(/[^A-Za-z0-9_-]+/g, "-");
  return normalized.length > 0 ? normalized : "project";
}

export function getWorkspaceCaseId(
  folder: vscode.WorkspaceFolder,
): string {
  return sanitizeCaseId(folder.name);
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

export async function ensureFileExistsOrError(
  filePath: string,
  errorMessage: string,
): Promise<void> {
  try {
    await fs.access(filePath);
  } catch {
    throw new Error(errorMessage);
  }
}

export function getProjectPaths(folder: vscode.WorkspaceFolder): ProjectPaths {
  const config = vscode.workspace.getConfiguration("patchflow");
  const projectPath = folder.uri.fsPath;
  const caseId = getWorkspaceCaseId(folder);
  const outputRoot = resolvePath(
    projectPath,
    config.get<string>("outputRoot", "patchflow_artifacts") ??
      "patchflow_artifacts",
  );

  const cpgDir = resolvePath(
    projectPath,
    config.get<string>(
      "defaultOutputDir",
      path.join("patchflow_artifacts", "cpg"),
    ) ?? path.join("patchflow_artifacts", "cpg"),
  );
  const cpgPath = path.join(cpgDir, `${caseId}.bin.zip`);

  const apiDir = resolvePath(
    projectPath,
    config.get<string>(
      "defaultApiOutputDir",
      path.join("patchflow_artifacts", "api_json"),
    ) ?? path.join("patchflow_artifacts", "api_json"),
  );
  const apiPath = path.join(apiDir, `${caseId}.json`);
  const cleanApiPath = path.join(apiDir, `${caseId}.clean.json`);

  const labelsDir = resolvePath(
    projectPath,
    config.get<string>(
      "labelOutputDir",
      path.join("patchflow_artifacts", "labels"),
    ) ?? path.join("patchflow_artifacts", "labels"),
  );
  const labelsPath = path.join(labelsDir, `${caseId}_labels.json`);

  const queryDir = resolvePath(
    projectPath,
    config.get<string>(
      "queryOutputDir",
      path.join("patchflow_artifacts", "queries"),
    ) ?? path.join("patchflow_artifacts", "queries"),
  );
  const queryPath = path.join(queryDir, `${caseId}.sc`);

  const flowDir = resolvePath(
    projectPath,
    config.get<string>(
      "flowOutputDir",
      path.join("patchflow_artifacts", "flows"),
    ) ?? path.join("patchflow_artifacts", "flows"),
  );
  const flowPath = path.join(flowDir, `${caseId}_flows.json`);
  const cleanFlowPath = path.join(flowDir, `${caseId}_clean_flows.json`);

  const flowAnalysisDir = resolvePath(
    projectPath,
    config.get<string>(
      "flowAnalysisOutputDir",
      path.join("patchflow_artifacts", "flow_label"),
    ) ?? path.join("patchflow_artifacts", "flow_label"),
  );
  const flowAnalysisPath = path.join(
    flowAnalysisDir,
    `${caseId}_analysis.json`,
  );

  return {
    caseId,
    projectPath,
    outputRoot,
    cpgDir,
    cpgPath,
    apiDir,
    apiPath,
    cleanApiPath,
    labelsDir,
    labelsPath,
    queryDir,
    queryPath,
    flowDir,
    flowPath,
    cleanFlowPath,
    flowAnalysisDir,
    flowAnalysisPath,
  };
}

export async function getWorkspaceFolder():
  Promise<vscode.WorkspaceFolder | undefined> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    vscode.window.showErrorMessage("请先在 VS Code 中打开一个工作区。");
    return undefined;
  }
  if (folders.length === 1) {
    return folders[0];
  }
  type PickItem = vscode.QuickPickItem & {
    folder: vscode.WorkspaceFolder;
  };
  const picks: PickItem[] = folders.map((folder) => ({
    label: folder.name,
    description: folder.uri.fsPath,
    folder,
  }));
  const selection = await vscode.window.showQuickPick(picks, {
    placeHolder: "选择要生成 CPG 的工作区",
  });
  return selection?.folder;
}

export async function getWorkspaceContext():
  Promise<WorkspaceContext | undefined> {
  const workspaceFolder = await getWorkspaceFolder();
  if (!workspaceFolder) {
    return undefined;
  }
  return {
    workspaceFolder,
    paths: getProjectPaths(workspaceFolder),
  };
}

export function formatErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "未知错误，查看输出面板了解详情。";
}
