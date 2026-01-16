import * as vscode from "vscode";
import * as path from "path";

import {
  saveReviewNote,
  getWorkspaceContext,
  WorkspaceContext,
  formatErrorMessage,
} from "../context";
import { FlowPathNode } from "../flows/types";
import { FlowNoteCommandPayload, FlowWithNote } from "../views/flowReview/types";
import {
  WorkflowStepCommandPayload,
  PatchflowTreeProvider,
} from "../views/workflowTree";
import { FlowReviewTreeProvider } from "../views/flowReviewTree";
import { localize, localizeWithParams } from "../i18n";
import {
  performGenerateCpg,
  performExportApi,
  performCleanApi,
  performLabelMethods,
  performGenerateQueries,
  performExtractFlows,
  performCleanFlows,
  performAnalyzeFlows,
} from "../services/pipeline/steps";
import { ensureOutputChannel, getOutputChannel } from "../utils/output";
import { FlowDetailPanel } from "../webview/flowDetailPanel";

const BRAND_NAME = "ChainSentry";
const LOG_PREFIX = `[${BRAND_NAME}]`;

let treeProviderInstance: PatchflowTreeProvider | undefined;
let riskTreeProviderInstance: FlowReviewTreeProvider | undefined;
let flowNodeHighlightDecoration: vscode.TextEditorDecorationType | undefined;
let previousEditorState:
  | {
      documentUri: vscode.Uri;
      selection: vscode.Selection;
      viewColumn?: vscode.ViewColumn;
    }
  | undefined;
let flowJumpColumn: vscode.ViewColumn | undefined;

export function attachTreeProvider(provider: PatchflowTreeProvider): void {
  treeProviderInstance = provider;
}

export async function restorePreviousEditorCommand(): Promise<void> {
  if (!previousEditorState) {
    vscode.window.showInformationMessage(
      localize("没有可恢复的跳转位置。", "No previous location to restore."),
    );
    return;
  }
  try {
    const document = await vscode.workspace.openTextDocument(
      previousEditorState.documentUri,
    );
    const editor = await vscode.window.showTextDocument(document, {
      preview: false,
      viewColumn: previousEditorState.viewColumn,
    });
    editor.selection = previousEditorState.selection;
    editor.revealRange(
      previousEditorState.selection,
      vscode.TextEditorRevealType.InCenterIfOutsideViewport,
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : localize("未知错误，查看输出面板了解详情。", "Unknown error, see output channel.");
    vscode.window.showErrorMessage(
      localize("无法恢复到原位置：{msg}", "Unable to return to previous location: {msg}").replace(
        "{msg}",
        message,
      ),
    );
  } finally {
    previousEditorState = undefined;
  }
}

export function showFlowDetailCommand(flow?: FlowWithNote): void {
  if (!flow) {
    vscode.window.showWarningMessage(
      localize("无法展示 Flow 详情：缺少数据。", "Cannot show flow detail: missing data."),
    );
    return;
  }
  FlowDetailPanel.show(flow);
}

export function attachRiskTreeProvider(
  provider: FlowReviewTreeProvider,
): void {
  riskTreeProviderInstance = provider;
}

function refreshTreeView() {
  treeProviderInstance?.refresh();
}

function refreshRiskTreeView() {
  riskTreeProviderInstance?.refresh();
}

function ensureFlowNodeDecoration(): vscode.TextEditorDecorationType {
  if (!flowNodeHighlightDecoration) {
    flowNodeHighlightDecoration = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor("editor.wordHighlightStrongBackground"),
      borderWidth: "0 0 0 3px",
      borderStyle: "solid",
      borderColor: new vscode.ThemeColor("editorCursor.foreground"),
    });
  }
  return flowNodeHighlightDecoration;
}

function updateFlowNote(flowId: string, note: string | undefined) {
  riskTreeProviderInstance?.updateFlowNote(flowId, note);
}

