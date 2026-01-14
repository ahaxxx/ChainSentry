import * as vscode from "vscode";
import { FlowPathNode } from "../../flows/types";
import {
  FlowNoteCommandPayload,
  FlowWithNote,
  summarizeText,
} from "../flowReview/types";
import { localize, localizeWithParams } from "../../i18n";

export class FlowNoteItem extends vscode.TreeItem {
  constructor(
    payload: FlowNoteCommandPayload,
    displayText?: string,
    isAuto = false,
  ) {
    const condensed = displayText ? summarizeText(displayText) : undefined;
    const manualLabel = localize("笔记", "Review Note");
    const autoLabel = localize("自动裁决", "Auto Decision");
    const prefix = payload.note ? manualLabel : isAuto ? autoLabel : manualLabel;
    const addPrompt = localize(
      "笔记：点击添加审查结果",
      "Review Note: Click to record decision",
    );
    super(
      condensed
        ? `${prefix}：${condensed}`
        : isAuto && payload.autoNote
          ? `${autoLabel}：${summarizeText(payload.autoNote)}`
          : addPrompt,
      vscode.TreeItemCollapsibleState.None,
    );
    this.iconPath = new vscode.ThemeIcon(isAuto ? "lightbulb" : "note");
    this.tooltip =
      displayText ??
      payload.autoNote ??
      localize(
        "记录裁决摘要、修复建议、后续行动等。",
        "Capture decision summary, fix hints, follow-up tasks.",
      );
    if (payload.flowId && !isAuto) {
      this.command = {
        command: "patchflow.editFlowNote",
        title: localize("编辑审查笔记", "Edit Review Note"),
        arguments: [payload],
      };
    } else {
      this.description = localize(
        "缺少 flowId，无法保存笔记",
        "Missing flowId, unable to save note",
      );
    }
  }
}

export class FlowTreeItem extends vscode.TreeItem {
  constructor(
    public readonly flow: FlowWithNote,
    severityLabel: string,
  ) {
    super(
      `${severityLabel} · ${flow.src ?? "(unknown)"} → ${flow.sink ?? "(unknown)"}`,
      vscode.TreeItemCollapsibleState.Collapsed,
    );
    this.description =
      flow.analysis?.decision?.vulnerabilityType ?? flow.analysis?.summary?.type ?? "";
    const iconName = flow.analysis?.summary?.isVulnerable ? "warning" : "pass";
    this.iconPath = new vscode.ThemeIcon(iconName);
    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(
      `**${flow.src ?? "(unknown)"} → ${flow.sink ?? "(unknown)"}**  \n`,
    );
    tooltip.appendMarkdown(
      `${localize("风险", "Risk")}：${
        flow.analysis?.decision?.vulnerabilityType ?? "Unknown"
      } / ${severityLabel}\n\n`,
    );
    tooltip.appendMarkdown(
      flow.analysis?.summary?.explanation ??
        flow.analysis?.decision?.rootCause ??
        flow.analysis?.decision?.notes ??
        localize("无模型解释。", "No model explanation."),
    );
    if (flow.note) {
      tooltip.appendMarkdown(
        `\n\n**${localize("审查笔记", "Review Note")}**\n${flow.note}`,
      );
    }
    tooltip.isTrusted = true;
    this.tooltip = tooltip;
    this.command = {
      command: "patchflow.showFlowDetail",
      title: localize("查看 Flow 详情", "View Flow Detail"),
      arguments: [flow],
    };
  }
}

export class FlowDetailGroupItem extends vscode.TreeItem {
  constructor(label: string, public readonly items: vscode.TreeItem[]) {
    super(
      label,
      items.length > 0
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    if (items.length === 0) {
      this.description = localize("无数据", "No data");
    }
    this.iconPath = new vscode.ThemeIcon("symbol-field");
  }
}

export class FlowPathNodeItem extends vscode.TreeItem {
  constructor(
    label: string,
    public readonly node: FlowPathNode,
    workspaceRoot?: string,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    if (node.file) {
      this.command = {
        command: "patchflow.openFlowLocation",
        title: "打开代码",
        arguments: [node, workspaceRoot],
      };
    }
    this.iconPath = new vscode.ThemeIcon("location");
  }
}
