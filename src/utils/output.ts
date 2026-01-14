import * as vscode from "vscode";

let outputChannel: vscode.OutputChannel | undefined;

export function getOutputChannel(): vscode.OutputChannel {
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel("ChainSentry");
  }
  return outputChannel;
}

export function ensureOutputChannel(): vscode.OutputChannel {
  const channel = getOutputChannel();
  channel.show(true);
  return channel;
}
