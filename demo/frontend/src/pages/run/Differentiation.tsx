import { useState } from "react";
import { Alert, App, Button, Card, Col, Empty, Row, Select, Space, Table, Tag, Typography } from "antd";
import { SwapOutlined } from "@ant-design/icons";
import { api, useProfiles } from "../../api";
import { CaseStatusTag, MeterBar, Spin, pct } from "../../components/common";
import { MechanismFlow, ProfileCompareTable } from "../../components/profile";
import type { CompareResult, RunSnapshot } from "../../types";

function Kpi({ k, v, s }: { k: string; v: string; s: string }) {
  return <Card size="small"><div className="kpi"><span className="k">{k}</span><span className="v">{v}</span><span className="s">{s}</span></div></Card>;
}

export default function Differentiation({ run, onChanged }: { run: RunSnapshot; onChanged: () => void }) {
  const { message } = App.useApp();
  const { data: profiles = [] } = useProfiles();
  const p = profiles.find((x) => x.id === run.profile_id);
  const reqs = run.artifacts.requirements ?? [];
  const C = run.compare;
  const [req, setReq] = useState<string>();
  // 默认选一条在其它文档中有关联需求的本业务线需求，对比效果最明显
  const curReq = req ?? C?.req_id ?? (reqs.find((r) => r.id === "REQ-003") ?? reqs.find((r) => r.in_scope !== false && r.related_to?.length) ?? reqs[0])?.id;
  const hasRelated = reqs.some((r) => r.related_to?.length);
  const R = run.artifacts.profile_report;

  const start = async () => {
    try { await api.compare(run.id, curReq!); onChanged(); } catch (e) { message.error((e as Error).message); }
  };

  if (!p) return <Spin />;
  const results = C ? C.profiles.map((pid) => [pid, C.results[pid]] as [string, CompareResult]) : [];
  const allDone = results.length > 0 && results.every(([, v]) => v.state === "done");
  const pname = (pid: string) => profiles.find((x) => x.id === pid)?.name ?? pid;
  const first = (v: CompareResult, f: (c: NonNullable<CompareResult["cases"]>[number]) => string) => (v.cases?.length ? f(v.cases[0]) : "");

  return (
    <Space direction="vertical" size={20} style={{ width: "100%" }}>
      <section>
        <Typography.Title level={5} style={{ marginTop: 8 }}>差异化是怎么实现的：一份业务画像（profiles/{p.id}.json）在 4 个环节生效</Typography.Title>
        <Typography.Paragraph type="secondary">当前业务线：<b>{p.name}</b> · {p.focus}。新增业务线只需新增一份画像和一套评测集，无需改代码。</Typography.Paragraph>
        <MechanismFlow p={p} />
      </section>

      <section>
        <Typography.Title level={5}>三条业务线画像对照</Typography.Title>
        <ProfileCompareTable profiles={profiles} current={p.id} />
      </section>

      <section>
        <Typography.Title level={5}>差异化效果 ①：本次运行的画像符合度</Typography.Title>
        {!R ? <Empty description="质量评审完成后显示" /> : (
          <>
            <Row gutter={12} style={{ marginBottom: 12 }}>
              <Col span={8}><Kpi k="方法合规率" v={pct(R.method_ok_rate)} s="用例的测试方法都来自本画像" /></Col>
              <Col span={8}><Kpi k="写法符合率" v={pct(R.conformance_rate)} s="全部写法硬规则通过的用例占比" /></Col>
              <Col span={8}><Kpi k="必测方法覆盖率" v={pct(R.must_cover_rate)} s={R.must_cover.length ? `${R.must_cover.join("、")}：每条需求都要覆盖` : "本画像无必测方法"} /></Col>
            </Row>
            <Row gutter={24}>
              <Col span={12}>
                <div className="muted" style={{ marginBottom: 4 }}>写法硬规则通过率</div>
                {R.rules.map((r) => <MeterBar key={r.desc} label={r.desc} value={r.rate} text={`${r.pass}/${r.total}`} tip={`${r.desc}：${r.pass}/${r.total}（${pct(r.rate)}）`} />)}
              </Col>
              <Col span={12}>
                <div className="muted" style={{ marginBottom: 4 }}>测试方法分布（用例数）</div>
                {(() => { const mx = Math.max(1, ...Object.values(R.method_dist)); return Object.entries(R.method_dist).map(([m, n]) => <MeterBar key={m} label={m} value={n} max={mx} text={n} tip={`${m}：${n} 条`} />); })()}
              </Col>
            </Row>
            {R.must_cover_missing.map((x) => <Alert key={x.req_id} style={{ marginTop: 8 }} type="warning" showIcon message={`${x.req_id} 缺少必测方法：${x.missing.join("、")}`} />)}
          </>
        )}
      </section>

      <section>
        <Typography.Title level={5}>差异化效果 ②：同一需求 × 三条业务线</Typography.Title>
        <Typography.Paragraph type="secondary">
          同一功能、同一份依赖与信号分析、同一个模型，差异只来自业务画像。每条业务线只为本业务线文档中的需求设计用例（车端 PRD / 云端接口说明 / 管理端页面说明），其它文档中的关联需求作为上下文；三条业务线并行执行 测试点设计 → 用例生成 → 质量评审。
        </Typography.Paragraph>
        {!hasRelated && run.artifacts.requirements && (
          <Alert style={{ marginBottom: 12 }} type="info" showIcon message="本任务只包含单一业务线的文档"
            description="新建任务时勾选全部示例文档（车端 PRD + TSP 接口说明 + 管理端页面说明 + 信号矩阵），各业务线才有自己的需求来源，真实模型下的对比效果更完整。" />
        )}
        {!run.artifacts.analysis ? <Empty description="“依赖与信号分析”完成后可用" /> : (
          <Space style={{ marginBottom: 12 }}>
            <Select style={{ width: 320 }} value={curReq} onChange={setReq} options={reqs.map((r) => ({ value: r.id, label: `${r.id} ${r.title}` }))} />
            <Button type="primary" icon={<SwapOutlined />} loading={C?.state === "running"} onClick={start}>{C?.state === "running" ? "对比生成中" : "生成对比"}</Button>
            <span className="muted">使用本任务模型：{run.model}</span>
          </Space>
        )}
        {allDone && (
          <Table
            size="small"
            bordered
            pagination={false}
            rowKey="k"
            style={{ marginBottom: 12 }}
            dataSource={[
              { k: "使用的需求", f: (v: CompareResult) => <Space size={[4, 4]} wrap>{(v.focus_titles ?? v.focus ?? []).map((x) => <Tag key={x} bordered={false} color="blue">{x}</Tag>)}</Space> },
              { k: "测试方法", f: (v: CompareResult) => <Space size={[4, 4]} wrap>{Object.entries(v.report!.method_dist).filter(([, n]) => n).map(([m, n]) => <Tag key={m}>{m} {n}</Tag>)}</Space> },
              { k: "典型前置", f: (v: CompareResult) => first(v, (c) => c.preconditions.slice(0, 2).join("；")) },
              { k: "典型步骤", f: (v: CompareResult) => first(v, (c) => c.steps[0]) },
              { k: "典型期望", f: (v: CompareResult) => first(v, (c) => c.expected[0]) },
              { k: "写法符合率", f: (v: CompareResult) => `${pct(v.report!.conformance_rate)}（${v.cases!.length} 条用例${v.usage?.calls ? ` · ${v.seconds}s · ${v.usage.input + v.usage.output} tokens` : ""}）` },
            ]}
            columns={[
              { title: C!.req_id, dataIndex: "k", width: 100, render: (v) => <span className="muted">{v}</span> },
              ...results.map(([pid, v]) => ({
                title: pname(pid), key: pid,
                onHeaderCell: () => ({ className: pid === run.profile_id ? "cur-col" : "" }),
                onCell: () => ({ className: pid === run.profile_id ? "cur-col" : "" }),
                render: (_: unknown, r: { f: (v: CompareResult) => React.ReactNode }) => r.f(v),
              })),
            ]}
          />
        )}
        {C && (
          <Row gutter={12}>
            {results.map(([pid, v]) => (
              <Col span={8} key={pid}>
                <Card size="small" title={pname(pid)} style={pid === run.profile_id ? { borderColor: "var(--accent)" } : undefined}
                  extra={v.state === "done" && <span className="muted">{v.test_points!.length} 测试点 · {v.cases!.length} 用例 · 符合率 {pct(v.report!.conformance_rate)}</span>}>
                  {v.focus && <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>使用需求：{v.focus.join("、")}</div>}
                  {v.state === "running" && <Spin text="生成中…" />}
                  {v.state === "failed" && <Alert type="error" showIcon message={v.error} />}
                  {v.state === "done" && v.cases!.map((c) => (
                    <div key={c.case_id} className="case-block">
                      <Space size={4} wrap><CaseStatusTag status={c.status} /><Typography.Text strong className="mono">{c.case_id}</Typography.Text><Tag bordered={false}>{c.test_method}</Tag></Space>
                      <div style={{ margin: "4px 0" }}>{c.title}</div>
                      <div className="lbl">前置</div><ul className="list-tight">{c.preconditions.map((x, i) => <li key={i}>{x}</li>)}</ul>
                      <div className="lbl">步骤</div>{c.steps.map((x, i) => <div key={i}>{x}</div>)}
                      <div className="lbl">期望</div><ul className="list-tight">{c.expected.map((x, i) => <li key={i}>{x}</li>)}</ul>
                      {c.review?.hard_errors.map((e, i) => <div key={i} style={{ color: "#d03b3b", fontSize: 12 }}>✕ {e}</div>)}
                    </div>
                  ))}
                </Card>
              </Col>
            ))}
          </Row>
        )}
      </section>
    </Space>
  );
}
