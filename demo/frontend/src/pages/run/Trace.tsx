import { Empty, Space, Table, Tag, Typography } from "antd";
import type { RunSnapshot, TraceRow } from "../../types";
import type { Go } from "./RunDetail";

function downstream(run: RunSnapshot, id: string) {
  const e = run.artifacts.analysis?.req_edges ?? [];
  const seen: string[] = [];
  const q = [id];
  while (q.length) {
    const n = q.shift()!;
    e.filter((x) => x.from === n).forEach((x) => { if (!seen.includes(x.to)) { seen.push(x.to); q.push(x.to); } });
  }
  return seen;
}

export default function Trace({ run, go }: { run: RunSnapshot; go: Go }) {
  if (!run.trace.length) return <Empty description="需求抽取完成后显示" />;
  const link = (tab: string, id: string) => <a key={id} className="mono" onClick={() => go(tab, id)} style={{ marginRight: 8 }}>{id}</a>;
  return (
    <>
      <Typography.Paragraph type="secondary">需求 → 测试点 → 用例 双向追溯，点击编号定位。需求变更时，按依赖图自动圈定下游回归范围。</Typography.Paragraph>
      <Table<TraceRow>
        size="small"
        rowKey="req_id"
        pagination={false}
        dataSource={run.trace}
        columns={[
          { title: "需求", width: 240, render: (_, t) => <span><a onClick={() => go("req", t.req_id)}>{t.req_id}</a> {t.title}</span> },
          { title: "测试点", render: (_, t) => <Space size={0} wrap>{t.test_points.map((x) => link("tp", x))}</Space> },
          { title: "用例", render: (_, t) => <Space size={0} wrap>{t.cases.map((x) => link("cases", x))}</Space> },
          { title: "下游影响（依赖本需求）", width: 220, render: (_, t) => { const d = downstream(run, t.req_id); return d.length ? d.map((x) => <Tag key={x} color="orange">{x}</Tag>) : <span className="muted">–</span>; } },
        ]}
      />
    </>
  );
}
