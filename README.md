1## Patchflow CPG Tools（VS Code 插件）

该目录已经重建为 VS Code 插件工程，用于在编辑器内串联 Patchflow 的全流程：生成 CPG → 导出 / 清洗 API JSON → LLM 打标 → 生成 Joern 查询脚本。插件在 Activity Bar 中提供 “Patchflow” 视图（命令按钮 + LLM 配置 Webview），并把所有命令输出集中到 “Patchflow” Output Channel。**在 IDE 中打开一个项目文件夹后，所有命令都会自动对该项目运行，所有中间产物默认为 `patchflow_artifacts/` 下的各子目录。**

### 快速开始

```bash
npm install
npm run compile
```

在 VS Code 中按 `F5`（Run Extension）或使用 `.vscode/launch.json` 的 `extensionHost` 配置，启动 Extension Development Host 即可看到左侧 “Patchflow” 图标。

### 功能 / 命令说明

1. **生成 CPG (`patchflow.generateCpg`)**
   - 自动以当前 workspace 名称作为 Case ID。
   - 读取 `patchflow.joernBinary`（默认 `joern-parse`）、`patchflow.defaultOutputDir`（默认 `patchflow_artifacts/cpg`）以及 `patchflow.joernArgs`。
   - 调用 `joern-parse <workspace> <extraArgs> -o patchflow_artifacts/cpg/<caseId>.bin.zip`，日志写入 Output Channel。
2. **导出 API JSON (`patchflow.exportApi`)**
   - 读取 `patchflow.joernCli`（默认 `joern`），源文件固定为上一命令生成的 `patchflow_artifacts/cpg/<caseId>.bin.zip`。
   - 直接输出到 `patchflow_artifacts/api_json/<caseId>.json`，无需手动输入路径。
3. **清洗 API JSON (`patchflow.cleanApi`)**
   - 调用 `scripts/clean_api_json.py --api-dir patchflow_artifacts/api_json`，自动检查输入文件是否存在并落盘至同目录的 `*.clean.json`。
4. **方法打标 (`patchflow.labelMethods`)**
   - 固定读取 `patchflow_artifacts/api_json/<caseId>.clean.json`，输出到 `patchflow_artifacts/labels/<caseId>_labels.json`。
   - 读取 LLM 配置：用户需在 “LLM 配置” Webview 中保存 `API Base / Model / Key`（保存在 VS Code `globalState`，不会写入磁盘）。
   - TypeScript 内直接调用 OpenAI SDK（可配置 `patchflow.labelMockMode` 切换模拟模式），按照 `patchflow.labelMaxConcurrency` 并发请求，实时展示进度并输出带 `role` / `roleExplanation` 的 JSON。
5. **生成 Joern 查询 (`patchflow.generateQueries`)**
   - 使用 `patchflow.labelOutputDir`（默认 `patchflow_artifacts/labels`）中的 `<caseId>_labels.json`。
   - 通过 `patchflow.queryTemplatePath`（默认 `queries/TEMPLATE.sc`）填充 Source/Sink 正则，写入 `patchflow.queryOutputDir`（默认 `patchflow_artifacts/queries/<caseId>.sc`）。
   - 结果拷贝 Joern CLI 可直接执行。
6. **提取数据流 (`patchflow.extractFlows`)**
   - 读取 `patchflow_artifacts/cpg/<caseId>.bin.zip` 与 `patchflow_artifacts/queries/<caseId>.sc`，运行 `joern --script ...`，输出 `patchflow_artifacts/flows/<caseId>_flows.json`。
   - 运行日志会打印到 Patchflow Output Channel，失败会提示缺失的前置文件。
7. **清洗数据流 (`patchflow.cleanFlows`)**
   - 固定读取 `patchflow_artifacts/flows/<caseId>_flows.json`，在插件内完成去噪（规则与 `scripts/preprocess_flows.py` 一致）。
   - 输出 `patchflow_artifacts/flows/<caseId>_clean_flows.json`，每条记录附带 `cleanPath` 与统计信息 `notes`，方便后续投喂 LLM。
6. **打开设置 (`patchflow.openSettings`)**：打开 VS Code Settings 并聚焦 `patchflow.*` 配置项。
7. **查看日志 (`patchflow.showOutput`)**：聚焦 “Patchflow” Output Channel。

### 侧边栏视图

- **Patchflow Overview**：列出上述命令按钮（按顺序执行即可完成整个流水线）。
- **LLM 配置 Webview**：持久化 API Base / 模型 / Key。任何缺失都会拒绝执行 “方法打标” 命令。为了调试或离线演示，设置 `patchflow.labelMockMode=true` 可进入 deterministic mock 模式，不会产生真实 API 调用。

### 调试提示

在 `.vscode/launch.json` 中使用：

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Run Patchflow Extension",
      "type": "extensionHost",
      "request": "launch",
      "runtimeExecutable": "${execPath}",
      "args": ["--extensionDevelopmentPath=${workspaceFolder}"],
      "outFiles": ["${workspaceFolder}/dist/**/*.js"],
      "preLaunchTask": "npm: compile"
    }
  ]
}
```

按 `F5` 即可在 Extension Development Host 中体验完整 UI。
