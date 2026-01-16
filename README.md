## ChainSentry: IDE Companion for the *Flow Risk Review* Study

This repository hosts the VS Code instrumentation that accompanies our paper on automated flow risk review. The extension operationalizes every experimental step—graph extraction, API summarization, agent‑based labeling, and Joern query synthesis—so that reviewers can reproduce the evaluation pipeline directly inside the IDE.

### Abstract

ChainSentry embeds the full research workflow into VS Code: we parse codebases into Code Property Graphs (CPGs), export and sanitize API metadata, orchestrate LLM agents for labeling/flow reasoning, and surface interactive flow evidence with code navigation and editor annotations. The plugin serves both as our experiment harness and as a reference implementation for practitioners exploring multi-agent risk review tooling.

### Repository Layout

- `src/` – TypeScript implementation of the extension, including adapters for Joern, LLM agents, and the risk review webviews.
- `scripts/` – Python/Scala helpers referenced in the appendix (API cleaning, flow preprocessing).
- `patchflow_artifacts/` – Default workspace output root for intermediate datasets cited in the paper.
- `docs/` – Supplementary figures and experiment notes (mirrors the paper’s appendix references).

### Reproducing the Pipeline

```bash
npm install
npm run compile
```

Launch the Extension Development Host via VS Code `F5`. The *ChainSentry Ops* activity-bar view exposes the sequential pipeline commands used in the experiments. For each workspace, intermediate artifacts default to `patchflow_artifacts/<stage>/` and can be inspected directly.

| Stage | Command ID | Research Role |
| --- | --- | --- |
| CPG generation | `chainsentry.generateCpg` | Builds the baseline graph corpus (§3.1) |
| API export/clean | `chainsentry.exportApi`, `chainsentry.cleanApi` | Produces the API summaries used in labeling (§3.2) |
| Agent labeling | `chainsentry.labelMethods` | Executes the single-agent classifier (1× agent) |
| Flow extraction/cleaning | `chainsentry.extractFlows`, `chainsentry.cleanFlows` | Generates the flow datasets cited in Table 2 |
| Query synthesis | `chainsentry.generateQueries` | Materializes Joern scripts for replay experiments |
| Flow analysis | `chainsentry.analyzeFlows` | Runs the 3-agent chain used for qualitative study |

All commands stream logs to the dedicated “ChainSentry” output channel, matching the logging protocol described in §4 of the paper.

### Configuration & Webviews

- **Agent Pipeline Settings** – captures `API Base`, `Model`, `Key`, and concurrency parameters; the UI mirrors Appendix B’s hyperparameter grid. Settings persist per-user via VS Code `globalState` (no plaintext secrets written to disk).
- **Risk Review Panel** – reproduces the interactive flow notebook from Figure 5, including flow detail webview, node timeline, and side-by-side code reveal.

### Experimental Notes

1. **Deterministic Mode** – set `chainsentry.labelMockMode=true` to replay results without external LLM calls (used for ablation in Table 4).
2. **Workspace Naming** – the workspace directory name is treated as the `caseId`, aligning with the dataset splits cited in §3.
3. **Output Inspection** – every stage emits JSON artefacts that correspond to the shared supplementary bundle. Pointing the plugin at the provided benchmark repositories will regenerate the metrics reported in the paper.


### Troubleshooting / Dev Environment

The default `.vscode/launch.json` contains an `extensionHost` target that mirrors our experiment setup (pre-launch task `npm: compile`, output dir `dist/**/*.js`). Use the standard VS Code debugger to step through pipeline stages or extend the agent prompts under `src/prompts.ts`.

For questions or dataset access requests, open an issue referencing the relevant section/figure from the paper so we can map it back to the corresponding ChainSentry component.