export async function openFlowLocationCommand(
  node?: FlowPathNode,
  workspaceRoot?: string,
): Promise<void> {
  if (!node?.file) {
    vscode.window.showWarningMessage(
      localize(
        "该节点缺少文件信息，无法跳转。",
        "Cannot jump: node is missing file info.",
      ),
    );
    return;
  }
  const root =
    workspaceRoot ??
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
    undefined;
  const absolutePath = path.isAbsolute(node.file)
    ? node.file
    : root
      ? path.join(root, node.file)
      : undefined;
  if (!absolutePath) {
    vscode.window.showWarningMessage(
      localize("无法解析节点文件路径。", "Unable to resolve file path for node."),
    );
    return;
  }
  try {
    const active = vscode.window.activeTextEditor;
    if (active) {
      previousEditorState = {
        documentUri: active.document.uri,
        selection: active.selection,
        viewColumn: active.viewColumn ?? vscode.ViewColumn.Active,
      };
    }
    const document = await vscode.workspace.openTextDocument(absolutePath);
    const visibleColumns = new Set(
      vscode.window.visibleTextEditors
        .map((editor) => editor.viewColumn)
        .filter((column): column is vscode.ViewColumn => typeof column !== "undefined"),
    );
    const targetColumn =
      flowJumpColumn && visibleColumns.has(flowJumpColumn)
        ? flowJumpColumn
        : vscode.ViewColumn.Beside;
    const editor = await vscode.window.showTextDocument(document, {
      preview: true,
      viewColumn: targetColumn,
    });
    flowJumpColumn = editor.viewColumn ?? targetColumn;
    const lineIndex = Math.max(0, Math.floor((node.line ?? 1) - 1));
    const lineRange = document.lineAt(lineIndex).range;
    const highlightType = ensureFlowNodeDecoration();
    editor.selection = new vscode.Selection(lineRange.start, lineRange.start);
    editor.revealRange(lineRange, vscode.TextEditorRevealType.InCenter);
    editor.setDecorations(highlightType, [lineRange]);
    setTimeout(() => {
      try {
        editor.setDecorations(highlightType, []);
      } catch {
        // ignore, editor may be disposed
      }
    }, 2500);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : localize("未知错误，查看输出面板了解详情。", "Unknown error, see output channel.");
    vscode.window.showErrorMessage(
      localize("无法打开文件：{msg}", "Failed to open file: {msg}").replace(
        "{msg}",
        message,
      ),
    );
  }
}

export async function editFlowNoteCommand(
  payload?: FlowNoteCommandPayload,
): Promise<void> {
  const flowId = payload?.flowId;
  if (!flowId) {
    vscode.window.showWarningMessage(
      localize("无法保存笔记：缺少 flowId。", "Cannot save note: flowId missing."),
    );
    return;
  }
  const title =
    payload?.src && payload?.sink
      ? `${payload.src} → ${payload.sink}`
      : localize("Flow 审查笔记", "Flow Review Note");
  const input = await vscode.window.showInputBox({
    title: localizeWithParams(
      "编辑审查笔记 ({title})",
      "Edit review note ({title})",
      { title },
    ),
    prompt: localize(
      "记录裁决摘要、修复建议、后续行动等。",
      "Capture decision summary, fix hints, follow-up steps.",
    ),
    value: payload?.note ?? "",
    placeHolder:
      payload?.autoNote ??
      localize(
        "例如：缺失输入校验，应在 handler 中添加白名单检查。",
        "e.g. Missing input validation, add whitelist in handler.",
      ),
    ignoreFocusOut: true,
  });
  if (typeof input === "undefined") {
    return;
  }
  await saveReviewNote(flowId, input);
  updateFlowNote(flowId, input);
  const savedMessage = input.trim().length > 0
    ? localize("审查笔记已保存", "Review note saved")
    : localize("审查笔记已清除", "Review note cleared");
  const contextLabel =
    payload?.src && payload?.sink ? `${payload.src} → ${payload.sink}` : undefined;
  const infoMessage = contextLabel
    ? `${savedMessage}（${contextLabel}）`
    : savedMessage;
  vscode.window.showInformationMessage(infoMessage);
  refreshRiskTreeView();
}

export async function generateCpgCommand() {
  const ctx = await getWorkspaceContext();
  if (!ctx) {
    return;
  }

  try {
    await performGenerateCpg(ctx);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`生成 CPG 失败：${message}`);
  }
}

export async function generateQueriesCommand() {
  const ctx = await getWorkspaceContext();
  if (!ctx) {
    return;
  }

  try {
    await performGenerateQueries(ctx);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`生成查询失败：${message}`);
  }
}

