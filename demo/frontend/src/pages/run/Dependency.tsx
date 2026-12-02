import { Card, Empty, List, Space, Table, Tag, Typography } from "antd";
import { LAYER_COLOR, LAYER_NAME, SignalChip } from "../../components/common";
import type { RunSnapshot, SignalOrder } from "../../types";
import type { Go } from "./RunDetail";

/** 需求依赖图：按拓扑层级分列，同层纵向排布；节点上的 #序号 = 设计 / 执行顺序 */
function DepGraph({ run, go }: { run: RunSnapshot; go: Go }) {
  const an = run.artifacts.analysis!;
  const reqs = run.artifacts.requirements ?? [];
  const byL: Record<number, typeof reqs> = {};
  reqs.forEach((r) => (byL[an.req_levels[r.id] ?? 0] ??= []).push(r));
  const W = 190, H = 58, GX = 80, GY = 18;
  const pos: Record<string, { x: number; y: number }> = {};
  Object.entries(byL).forEach(([l, rs]) => rs.forEach((r, i) => (pos[r.id] = { x: 20 + Number(l) * (W + GX), y: 20 + i * (H + GY) })));
  const cols = Object.keys(byL).length;
  const rows = Math.max(1, ...Object.values(byL).map((x) => x.length));
  return (
    <div style={{ overflow: "auto" }}>
      <svg className="dep-graph" width={40 + cols * (W + GX) - GX} height={40 + rows * (H + GY) - GY}>
        <defs>
          <marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" fill="#9aa0a8" /></marker>
        </defs>
        {an.req_edges.map((e, i) => {
          const p = pos[e.from], q = pos[e.to];
          if (!p || !q) return null;
          const x1 = p.x + W, y1 = p.y + H / 2, x2 = q.x, y2 = q.y + H / 2;
          return <path key={i} d={`M${x1},${y1} C${x1 + 40},${y1} ${x2 - 40},${y2} ${x2},${y2}`} fill="none" stroke="#9aa0a8" strokeWidth={2} markerEnd="url(#ar)" />;
        })}
        {reqs.map((r) => {
          const p = pos[r.id];
          const o = an.req_order.indexOf(r.id) + 1;
          return (
            <g key={r.id} style={{ cursor: "pointer" }} onClick={() => go("req", r.id)}>
              <title>{r.title}</title>
              <rect x={p.x} y={p.y} width={W} height={H} rx={8} fill="#f7f8fa" stroke={r.priority === "P0" ? "#2a78d6" : "#d5d8dc"} strokeWidth={2} />
              <text x={p.x + 12} y={p.y + 23} fontWeight={600}>#{o} {r.id} · {r.priority}</text>
              <text x={p.x + 12} y={p.y + 44}>{r.title.length > 12 ? r.title.slice(0, 12) + "…" : r.title}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export default function Dependency({ run, go }: { run: RunSnapshot; go: Go }) {
  const an = run.artifacts.analysis;
  if (!an) return <Empty description="依赖与信号分析完成后显示" />;
  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <Card size="small" title="需求依赖图" extra={<span className="muted">拓扑序 = 设计 / 执行优先次序；同层按优先级、被依赖数排序；点击节点查看需求</span>}>
        <DepGraph run={run} go={go} />
        <div style={{ marginTop: 8 }}><span className="muted">执行顺序：</span>{an.req_order.map((r, i) => <span key={r}>{i > 0 && <span className="arrow">→</span>}<Tag style={{ marginInlineEnd: 0 }}>{r}</Tag></span>)}</div>
      </Card>

      <Card
        size="small"
        title="信号处理顺序"
        extra={<div className="legend">{Object.keys(LAYER_COLOR).map((k) => <span key={k}><i style={{ background: LAYER_COLOR[k] }} />{k}-{LAYER_NAME[k]}</span>)}</div>}
      >
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>信号矩阵分层（电源 → 服务 → 请求 → 反馈）+ 需求中的显式时序约束 + 继承上游需求的前置信号。</Typography.Paragraph>
        <Table<SignalOrder>
          size="small"
          rowKey="req_id"
          pagination={false}
          dataSource={an.signal_orders}
          columns={[
            { title: "需求", dataIndex: "req_id", width: 100, render: (v) => <a onClick={() => go("req", v)}>{v}</a> },
            {
              title: "信号处理顺序",
              render: (_, s) => s.order.length ? s.order.map((n, i) => <span key={n}>{i > 0 && <span className="arrow">→</span>}<SignalChip name={n} layer={s.layers[n]} extra={s.layers[n]} /></span>) : <span className="muted">无（复合需求，依赖上游）</span>,
            },
            { title: "继承自", dataIndex: "inherited_from", width: 140, render: (v?: string[]) => (v?.length ? v.join("、") : <span className="muted">–</span>) },
          ]}
        />
      </Card>

      <Card size="small" title={`校验问题（${an.issues.length}）`} extra={<span className="muted">冲突 / 悬空依赖 / 未知信号 / 缺失约束，建议发给需求方澄清</span>}>
        <List size="small" dataSource={an.issues} locale={{ emptyText: "无" }}
          renderItem={(i) => <List.Item><Space align="start"><Tag color="warning">{i.type}</Tag><Typography.Text strong>{i.target}</Typography.Text><span>{i.detail}</span></Space></List.Item>} />
      </Card>
    </Space>
  );
}
