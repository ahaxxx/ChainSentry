import * as vscode from "vscode";
import * as path from "path";
import {
  ProjectPaths,
  getProjectPaths,
  pathExists,
} from "../context";
import { localize, localizeWithParams } from "../i18n";

class WorkflowSectionItem extends vscode.TreeItem {
  constructor(
    label: string,
    public readonly items: vscode.TreeItem[],
    iconId = "list-selection",
    description?: string,
  ) {
    super(
      label,
      items.length > 0
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.None,
    );
    this.iconPath = new vscode.ThemeIcon(iconId);
    if (description) {
      this.description = description;
      const tooltip = new vscode.MarkdownString();
      tooltip.appendMarkdown(`**${label}**\n\n${description}`);
      this.tooltip = tooltip;
    }
  }
}

export type WorkflowStep = {
  id: string;
  title: string;
  description: string;
  command: string;
  output: (paths: ProjectPaths) => string | string[];
};

export type UtilityCommand = {
  title: string;
  description: string;
  command: string;
  iconId: string;
};

export type WorkflowGroup = {
  id: string;
  label: string;
  iconId: string;
  description?: string;
  stepIds: string[];
};

export type StepStatus = {
  completed: boolean;
  outputs: string[];
};

export type WorkflowStepCommandPayload = {
  stepId: string;
  title: string;
  commandId: string;
  status?: StepStatus;
  projectPath?: string;
};

const WORKFLOW_GROUPS: WorkflowGroup[] = [
  {
    id: "cpg",
    label: "CPG 预处理",
    iconId: "database",
    description: "CPG 构建 + API 预处理",
    stepIds: ["generateCpg", "exportApi", "cleanApi"],
  },
  {
    id: "labeling",
    label: "语义打标",
    iconId: "edit",
    description: "LLM 打标 + 查询生成",
    stepIds: ["labelMethods", "generateQueries"],
  },
  {
    id: "flows",
    label: "数据流分析",
    iconId: "git-merge",
    description: "Flow 提取与清洗",
    stepIds: ["extractFlows", "cleanFlows"],
  },
  {
    id: "analysis",
    label: "多 Agent 审查",
    iconId: "lightbulb",
    description: "LLM 多 Agent 流程与审阅",
    stepIds: ["analyzeFlows"],
  },
];

export const WORKFLOW_STEPS: WorkflowStep[] = [
  {
    id: "generateCpg",
    title: localize("生成 CPG", "Generate CPG"),
    description: localize(
      "使用系统已安装的 joern-parse 构建 CPG",
      "Build CPG via joern-parse installed on your system",
    ),
    command: "patchflow.generateCpg",
    output: (paths) => paths.cpgPath,
  },
  {
    id: "exportApi",
    title: localize("导出 API JSON", "Export API JSON"),
    description: localize(
      "调用 export_api.sc 将 CPG 转为方法列表",
      "Run export_api.sc to convert the CPG into a method list",
    ),
    command: "patchflow.exportApi",
    output: (paths) => paths.apiPath,
  },
  {
    id: "cleanApi",
    title: localize("清洗 API JSON", "Clean API JSON"),
    description: localize(
      "运行 clean_api_json.py 过滤噪声条目",
      "Execute clean_api_json.py to filter noisy entries",
    ),
    command: "patchflow.cleanApi",
    output: (paths) => paths.cleanApiPath,
  },
  {
    id: "labelMethods",
    title: localize("方法打标", "Label Methods"),
    description: localize(
      "调用 LLM 为方法添加 Source/Sink/Neutral 标签",
      "Call LLM to label methods as Source/Sink/Neutral",
    ),
    command: "patchflow.labelMethods",
    output: (paths) => paths.labelsPath,
  },
  {
    id: "generateQueries",
    title: localize("生成查询脚本", "Generate Queries"),
    description: localize(
      "基于标签生成 Joern dataflow 查询",
      "Generate Joern dataflow queries from labels",
    ),
    command: "patchflow.generateQueries",
    output: (paths) => paths.queryPath,
  },
  {
    id: "extractFlows",
    title: localize("提取数据流", "Extract Flows"),
    description: localize(
      "运行生成的查询脚本导出 flows JSON",
      "Run generated queries to export flows JSON",
    ),
    command: "patchflow.extractFlows",
    output: (paths) => paths.flowPath,
  },
  {
    id: "cleanFlows",
    title: localize("清洗数据流", "Clean Flows"),
    description: localize(
      "去噪 flow JSON，输出 *_clean_flows.json",
      "Denoise flow JSON, output *_clean_flows.json",
    ),
    command: "patchflow.cleanFlows",
    output: (paths) => paths.cleanFlowPath,
  },
  {
    id: "analyzeFlows",
    title: localize("Flow LLM 分析", "Flow LLM Analysis"),
    description: localize(
      "对 clean flows 运行 LLM pipeline",
      "Run the LLM pipeline on clean flows",
    ),
    command: "patchflow.analyzeFlows",
    output: (paths) => paths.flowAnalysisPath,
  },
];

