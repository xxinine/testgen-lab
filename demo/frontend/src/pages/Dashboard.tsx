import { Button, Card, Col, Empty, Row, Space, Table, Tooltip, Typography } from "antd";
import { ArrowRightOutlined, PlusOutlined } from "@ant-design/icons";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, useMemory, useProfiles, useRuns } from "../api";
import { MeterBar, ModelTag, RunStateTag, fmtTime, pct } from "../components/common";
import type { RunSummary } from "../types";

const usable = (r: RunSummary) => (r.case_status.auto_pass ?? 0) + (r.case_status.approved ?? 0) + (r.case_status.edited ?? 0);

function Kpi({ k, v, s }: { k: string; v: React.ReactNode; s?: React.ReactNode }) {
  return (
    <Card size="small">
      <div className="kpi">
        <span className="k">{k}</span>
        <span className="v">{v}</span>
        <span className="s">{s ?? " "}</span>
      </div>
    </Card>
  );
}

export default function Dashboard() {
  const nav = useNavigate();
  const { data: runs = [] } = useRuns();
  const { data: profiles = [] } = useProfiles();
  const { data: mem } = useMemory();
  const { data: ev } = useQuery({ queryKey: ["eval"], queryFn: api.evalReports });

  const cases = runs.reduce((a, r) => a + r.n_cases, 0);
  const ok = runs.reduce((a, r) => a + usable(r), 0);
  const conf = runs.filter((r) => r.conformance_rate != null);
  const avgConf = conf.length ? conf.reduce((a, r) => a + (r.conformance_rate ?? 0), 0) / conf.length : null;
  const running = runs.filter((r) => r.state === "running" || r.state === "paused").length;
  const latestEval = ev?.reports.find((r) => !r.error);
  const byProfile = profiles.map((p) => ({ p, runs: runs.filter((r) => r.profile_id === p.id) }));
  const maxRuns = Math.max(1, ...byProfile.map((x) => x.runs.length));

  return (
    <div className="page">
      <div className="page-title">
        <h2>工作台</h2>
        <span className="desc">需求文档 → 需求抽取 → 依赖与信号分析 → 测试点设计 → 用例生成 → 质量评审</span>
        <span style={{ flex: 1 }} />
        <Button type="primary" icon={<PlusOutlined />} onClick={() => nav("/runs/new")}>
          新建生成任务
        </Button>
      </div>
      <Row gutter={[16, 16]}>
        <Col xs={12} lg={4}><Kpi k="生成任务" v={runs.length} s={running ? `${running} 个进行中` : "全部已结束"} /></Col>
        <Col xs={12} lg={4}><Kpi k="生成用例" v={cases} s={`来自 ${runs.reduce((a, r) => a + r.n_reqs, 0)} 条需求`} /></Col>
        <Col xs={12} lg={4}><Kpi k="用例可用率" v={cases ? pct(ok / cases) : "–"} s="自动通过 + 人工通过 + 修改后可用" /></Col>
        <Col xs={12} lg={4}><Kpi k="画像写法符合率" v={pct(avgConf)} s="各任务平均" /></Col>
        <Col xs={12} lg={4}><Kpi k="长期规则" v={mem?.stats.rules ?? "–"} s={`驳回 ${mem?.stats.decisions.reject ?? 0} · 通过 ${mem?.stats.decisions.approve ?? 0}`} /></Col>
        <Col xs={12} lg={4}>
          <Kpi k="最近评测准确率" v={pct(latestEval?.accuracy)} s={latestEval ? `${latestEval.model} · 目标 85%` : "尚未评测"} />
        </Col>
      </Row>

      <Row gutter={16} style={{ marginTop: 16 }}>
        <Col xs={24} xl={16}>
          <Card title="最近任务" extra={<Link to="/runs">全部任务 <ArrowRightOutlined /></Link>}>
            <Table<RunSummary>
              size="middle"
              rowKey="id"
              pagination={false}
              dataSource={runs.slice(0, 8)}
              locale={{ emptyText: <Empty description="还没有任务"><Button type="primary" onClick={() => nav("/runs/new")}>新建生成任务</Button></Empty> }}
              onRow={(r) => ({ onClick: () => nav(`/runs/${r.id}`), style: { cursor: "pointer" } })}
              columns={[
                { title: "任务", dataIndex: "name", ellipsis: true, render: (v, r) => <Space direction="vertical" size={0}><Typography.Text strong>{v}</Typography.Text><span className="muted mono">{r.id}</span></Space> },
                { title: "业务线", dataIndex: "profile", width: 130, ellipsis: true },
                { title: "模型", dataIndex: "model", width: 130, render: (m) => <ModelTag model={m} /> },
                { title: "状态", dataIndex: "state", width: 100, render: (s, r) => <Tooltip title={s !== "done" ? r.stage_cn : undefined}><span><RunStateTag state={s} /></span></Tooltip> },
                { title: "用例", dataIndex: "n_cases", width: 60, align: "right" },
                { title: "可用率", width: 70, align: "right", render: (_, r) => (r.n_cases ? pct(usable(r) / r.n_cases) : "–") },
                { title: "创建时间", dataIndex: "created_at", width: 100, render: fmtTime },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} xl={8}>
          <Card title="按业务线" style={{ marginBottom: 16 }}>
            {byProfile.map(({ p, runs: rs }) => {
              const c = rs.reduce((a, r) => a + r.n_cases, 0);
              return <MeterBar key={p.id} label={p.name} value={rs.length} max={maxRuns} text={`${rs.length} 个任务`} tip={`${p.name}：${rs.length} 个任务，${c} 条用例`} />;
            })}
            <Typography.Paragraph type="secondary" style={{ margin: "10px 0 0", fontSize: 12 }}>
              每条业务线由一份业务画像驱动差异化生成。<Link to="/profiles">查看业务画像 →</Link>
            </Typography.Paragraph>
          </Card>
          <Card title="快速开始">
            <ol className="list-tight" style={{ color: "var(--ink-2)", lineHeight: 2 }}>
              <li>新建任务：选择业务线、推理模型，上传或勾选需求文档</li>
              <li>在“依赖与信号分析”后暂停，确认待澄清问题</li>
              <li>审阅用例：编辑 / 通过 / 驳回，驳回原因进入记忆</li>
              <li>在“业务差异化”页对比同一需求在三条业务线的用例</li>
              <li>导出 MeterSphere CSV；在评测中心跑回归评测</li>
            </ol>
          </Card>
        </Col>
      </Row>
    </div>
  );
}