export async function extractFlowsCommand() {
  const ctx = await getWorkspaceContext();
  if (!ctx) {
    return;
  }

  try {
    await performExtractFlows(ctx);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`数据流提取失败：${message}`);
  }
}

export async function cleanFlowsCommand() {
  const ctx = await getWorkspaceContext();
  if (!ctx) {
    return;
  }

  try {
    await performCleanFlows(ctx);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`数据流清洗失败：${message}`);
  }
}

export async function analyzeFlowsCommand() {
  const ctx = await getWorkspaceContext();
  if (!ctx) {
    return;
  }

  try {
    await performAnalyzeFlows(ctx);
    refreshRiskTreeView();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`Flow 分析失败：${message}`);
  }
}

export async function runFullPipelineCommand() {
  const ctx = await getWorkspaceContext();
  if (!ctx) {
    return;
  }

  const channel = ensureOutputChannel();
  channel.appendLine("[Patchflow] ===== 开始全流程分析 =====");

  const steps: { title: string; action: (ctx: WorkspaceContext) => Promise<void> }[] =
    [
      { title: "生成 CPG", action: performGenerateCpg },
      { title: "导出 API JSON", action: performExportApi },
      { title: "清洗 API JSON", action: performCleanApi },
      { title: "方法打标", action: performLabelMethods },
      { title: "生成查询脚本", action: performGenerateQueries },
      { title: "提取数据流", action: performExtractFlows },
      { title: "清洗数据流", action: performCleanFlows },
      { title: "Flow LLM 分析", action: performAnalyzeFlows },
    ];

  for (const step of steps) {
    channel.appendLine(`[Patchflow] >>> ${step.title}`);
    try {
      await step.action(ctx);
      refreshTreeView();
    } catch (error) {
      const message = formatErrorMessage(error);
      channel.appendLine(`[Patchflow][error] ${step.title} 失败：${message}`);
      vscode.window.showErrorMessage(`${step.title} 失败：${message}`);
      return;
    }
  }

  channel.appendLine("[Patchflow] ===== 全流程完成 =====");
  vscode.window.showInformationMessage("Patchflow 全流程完成🎉");
}

export async function exportApiCommand() {
  const ctx = await getWorkspaceContext();
  if (!ctx) {
    return;
  }

  try {
    await performExportApi(ctx);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`导出 API 失败：${message}`);
  }
}

export async function cleanApiCommand() {
  const ctx = await getWorkspaceContext();
  if (!ctx) {
    return;
  }

  try {
    await performCleanApi(ctx);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`清洗 API 失败：${message}`);
  }
}

export async function openSettingsCommand() {
  await vscode.commands.executeCommand(
    "workbench.action.openSettings",
    "patchflow",
  );
}

export function showOutputCommand() {
  getOutputChannel().show(true);
}

export async function labelMethodsCommand() {
  const ctx = await getWorkspaceContext();
  if (!ctx) {
    return;
  }

  try {
    await performLabelMethods(ctx);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "未知错误，查看输出面板了解详情。";
    vscode.window.showErrorMessage(`方法打标失败：${message}`);
  }
}

export async function executeWorkflowStepCommand(
  payload?: WorkflowStepCommandPayload,
): Promise<void> {
  if (!payload?.commandId || !payload.stepId) {
    vscode.window.showWarningMessage("无法执行：缺少流程节点信息。");
    return;
  }
  const status = payload.status;
  if (status?.completed && status.outputs.length > 0) {
    const relativeOutputs = payload.projectPath
      ? status.outputs
          .map((output) =>
            path.relative(payload.projectPath as string, output),
          )
          .filter((entry) => entry && entry !== ".")
      : status.outputs;
    const firstOutput = relativeOutputs[0] ?? status.outputs[0];
    const confirm = await vscode.window.showWarningMessage(
      `${payload.title ?? "该流程"} 的产物已存在（${firstOutput ?? "目标文件"}）。要重新生成吗？`,
      { modal: true },
      "重新运行",
      "取消",
    );
    if (confirm !== "重新运行") {
      return;
    }
  }
  try {
    await vscode.commands.executeCommand(payload.commandId);
    refreshTreeView();
  } catch (error) {
    const message = formatErrorMessage(error);
    vscode.window.showErrorMessage(`执行流程失败：${message}`);
  }
}
