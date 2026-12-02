// 与后端 server.py / core/* 的数据结构一一对应

export type StageKey = "ingest" | "extract" | "analyze" | "design" | "generate" | "review";
export type StageStatus = "pending" | "running" | "done" | "failed";
export type RunState = "created" | "running" | "paused" | "done" | "failed" | "interrupted";
export type CaseStatus = "auto_pass" | "need_review" | "approved" | "rejected" | "edited" | "draft";

export interface Health {
  default_model: string;
  auth: { mode: string; scope: string };
  endpoints: Record<string, string>;
  stages: { key: StageKey; name: string }[];
}

export interface ModelInfo {
  id: string;
  label: string;
  vendor: string;
  region: string;
  note: string;
  available: boolean;
}

export interface ConformanceRule {
  field: "preconditions" | "steps" | "expected";
  pattern: string;
  desc: string;
}

export interface Profile {
  id: string;
  name: string;
  domain: string;
  doc_types?: string[];
  focus?: string;
  test_methods: string[];
  must_cover_methods?: string[];
  precondition_template: string[];
  step_style: string;
  expected_style: string;
  priority_rule: string;
  conformance?: ConformanceRule[];
  extra_rules?: string[];
  required_fields: string[];
  prompt: string;
}

export interface Signal {
  name: string;
  value: string;
  role: "precondition" | "request" | "feedback" | "input";
}

export interface Requirement {
  id: string;
  title: string;
  description: string;
  doc_type: string;
  priority: string;
  depends_on: string[];
  signals: Signal[];
  signal_sequences: string[][];
  acceptance: string[];
  source_ref: string;
  ambiguities: string[];
  related_to?: string[];
  in_scope?: boolean;
}

export interface Issue {
  type: string;
  target: string;
  detail: string;
}

export interface SignalOrder {
  req_id: string;
  order: string[];
  layers: Record<string, string>;
  inherited_from?: string[];
}

export interface Analysis {
  req_order: string[];
  req_levels: Record<string, number>;
  req_edges: { from: string; to: string }[];
  signal_orders: SignalOrder[];
  issues: Issue[];
}

export interface TestPoint {
  tp_id: string;
  req_id: string;
  method: string;
  point: string;
  acceptance_ref: string;
  priority: string;
}

export interface Review {
  hard_errors: string[];
  scores: { correctness: number; executability: number; observability: number; comment: string };
  score: number;
}

export interface TestCase {
  case_id: string;
  title: string;
  req_ids: string[];
  tp_ids: string[];
  priority: string;
  test_method: string;
  preconditions: string[];
  steps: string[];
  expected: string[];
  status?: CaseStatus;
  review?: Review;
  reject_reason?: string;
}

export interface ProfileReport {
  profile_id: string;
  profile_name: string;
  n_cases: number;
  method_dist: Record<string, number>;
  method_other: number;
  method_ok_rate: number;
  rules: (ConformanceRule & { pass: number; total: number; rate: number })[];
  conformance_rate: number;
  must_cover: string[];
  must_cover_missing: { req_id: string; missing: string[] }[];
  must_cover_rate: number;
}

export interface DocInfo {
  source: string;
  fmt: string;
  doc_type: string;
  text: string;
  table?: Record<string, string>[] | null;
  media_type?: string | null;
  meta?: Record<string, unknown>;
}

export interface Usage {
  calls: number;
  input: number;
  output: number;
  reasoning: number;
}

export interface CompareResult {
  state: "running" | "done" | "failed";
  error?: string;
  profile_name?: string;
  test_points?: TestPoint[];
  cases?: TestCase[];
  report?: ProfileReport;
  seconds?: number;
  usage?: Usage;
  focus?: string[];
  focus_titles?: string[];
}

export interface Compare {
  req_id: string;
  title: string;
  model: string;
  state: "running" | "done" | "failed";
  profiles: string[];
  results: Record<string, CompareResult>;
}

export interface TraceRow {
  req_id: string;
  title: string;
  source: string;
  test_points: string[];
  cases: string[];
  covered_acceptance: string[];
  total_acceptance: number;
}

export interface RunEvent {
  ts: string;
  level: "info" | "warn" | "error";
  msg: string;
}

export interface Artifacts {
  docs?: DocInfo[];
  requirements?: Requirement[];
  analysis?: Analysis;
  test_points?: TestPoint[];
  cases?: TestCase[];
  profile_report?: ProfileReport;
}

export interface RunSnapshot {
  id: string;
  name: string;
  created_at: number;
  state: RunState;
  profile: string;
  profile_id: string;
  mode: "real" | "mock";
  model: string;
  compare: Compare | null;
  status: Record<StageKey, StageStatus>;
  stage_cn: Record<StageKey, string>;
  events: RunEvent[];
  artifacts: Artifacts;
  trace: TraceRow[];
}

export interface RunSummary {
  id: string;
  name: string;
  created_at: number;
  state: RunState;
  model: string;
  profile_id: string;
  profile: string;
  stage: StageKey | null;
  stage_cn: string;
  n_docs: number;
  n_reqs: number;
  n_tps: number;
  n_cases: number;
  case_status: Partial<Record<CaseStatus, number>>;
  n_issues: number;
  conformance_rate?: number | null;
}

export interface Rule {
  id: number;
  scope: string;
  rule: string;
  source: string;
  ts: number;
}

export interface Decision {
  run_id: string;
  target: string;
  action: string;
  reason: string;
  ts: number;
}

export interface MemoryData {
  rules: Rule[];
  decisions: Decision[];
  stats: { rules: number; cases: number; decisions: Record<string, number> };
}

export interface EvalReportRow {
  report: string;
  created_at: number;
  golden: string;
  model: string;
  error?: string;
  n_cases?: number;
  accuracy?: number;
  tp_recall?: number;
  conformance?: number;
  metrics: Record<string, number | null>;
  missed_points: string[];
  coverage_judge?: CoverageJudge | null;
  review?: { judged: number; reviewed: number; agree: number; agreement: number | null };
}

export interface CoverageJudge {
  model: string;
  self_judge: boolean;
  keyword_hits: number;
  llm_checked: number;
  llm_hits: number;
}

export interface JudgedPoint {
  id: string;
  req: string;
  desc: string;
  must_contain: string[];
  covered: boolean;
  method: "keyword" | "llm";
  case_ids: string[];
  evidence: string;
  cases: { case_id: string; title: string; preconditions: string[]; steps: string[]; expected: string[] }[];
}

export type ReviewVerdict = "agree" | "disagree";

export interface GoldenPoint {
  id: string;
  req: string;
  desc: string;
  must_contain: string[];
}

export interface GoldenSet {
  id: string;
  name: string;
  desc: string;
  profile: string;
  inputs: string[];
  golden_requirements: string[];
  golden_req_order_constraints: [string, string][];
  golden_signal_orders: Record<string, string[]>;
  golden_points: GoldenPoint[];
  counts: { requirements: number; points: number; order_constraints: number; signal_orders: number };
}

export interface EvalJob {
  id: string;
  model: string;
  golden?: string[];
  state: "running" | "done" | "failed";
  started_at: number;
  finished_at?: number;
  output: string;
}

export interface EvalDetail {
  id: string;
  mode: string;
  model: string;
  n_cases: number;
  error?: string;
  missed_points: string[];
  low_quality_cases: { case_id: string; errors: string[]; score: number }[];
  judged_points?: JudgedPoint[];
  coverage_judge?: CoverageJudge;
  [layer: string]: unknown;
}

export interface ChatAction {
  tool: string;
  input: Record<string, unknown>;
  result: string;
}