const UTILITY_COMMANDS: UtilityCommand[] = [
  {
    title: localize("全流程分析", "Run Full Pipeline"),
    description: localize(
      "一键运行完整 ChainSentry 流程",
      "Execute the entire ChainSentry pipeline",
    ),
    command: "patchflow.runFullPipeline",
    iconId: "rocket",
  },
  {
    title: localize("打开设置", "Open Settings"),
    description: localize(
      "配置 joern 路径、输出目录等",
      "Configure joern paths, output directories, etc.",
    ),
    command: "patchflow.openSettings",
    iconId: "gear",
  },
  {
    title: localize("查看日志", "Show Output"),
    description: localize(
      "打开 ChainSentry 输出面板",
      "Open the ChainSentry output channel",
    ),
    command: "patchflow.showOutput",
    iconId: "output",
  },
];

export class PatchflowTreeProvider
  implements vscode.TreeDataProvider<vscode.TreeItem>
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();

  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (element instanceof WorkflowSectionItem) {
      return element.items;
    }
    if (element) {
      return [];
    }
    const folder = this.getDefaultWorkspaceFolder();
    if (!folder) {
      return [
        this.createInfoItem(
          localize("未检测到工作区", "No workspace detected"),
          localize(
            "请先在 VS Code 中打开一个工作区，然后重试。",
            "Open a workspace in VS Code and try again.",
          ),
        ),
      ];
    }

    const paths = getProjectPaths(folder);
    const statuses = await this.computeStepStatuses(paths);

    const items: vscode.TreeItem[] = [];
    items.push(this.createFullPipelineItem());

    const groups = this.buildWorkflowGroups();
    for (const group of groups) {
      const children = group.stepIds.map((id) => {
        const step = WORKFLOW_STEPS.find((entry) => entry.id === id);
        if (!step) {
          return undefined;
        }
        const status = statuses[step.id] ?? {
          completed: false,
          outputs: [],
        };
        return this.createStepItem(step, status, paths);
      });
      const filtered = children.filter(
        (child): child is vscode.TreeItem => Boolean(child),
      );
      items.push(
        new WorkflowSectionItem(
          group.label,
          filtered,
          group.iconId,
          group.description,
        ),
      );
    }

    items.push(
      new WorkflowSectionItem(
        localize("工具与输出", "Tools & Output"),
        UTILITY_COMMANDS.map((command) => this.createUtilityItem(command)),
        "tools",
        localize("辅助命令与日志出口", "Utility commands & log access"),
      ),
    );
    return items;
  }

  private getDefaultWorkspaceFolder(): vscode.WorkspaceFolder | undefined {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return undefined;
    }
    return folders[0];
  }

  private async computeStepStatuses(paths: ProjectPaths): Promise<
    Record<string, StepStatus>
  > {
    const statuses: Record<string, StepStatus> = {};

    for (const step of WORKFLOW_STEPS) {
      const raw = step.output(paths);
      const outputs = (Array.isArray(raw) ? raw : [raw]).filter(
        (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
      );
      const existence = await Promise.all(outputs.map((target) => pathExists(target)));
      statuses[step.id] = {
        completed: outputs.length > 0 && existence.every(Boolean),
        outputs,
      };
    }

    return statuses;
  }

  private createStepItem(
    step: WorkflowStep,
    status: StepStatus,
    paths: ProjectPaths,
  ): vscode.TreeItem {
    const item = new vscode.TreeItem(step.title, vscode.TreeItemCollapsibleState.None);
    const relativeOutputs = status.outputs
      .map((output) => path.relative(paths.projectPath, output))
      .filter(Boolean);
    const statusLabel = status.completed
      ? localize("完成", "Done")
      : localize("待处理", "Pending");
    const pathHint =
      relativeOutputs.length > 0
        ? relativeOutputs[0]
        : localize("尚未生成目标文件", "No output yet");
    item.description = `${statusLabel} · ${pathHint}`;
    const payload: WorkflowStepCommandPayload = {
      stepId: step.id,
      title: step.title,
      commandId: step.command,
      status,
      projectPath: paths.projectPath,
    };
    item.command = {
      command: "patchflow.executeWorkflowStep",
      title: step.title,
      arguments: [payload],
    };
    item.contextValue = status.completed
      ? "patchflow.step.completed"
      : "patchflow.step.pending";
    item.iconPath = new vscode.ThemeIcon(
      status.completed ? "check" : "circle-large-outline",
      status.completed
        ? new vscode.ThemeColor("testing.iconPassed")
        : new vscode.ThemeColor("disabledForeground"),
    );
    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(`**${step.title}**\n\n`);
    tooltip.appendMarkdown(`${step.description}\n\n`);
    if (relativeOutputs.length > 0) {
      tooltip.appendMarkdown(
        `${
          status.completed
            ? localize("已生成输出", "Generated outputs")
            : localize("目标输出", "Expected outputs")
        }：\n`,
      );
      relativeOutputs.forEach((entry) => tooltip.appendMarkdown(`- \`${entry}\`\n`));
    }
    item.tooltip = tooltip;
    return item;
  }

  private createUtilityItem(command: UtilityCommand): vscode.TreeItem {
    const item = new vscode.TreeItem(
      command.title,
      vscode.TreeItemCollapsibleState.None,
    );
    item.description = command.description;
    item.command = {
      command: command.command,
      title: command.title,
    };
    item.iconPath = new vscode.ThemeIcon(command.iconId);
    item.contextValue = "patchflow.utility";
    return item;
  }

  private createInfoItem(label: string, description?: string): vscode.TreeItem {
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    if (description) {
      item.description = description;
      item.tooltip = description;
    }
    item.iconPath = new vscode.ThemeIcon("info");
    return item;
  }

  private createFullPipelineItem(): vscode.TreeItem {
    const item = new vscode.TreeItem(
      localize("🚀 全流程分析", "🚀 Full Pipeline"),
      vscode.TreeItemCollapsibleState.None,
    );
    item.description = localize(
      "一键运行完整 ChainSentry 流程",
      "Run the entire ChainSentry pipeline",
    );
    item.command = {
      command: "patchflow.runFullPipeline",
      title: localize("运行全流程", "Run full pipeline"),
    };
    item.tooltip = new vscode.MarkdownString(
      localize(
        "**全流程分析**\n\n顺序执行 CPG → API → 标签 → Query → Flow → 分析。",
        "**Full pipeline**\n\nRuns CPG → API → Label → Query → Flow → Analysis.",
      ),
    );
    item.iconPath = new vscode.ThemeIcon("rocket");
    item.contextValue = "patchflow.fullPipeline";
    return item;
  }

  private buildWorkflowGroups(): WorkflowGroup[] {
    return WORKFLOW_GROUPS.map((group) => ({ ...group }));
  }
}
