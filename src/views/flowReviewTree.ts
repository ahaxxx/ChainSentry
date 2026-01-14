import * as vscode from "vscode";
import * as path from "path";
import { promises as fs } from "fs";
import { FlowAnalysisRecord, FlowPathNode } from "../flows/types";
import { getProjectPaths, getStoredReviewNotes } from "../context";
import { localize, localizeWithParams } from "../i18n";
import { FlowWithNote } from "./flowReview/types";
import {
  FlowDetailGroupItem,
  FlowNoteItem,
  FlowPathNodeItem,
  FlowTreeItem,
} from "./items/flowItems";

export class FlowReviewTreeProvider
  implements vscode.TreeDataProvider<vscode.TreeItem>
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private cachedFlows: FlowWithNote[] = [];

  private workspaceRoot: string | undefined;

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  updateFlowNote(flowId: string, note: string | undefined): void {
    const target = this.cachedFlows.find((flow) => flow.flowId === flowId);
    if (!target) {
      return;
    }
    if (note && note.trim()) {
      target.note = note.trim();
    } else {
      delete target.note;
    }
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (element instanceof FlowTreeItem) {
      return this.buildFlowChildren(element.flow);
    }
    if (element instanceof FlowDetailGroupItem) {
      return element.items;
    }
    return this.loadFlowItems();
  }

  private async loadFlowItems(): Promise<vscode.TreeItem[]> {
    const folder = this.getDefaultWorkspaceFolder();
    if (!folder) {
      return [this.createInfoItem("未检测到工作区", "请先在 VS Code 中打开项目。")];
    }
    this.workspaceRoot = folder.uri.fsPath;
    const paths = getProjectPaths(folder);
    let parsed: unknown;
    try {
      const raw = await fs.readFile(paths.flowAnalysisPath, "utf-8");
      parsed = JSON.parse(raw);
    } catch {
      return [
        this.createInfoItem(
          "未找到 Flow 分析结果",
          "请先运行 “Flow LLM 分析”。",
        ),
      ];
    }
    if (!Array.isArray(parsed)) {
      return [this.createInfoItem("Flow 分析文件格式不正确。")];
    }
    const storedNotes = getStoredReviewNotes();
    const flows = (parsed as FlowAnalysisRecord[]).filter(
      (flow) =>
        flow.analysis?.summary?.isVulnerable ||
        flow.analysis?.decision?.hasVulnerability,
    );
    if (flows.length === 0) {
      return [this.createInfoItem("暂无模型判定的高风险 flow。")];
    }
    const flowsWithNotes = flows.map<FlowWithNote>((flow) => {
      const note = flow.flowId ? storedNotes[flow.flowId] : undefined;
      const autoReviewNote = this.buildAutoReviewNote(flow);
      return {
        ...flow,
        note,
        autoReviewNote: autoReviewNote || undefined,
      };
    });
    this.cachedFlows = flowsWithNotes;
    flowsWithNotes.sort((a, b) => this.sortBySeverity(a, b));
    return flowsWithNotes.map(
      (flow) => new FlowTreeItem(flow, this.getSeverityLabel(flow) ?? "Unknown"),
    );
  }

  private getDefaultWorkspaceFolder():
    | vscode.WorkspaceFolder
    | undefined {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return undefined;
    }
    return folders[0];
  }

  private createInfoItem(label: string, description?: string): vscode.TreeItem {
    const item = new vscode.TreeItem(
      label,
      vscode.TreeItemCollapsibleState.None,
    );
    item.description = description;
    item.iconPath = new vscode.ThemeIcon("info");
    return item;
  }

  private sortBySeverity(a: FlowAnalysisRecord, b: FlowAnalysisRecord): number {
    const order: Record<string, number> = {
      critical: 0,
      high: 1,
      medium: 2,
      low: 3,
    };
    const sa =
      order[
        (this.getSeverityLabel(a) ?? "medium").toLowerCase() as keyof typeof order
      ] ?? 4;
    const sb =
      order[
        (this.getSeverityLabel(b) ?? "medium").toLowerCase() as keyof typeof order
      ] ?? 4;
    if (sa !== sb) {
      return sa - sb;
    }
    return (
      (b.analysis?.decision?.evidence?.length ?? 0) -
      (a.analysis?.decision?.evidence?.length ?? 0)
    );
  }

  private getSeverityLabel(flow: FlowAnalysisRecord): string | undefined {
    return flow.analysis?.decision?.severity ?? flow.analysis?.summary?.type;
  }

  private buildFlowChildren(flow: FlowWithNote): vscode.TreeItem[] {
    const items: vscode.TreeItem[] = [];
    const summaryItems: vscode.TreeItem[] = [];

    if (flow.analysis?.summary?.explanation) {
      summaryItems.push(
        this.createLeafItem(
          localize("模型解释", "Model Explanation"),
          flow.analysis.summary.explanation,
        ),
      );
    }
    if (flow.analysis?.decision?.rootCause) {
      summaryItems.push(
        this.createLeafItem(
          localize("根因", "Root Cause"),
          flow.analysis.decision.rootCause,
        ),
      );
    }
    if (flow.analysis?.schema) {
      summaryItems.push(
        this.createLeafItem("Schema", flow.analysis.schema),
      );
    }
    items.push(
      new FlowDetailGroupItem(
        localize("关键信息", "Key Details"),
        summaryItems,
      ),
    );

    const evidenceItems =
      (flow.analysis?.decision?.evidence ?? []).map((text, index) =>
        this.createLeafItem(
          localizeWithParams(
            "证据 #{index}",
            "Evidence #{index}",
            { index: index + 1 },
          ),
          text,
          "debug-breakpoint",
        ),
      );
    items.push(
      new FlowDetailGroupItem(
        localizeWithParams(
          "证据线索 ({count})",
          "Evidence Cues ({count})",
          { count: evidenceItems.length },
        ),
        evidenceItems,
      ),
    );

    const missingValidations =
      flow.analysis?.decision?.missingValidation?.map((text, index) =>
        this.createLeafItem(
          localizeWithParams(
            "缺失校验 #{index}",
            "Missing validation #{index}",
            { index: index + 1 },
          ),
          text,
          "question",
        ),
      ) ?? [];
    if (missingValidations.length > 0) {
      items.push(
        new FlowDetailGroupItem(
          localizeWithParams(
            "缺失校验 ({count})",
            "Missing Validation ({count})",
            { count: missingValidations.length },
          ),
          missingValidations,
        ),
      );
    }

    const unknownCodeLabel = localize("(unknown)", "(unknown)");
    const pathNodes = (flow.cleanPathNodes ?? []).map(
      (node, index) =>
        new FlowPathNodeItem(
          `${index + 1}. ${node.code ?? unknownCodeLabel} (${this.formatLocation(node)})`,
          node,
          this.workspaceRoot,
        ),
    );
    items.push(
      new FlowDetailGroupItem(
        localizeWithParams(
          "路径节点 ({count})",
          "Path Nodes ({count})",
          { count: pathNodes.length },
        ),
        pathNodes,
      ),
    );

    const noteItems: vscode.TreeItem[] = [];
    noteItems.push(
      new FlowNoteItem(
        {
          flowId: flow.flowId,
          src: flow.src,
          sink: flow.sink,
          note: flow.note,
          autoNote: flow.autoReviewNote,
        },
        flow.note,
        false,
      ),
    );
    if (flow.autoReviewNote) {
      noteItems.push(
        new FlowNoteItem(
          {
            flowId: flow.flowId,
            autoNote: flow.autoReviewNote,
          },
          flow.autoReviewNote,
          true,
        ),
      );
    }
    items.push(
      new FlowDetailGroupItem(
        localizeWithParams(
          "审查笔记 ({count})",
          "Review Notes ({count})",
          { count: noteItems.length },
        ),
        noteItems,
      ),
    );

    return items;
  }

  private buildAutoReviewNote(flow: FlowAnalysisRecord): string {
    const decision = flow.analysis?.decision;
    const summary = flow.analysis?.summary;
    const parts: string[] = [];
    const append = (label: string, value?: string | string[]) => {
      if (!value || (Array.isArray(value) && value.length === 0)) {
        return;
      }
      const text = Array.isArray(value) ? value.join(", ") : value;
      parts.push(
        localizeWithParams("{label}：{value}", "{label}: {value}", {
          label,
          value: text,
        }),
      );
    };
    if (decision?.vulnerabilityType) {
      append(localize("类型", "Type"), decision.vulnerabilityType);
    }
    if (decision?.severity) {
      append(localize("严重度", "Severity"), decision.severity);
    }
    if (decision?.rootCause) {
      append(localize("根因", "Root Cause"), decision.rootCause);
    }
    append(
      localize("缺失校验", "Missing Validation"),
      decision?.missingValidation,
    );
    if (decision?.fixHint) {
      append(localize("修复建议", "Fix Hint"), decision.fixHint);
    }
    if (decision?.notes) {
      parts.push(decision.notes);
    }
    if (summary?.explanation) {
      append(localize("说明", "Explanation"), summary.explanation);
    }
    return parts.join(" | ");
  }

  private createLeafItem(
    label: string,
    value: string,
    iconId = "comment",
  ): vscode.TreeItem {
    const fullLabel = value
      ? localizeWithParams("{label}：{value}", "{label}: {value}", {
          label,
          value,
        })
      : label;
    const item = new vscode.TreeItem(
      fullLabel,
      vscode.TreeItemCollapsibleState.None,
    );
    item.tooltip = value;
    item.iconPath = new vscode.ThemeIcon(iconId);
    return item;
  }

  private formatLocation(node: FlowPathNode): string {
    if (!node.file) {
      return localize("未知位置", "unknown location");
    }
    const fileName = path.basename(node.file);
    return node.line ? `${fileName}:${node.line}` : fileName;
  }
}
