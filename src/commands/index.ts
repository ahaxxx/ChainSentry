import * as vscode from "vscode";

import {
  openFlowLocationCommand,
  editFlowNoteCommand,
  generateCpgCommand,
  exportApiCommand,
  cleanApiCommand,
  generateQueriesCommand,
  extractFlowsCommand,
  cleanFlowsCommand,
  analyzeFlowsCommand,
  runFullPipelineCommand,
  labelMethodsCommand,
  openSettingsCommand,
  showOutputCommand,
  executeWorkflowStepCommand,
  attachTreeProvider,
  attachRiskTreeProvider,
  showFlowDetailCommand,
  restorePreviousEditorCommand,
} from "../adapters/commands";
import { PatchflowTreeProvider } from "../views/workflowTree";
import { FlowReviewTreeProvider } from "../views/flowReviewTree";

type RegisterCommandsOptions = {
  treeProvider: PatchflowTreeProvider;
  riskProvider: FlowReviewTreeProvider;
};

export function registerCommands(
  context: vscode.ExtensionContext,
  options: RegisterCommandsOptions,
): void {
  attachTreeProvider(options.treeProvider);
  attachRiskTreeProvider(options.riskProvider);
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "patchflow.generateCpg",
      generateCpgCommand,
    ),
    vscode.commands.registerCommand("patchflow.exportApi", exportApiCommand),
    vscode.commands.registerCommand("patchflow.cleanApi", cleanApiCommand),
    vscode.commands.registerCommand(
      "patchflow.generateQueries",
      generateQueriesCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.extractFlows",
      extractFlowsCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.cleanFlows",
      cleanFlowsCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.analyzeFlows",
      analyzeFlowsCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.runFullPipeline",
      runFullPipelineCommand,
    ),
    vscode.commands.registerCommand("patchflow.labelMethods", labelMethodsCommand),
    vscode.commands.registerCommand(
      "patchflow.openSettings",
      openSettingsCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.showOutput",
      showOutputCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.executeWorkflowStep",
      executeWorkflowStepCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.openFlowLocation",
      openFlowLocationCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.editFlowNote",
      editFlowNoteCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.showFlowDetail",
      showFlowDetailCommand,
    ),
    vscode.commands.registerCommand(
      "patchflow.restorePreviousLocation",
      restorePreviousEditorCommand,
    ),
  );
}
