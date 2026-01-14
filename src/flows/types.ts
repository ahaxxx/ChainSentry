export type FlowControlInfo = {
  code?: string;
  file?: string;
  line?: number;
  type?: string;
};

export type FlowPathNode = {
  id?: string;
  code?: string;
  file?: string;
  line?: number;
  type?: string;
  method?: string;
  controls?: FlowControlInfo[];
};

export type FlowPathEntry = {
  token: string;
  node: FlowPathNode;
};

export type FlowRecord = {
  src?: string;
  srcLoc?: string;
  sink?: string;
  sinkLoc?: string;
  path?: FlowPathNode[] | string[];
  pathNodes?: FlowPathNode[];
  cleanPath?: string[];
  cleanPathNodes?: FlowPathNode[];
  [key: string]: unknown;
};

export type CleanedFlowRecord = {
  src: string;
  srcLoc?: string;
  sink: string;
  sinkLoc?: string;
  cleanPath: string[];
  cleanPathNodes?: FlowPathNode[];
  notes: string;
};

export type CleanFlowResult = {
  cleanPath: string[];
  cleanPathNodes: FlowPathNode[];
  notes: string;
};

export type FlowSemanticSignature = {
  source: string;
  sourceLocation: string;
  sink: string;
  sinkLocation: string;
  transforms: string[];
  checks: string[];
  sanitized: boolean;
  risk: string;
  notes: string;
};

export type FlowDecisionDetails = {
  hasVulnerability: boolean;
  vulnerabilityType: string;
  rootCause: string;
  evidence: string[];
  missingValidation: string[];
  exploitation: string;
  severity: string;
  fixHint: string;
  notes: string;
};

export type FlowDecisionSummary = {
  isVulnerable: boolean;
  type: string;
  explanation: string;
};

export type FlowAnalysisResult = {
  flowId: string;
  fss: FlowSemanticSignature;
  schema: string;
  decision: FlowDecisionDetails;
  summary: FlowDecisionSummary;
};

export type FlowAnalysisRecord = FlowRecord & {
  flowId?: string;
  analysis?: FlowAnalysisResult;
  analysisError?: string;
};

export type FlowPathSummary = {
  length: number;
  head: string[];
  tail: string[];
};

export type FlowPromptPayload = {
  src: string;
  srcLoc?: string;
  sink: string;
  sinkLoc?: string;
  cleanPath: string[];
  pathSummary: FlowPathSummary;
  notes?: string;
};
