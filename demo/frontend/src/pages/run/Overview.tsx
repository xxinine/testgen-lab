import { Alert, Card, Col, Empty, List, Row, Space, Table, Tag, Typography } from "antd";
import { CASE_STATUS_ORDER, CaseStatusTag, pct } from "../../components/common";
import type { CaseStatus, RunSnapshot, TraceRow } from "../../types";
import type { Go } from "./RunDetail";

function Kpi({ k, v, s }: { k: string; v: React.ReactNode; s?: string }) {
  return (
    <Card size="small">
      <div className="kpi"><span className="k">{k}</span><span className="v">{v}</span><span className="s">{s ?? " "}</span></div>
    </Card>
  );
}

export default function Overview({ run, go }: { run: RunSnapshot; go: Go }) {
  const a = run.artifacts;
  const cases = a.cases ?? [];
  const n = (s: CaseStatus) => cases.filter((c) => c.status === s).length;
  const ok = n("auto_pass") + n("approved") + n("edited");
  const issues = a.analysis?.issues ?? [];
  const failed = run.events.filter((e) => e.level === "error").slice(-1)[0];

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      {run.state === "failed" && failed && <Alert type="error" showIcon message="阶段执行失败" description={failed.msg} />}
      {run.state === "paused" && <Alert type="warning" showIcon message="任务已暂停" description="可以检查、编辑当前阶段产出，然后点击右上角“继续”，或让监督 Agent 继续 / 重跑。" />}
      {run.state === "interrupted" && <Alert type="info" showIcon message="任务因服务重启而中断" description="已完成阶段的产出仍可查看和编辑；在阶段条上点击任一阶段的重跑按钮即可继续。" />}
      <Row gutter={[12, 12]}>
        <Col span={4}><Kpi k="需求" v={a.requirements?.length ?? "–"} s={`来自 ${a.docs?.length ?? 0} 个文档`} /></Col>
        <Col span={4}><Kpi k="测试点" v={a.test_points?.length ?? "–"} s="按业务画像方法设计" /></Col>
        <Col span={4}><Kpi k="用例" v={cases.length || "–"} s={`驳回 ${n("rejected")} · 修改 ${n("edited")}`} /></Col>
        <Col span={4}><Kpi k="可用率" v={cases.length ? pct(ok / cases.length) : "–"} s="自动通过 + 人工通过 / 修改" /></Col>
        <Col span={4}><Kpi k="画像写法符合率" v={pct(a.profile_report?.conformance_rate)} s={run.profile} /></Col>
        <Col span={4}><Kpi k="待澄清问题" v={a.analysis ? issues.length : "–"} s="建议发给需求方确认" /></Col>
      </Row>

      <Card size="small" title="需求覆盖总览">
        <Table<TraceRow>
          size="small"
          rowKey="req_id"
          pagination={false}
          dataSource={run.trace}
          locale={{ emptyText: <Empty description="需求抽取完成后显示" /> }}
          onRow={(r) => ({ onClick: () => go("req", r.req_id), style: { cursor: "pointer" } })}
          columns={[
            {
              title: "需求", width: 280,
              render: (_, t) => <span><Typography.Text strong>{t.req_id}</Typography.Text> {t.title}{a.requirements?.find((r) => r.id === t.req_id)?.in_scope === false && <Tag style={{ marginLeft: 6 }}>上下文</Tag>}</span>,
            },
            { title: "来源", dataIndex: "source", ellipsis: true, render: (v) => <span className="muted">{v}</span> },
            {
              title: "验收标准覆盖", width: 120,
              render: (_, t) => <span style={{ color: t.covered_acceptance.length < t.total_acceptance ? "#b26b00" : undefined }}>{t.covered_acceptance.length}/{t.total_acceptance}</span>,
            },
            { title: "测试点", width: 70, align: "right", render: (_, t) => t.test_points.length },
            { title: "用例", width: 60, align: "right", render: (_, t) => t.cases.length },
            {
              title: "用例状态", width: 240,
              render: (_, t) => {
                const cs = cases.filter((c) => c.req_ids.includes(t.req_id));
                return <Space size={[4, 4]} wrap>{CASE_STATUS_ORDER.map((s) => { const k = cs.filter((c) => c.status === s).length; return k ? <span key={s}><CaseStatusTag status={s} /> {k}</span> : null; })}</Space>;
              },
            },
          ]}
        />
      </Card>

      {issues.length > 0 && (
        <Card size="small" title={`待澄清问题（${issues.length}）`} extra={<a onClick={() => go("dep")}>查看依赖与信号分析</a>}>
          <List
            size="small"
            dataSource={issues}
            renderItem={(i) => (
              <List.Item>
                <Space align="start"><Tag color="warning">{i.type}</Tag><Typography.Text strong>{i.target}</Typography.Text><span>{i.detail}</span></Space>
              </List.Item>
            )}
          />
        </Card>
      )}
    </Space>
  );
}
