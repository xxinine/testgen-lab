import { useEffect } from "react";
import { Alert, Card, Empty, Space, Tag, Tooltip, Typography } from "antd";
import { SignalChip } from "../../components/common";
import type { RunSnapshot } from "../../types";

const ROLE_CN: Record<string, string> = { precondition: "前置", request: "请求", feedback: "反馈", input: "输入" };

export function layerOf(run: RunSnapshot, sig: string) {
  for (const so of run.artifacts.analysis?.signal_orders ?? []) {
    const l = so.layers[sig];
    if (l && /^\d/.test(l)) return l;
  }
  return undefined;
}

export default function Requirements({ run, hl }: { run: RunSnapshot; hl?: string }) {
  const reqs = run.artifacts.requirements;
  useEffect(() => { if (hl) document.getElementById(`req-${hl}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }, [hl]);
  if (!reqs) return <Empty description="需求抽取完成后显示" />;
  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      {reqs.map((r) => (
        <Card
          key={r.id}
          id={`req-${r.id}`}
          size="small"
          style={hl === r.id ? { borderColor: "#e0b040", background: "#fffbf0" } : undefined}
          title={<Space><Typography.Text strong>{r.id}</Typography.Text><span>{r.title}</span><Tag color={r.priority === "P0" ? "red" : "default"}>{r.priority}</Tag><Tag bordered={false}>{r.doc_type}</Tag>{r.in_scope === false && <Tooltip title="其它业务线文档中的需求：作为上下文参与理解，本任务不为其生成用例"><Tag color="default">上下文</Tag></Tooltip>}</Space>}
          extra={<span className="muted">{r.source_ref}</span>}
        >
          <Typography.Paragraph style={{ marginBottom: 8 }}>{r.description}</Typography.Paragraph>
          {r.depends_on.length > 0 && <div style={{ marginBottom: 6 }}><span className="muted">依赖需求：</span>{r.depends_on.map((d) => <Tag key={d}>{d}</Tag>)}</div>}
          {!!r.related_to?.length && <div style={{ marginBottom: 6 }}><span className="muted">关联需求（其它文档中的同一功能）：</span>{r.related_to.map((d) => <Tag key={d} color="blue" bordered={false}>{d}</Tag>)}</div>}
          {r.signals.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              <span className="muted">信号：</span>
              {r.signals.map((s) => <SignalChip key={s.name} name={s.value ? `${s.name}=${s.value}` : s.name} layer={layerOf(run, s.name)} extra={ROLE_CN[s.role]} />)}
            </div>
          )}
          <div className="muted">验收标准：</div>
          <ol className="list-tight">{r.acceptance.map((x, i) => <li key={i}>{x}</li>)}</ol>
          {r.ambiguities.length > 0 && (
            <Alert style={{ marginTop: 8 }} type="warning" showIcon message="待澄清" description={<ul className="list-tight">{r.ambiguities.map((x, i) => <li key={i}>{x}</li>)}</ul>} />
          )}
        </Card>
      ))}
    </Space>
  );
}
