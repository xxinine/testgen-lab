import { Badge, Tag, Tooltip, Typography } from "antd";
import {
  CheckCircleOutlined, CloseCircleOutlined, EditOutlined, ExclamationCircleOutlined, FileTextOutlined, LoadingOutlined,
  PauseCircleOutlined, SyncOutlined,
} from "@ant-design/icons";
import dayjs from "dayjs";
import type { CaseStatus, RunState } from "../types";

// 状态色始终配图标 + 文字，不只靠颜色区分
const CASE_STATUS: Record<CaseStatus, { color: string; icon: React.ReactNode; text: string }> = {
  auto_pass: { color: "success", icon: <CheckCircleOutlined />, text: "自动通过" },
  approved: { color: "success", icon: <CheckCircleOutlined />, text: "人工通过" },
  edited: { color: "processing", icon: <EditOutlined />, text: "已修改" },
  need_review: { color: "warning", icon: <ExclamationCircleOutlined />, text: "需复核" },
  rejected: { color: "error", icon: <CloseCircleOutlined />, text: "已驳回" },
  draft: { color: "default", icon: <FileTextOutlined />, text: "草稿" },
};
export const CASE_STATUS_ORDER: CaseStatus[] = ["auto_pass", "approved", "edited", "need_review", "rejected"];
export const caseStatusText = (s: CaseStatus) => CASE_STATUS[s]?.text ?? s;

export function CaseStatusTag({ status }: { status?: CaseStatus }) {
  const s = CASE_STATUS[status ?? "draft"] ?? CASE_STATUS.draft;
  return (
    <Tag color={s.color} icon={s.icon} style={{ marginInlineEnd: 0 }}>
      {s.text}
    </Tag>
  );
}

const RUN_STATE: Record<RunState, { status: "success" | "processing" | "error" | "warning" | "default"; text: string; icon?: React.ReactNode }> = {
  created: { status: "default", text: "已创建" },
  running: { status: "processing", text: "运行中", icon: <SyncOutlined spin /> },
  paused: { status: "warning", text: "已暂停", icon: <PauseCircleOutlined /> },
  done: { status: "success", text: "已完成", icon: <CheckCircleOutlined /> },
  failed: { status: "error", text: "失败", icon: <CloseCircleOutlined /> },
  interrupted: { status: "default", text: "已中断", icon: <ExclamationCircleOutlined /> },
};

export function RunStateTag({ state }: { state: RunState }) {
  const s = RUN_STATE[state] ?? RUN_STATE.created;
  const color = { success: "success", processing: "processing", error: "error", warning: "warning", default: "default" }[s.status];
  return (
    <Tag color={color} icon={s.icon} style={{ marginInlineEnd: 0 }}>
      {s.text}
    </Tag>
  );
}

export function RunStateBadge({ state }: { state: RunState }) {
  const s = RUN_STATE[state] ?? RUN_STATE.created;
  return <Badge status={s.status} text={s.text} />;
}

export function ModelTag({ model }: { model: string }) {
  if (model === "mock") return <Tag>规则引擎</Tag>;
  return (
    <Tag color="blue" bordered={false}>
      {model}
    </Tag>
  );
}

export const fmtTime = (ts?: number) => (ts ? dayjs(ts * 1000).format("MM-DD HH:mm") : "–");
export const pct = (v?: number | null) => (v == null ? "–" : `${Math.round(v * 100)}%`);

export function Mono({ children }: { children: React.ReactNode }) {
  return <Typography.Text code style={{ fontSize: 12 }}>{children}</Typography.Text>;
}

export function Spin({ text }: { text?: string }) {
  return (
    <span style={{ color: "var(--ink-2)" }}>
      <LoadingOutlined style={{ marginRight: 6 }} />
      {text}
    </span>
  );
}

export function Hint({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <Tooltip title={title}>
      <span style={{ borderBottom: "1px dashed var(--ink-3)", cursor: "help" }}>{children}</span>
    </Tooltip>
  );
}

/** 单系列横向条：值 + 标签都用文字色，条只承载量；悬停给出完整信息 */
export function MeterBar({ label, value, max = 1, text, tip }: { label: string; value: number; max?: number; text: React.ReactNode; tip?: string }) {
  const w = max > 0 ? Math.max(0, Math.min(1, value / max)) * 100 : 0;
  return (
    <Tooltip title={tip ?? label} placement="topLeft">
      <div className="meter">
        <span className="meter-label">{label}</span>
        <span className="meter-track">
          <span className="meter-fill" style={{ width: `${w}%` }} />
        </span>
        <span className="meter-value">{text}</span>
      </div>
    </Tooltip>
  );
}

/** 信号层级色（与依赖分析的 0-电源/1-服务/2-请求/3-反馈 对应） */
export const LAYER_COLOR: Record<string, string> = { "0": "#2a78d6", "1": "#eb6834", "2": "#1baf7a", "3": "#eda100" };
export const LAYER_NAME: Record<string, string> = { "0": "电源", "1": "服务", "2": "请求", "3": "反馈" };

export function SignalChip({ name, layer, extra }: { name: string; layer?: string; extra?: React.ReactNode }) {
  const c = layer ? LAYER_COLOR[layer[0]] : undefined;
  return (
    <span className="sig" style={{ borderLeftColor: c ?? "#c9c8c3" }}>
      {name}
      {extra ? <span className="sig-extra">{extra}</span> : null}
    </span>
  );
}
