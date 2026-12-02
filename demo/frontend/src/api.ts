import { useQuery } from "@tanstack/react-query";
import type {
  ChatAction, EvalDetail, EvalJob, EvalReportRow, GoldenSet, Health, ReviewVerdict, MemoryData, ModelInfo, Profile, RunSnapshot, RunSummary, StageKey, TestCase,
} from "./types";

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const data = await r.json().catch(() => ({}));
  if (!r.ok || (data && typeof data === "object" && "error" in data && data.error)) {
    throw new Error((data as { error?: string }).error || `HTTP ${r.status}`);
  }
  return data as T;
}
const post = <T,>(url: string, body: unknown) =>
  req<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const api = {
  health: () => req<Health>("/api/health"),
  profiles: () => req<Profile[]>("/api/profiles"),
  models: () => req<{ default: string; models: ModelInfo[]; endpoints: string[] }>("/api/models"),
  pingModel: (id: string) => post<{ ok: boolean; latency_ms: number; region?: string; error?: string }>(`/api/models/${id}/ping`, {}),
  samples: () => req<string[]>("/api/samples"),
  runs: () => req<RunSummary[]>("/api/runs"),
  run: (id: string) => req<RunSnapshot>(`/api/runs/${id}`),
  createRun: (body: {
    profile: string; model: string; samples: string[]; uploads: { name: string; b64: string; doc_type?: string }[]; pause_after: StageKey[];
  }) => post<{ id: string }>("/api/runs", body),
  control: (id: string, action: "pause" | "resume" | "rerun", extra: { stage?: StageKey; feedback?: string } = {}) =>
    post<{ ok: boolean }>(`/api/runs/${id}/control`, { action, ...extra }),
  chat: (id: string, msg: string) => post<{ reply: string; actions: ChatAction[] }>(`/api/runs/${id}/chat`, { msg }),
  compare: (id: string, req_id: string) => post<{ ok: boolean }>(`/api/runs/${id}/compare`, { req_id }),
  updateCase: (id: string, caseId: string, action: "edit" | "approve" | "reject", reason = "", patch?: Partial<TestCase>) =>
    post<TestCase>(`/api/runs/${id}/cases/${caseId}`, { action, reason, patch }),
  exportUrl: (id: string) => `/api/runs/${id}/export.csv`,
  memory: () => req<MemoryData>("/api/memory"),
  addRule: (scope: string, rule: string) => post<{ id: number }>("/api/memory/rules", { scope, rule }),
  deleteRule: (id: number) => req<{ ok: boolean }>(`/api/memory/rules/${id}`, { method: "DELETE" }),
  evalReports: () => req<{ reports: EvalReportRow[]; jobs: EvalJob[]; golden: string[] }>("/api/eval/reports"),
  evalReport: (name: string) =>
    req<{ results: EvalDetail[]; reviews: Record<string, Record<string, { verdict: ReviewVerdict; ts: number }>> }>(`/api/eval/reports/${name}`),
  reviewPoint: (report: string, golden: string, point_id: string, verdict: ReviewVerdict | "clear") =>
    post<{ ok: boolean }>(`/api/eval/reports/${report}/review`, { golden, point_id, verdict }),
  runEval: (model: string, golden: string[]) => post<{ id: string }>("/api/eval/run", { model, golden }),
  evalGolden: () => req<GoldenSet[]>("/api/eval/golden"),
};

// ---------------------------------------------------------------- hooks（静态数据长缓存，运行态短轮询）
export const useHealth = () => useQuery({ queryKey: ["health"], queryFn: api.health, staleTime: 60_000 });
export const useProfiles = () => useQuery({ queryKey: ["profiles"], queryFn: api.profiles, staleTime: 60_000 });
export const useModels = () => useQuery({ queryKey: ["models"], queryFn: api.models, staleTime: 60_000 });
export const useRuns = (poll = true) =>
  useQuery({ queryKey: ["runs"], queryFn: api.runs, refetchInterval: poll ? 3000 : false });
export const useRun = (id?: string) =>
  useQuery({
    queryKey: ["run", id],
    queryFn: () => api.run(id!),
    enabled: !!id,
    // 运行中 / 对比中 1s 轮询；结束后放缓
    refetchInterval: (q) => {
      const d = q.state.data;
      if (!d) return 1500;
      return d.state === "running" || d.compare?.state === "running" ? 1000 : 5000;
    },
  });
export const useMemory = () => useQuery({ queryKey: ["memory"], queryFn: api.memory });
