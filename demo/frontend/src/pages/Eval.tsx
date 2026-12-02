import { useEffect, useMemo, useState } from "react";
import { Alert, App, Button, Card, Col, Descriptions, Drawer, Empty, List, Row, Select, Space, Table, Tabs, Tag, Typography } from "antd";
import { ArrowDownOutlined, ArrowUpOutlined, CheckOutlined, CloseOutlined, MinusOutlined, PlayCircleOutlined, SwapOutlined } from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, useModels, useProfiles } from "../api";
import { ModelTag, Spin, fmtTime, pct } from "../components/common";
import type { EvalReportRow, GoldenSet, JudgedPoint, ReviewVerdict } from "../types";

// ---------------------------------------------------------------- 指标定义（key 与 run_eval.py 输出一致）
const METRICS: { key: string; label: string; better: "up" | "down"; main?: boolean }[] = [
  { key: "L4_准确率.用例准确率", label: "用例准确率", better: "up", main: true },
  { key: "L2_覆盖.黄金测试点召回率", label: "关键测试点召回", better: "up", main: true },
  { key: "L2_覆盖.关键词命中率", label: "其中关键词命中", better: "up" },
  { key: "L2_覆盖.需求召回率", label: "需求召回", better: "up" },
  { key: "L2_覆盖.验收标准覆盖率", label: "验收标准覆盖", better: "up" },
  { key: "L3_逻辑.需求依赖顺序满足率", label: "依赖顺序", better: "up" },
  { key: "L3_逻辑.信号处理顺序一致率", label: "信号顺序", better: "up" },
  { key: "画像符合度.写法符合率", label: "画像写法符合", better: "up", main: true },
  { key: "L1_结构.可判定率", label: "期望可判定", better: "up" },
  { key: "L1_结构.信号合法率", label: "信号合法", better: "up" },
  { key: "L1_结构.重复率", label: "重复率", better: "down" },
];
const metricOf = (r: EvalReportRow, key: string) => {
  const v = r.metrics?.[key];
  if (v != null) return v;
  // 兼容旧报告：只有三项汇总指标
  if (key === "L4_准确率.用例准确率") return r.accuracy ?? null;
  if (key === "L2_覆盖.黄金测试点召回率") return r.tp_recall ?? null;
  if (key === "画像符合度.写法符合率") return r.conformance ?? null;
  return null;
};

/** 变化量：箭头 + 文字，不只靠颜色 */
function Delta({ cur, prev, better }: { cur: number | null; prev: number | null; better: "up" | "down" }) {
  if (cur == null || prev == null) return null;
  const d = Math.round((cur - prev) * 1000) / 10;
  if (Math.abs(d) < 0.05) return <span className="muted" style={{ fontSize: 12, marginLeft: 6 }}><MinusOutlined /> 持平</span>;
  const good = better === "up" ? d > 0 : d < 0;
  return (
    <span style={{ fontSize: 12, marginLeft: 6, color: good ? "#0a7d0a" : "#c03030" }}>
      {d > 0 ? <ArrowUpOutlined /> : <ArrowDownOutlined />} {Math.abs(d).toFixed(1)}
    </span>
  );
}

const modelOf = (m: string) => (m?.startsWith("rule") ? "mock" : m);
/** 关键测试点判定口径：旧报告只按关键词；新报告关键词初筛 + 模型复判。口径不同的召回率不能直接比较 */
const judgeMode = (r: EvalReportRow) => (r.coverage_judge && r.coverage_judge.model !== "none" ? "llm" : "keyword");
const RECALL_KEYS = new Set(["L2_覆盖.黄金测试点召回率"]);

// ---------------------------------------------------------------- 说明
function Purpose() {
  return (
    <Card size="small" style={{ marginBottom: 16 }}>
      <Row gutter={24}>
        <Col span={12}>
          <Typography.Text strong>评测集（本页）：检验生成能力本身，改动系统后再跑</Typography.Text>
          <ul className="list-tight" style={{ marginTop: 6, color: "var(--ink-2)" }}>
            <li>输入是固定的评测文档，附带专家标注的<b>标准答案</b>：应抽出的需求、必须覆盖的关键测试点、依赖与信号的正确顺序</li>
            <li>能发现<b>漏测</b>（本该有却没生成的用例），给出可横向比较的准确率</li>
            <li>建议在以下情况评测：换模型、改提示词 / 业务画像 / 评审规则、新增业务线、定期回归</li>
          </ul>
        </Col>
        <Col span={12}>
          <Typography.Text strong>质量评审（每个任务内）：检查这一次生成的用例，每次自动执行</Typography.Text>
          <ul className="list-tight" style={{ marginTop: 6, color: "var(--ink-2)" }}>
            <li>输入是你上传的需求文档，没有标准答案，只对照需求原文和规则</li>
            <li>逐条判断：字段、可判定、信号合法、画像写法 + 模型评分 → 自动通过 / 需复核</li>
            <li>日常生成用例不需要跑评测，看任务里的评审结果并人工审阅即可</li>
          </ul>
        </Col>
      </Row>
    </Card>
  );
}

// ---------------------------------------------------------------- 评测集
function GoldenDetail({ g }: { g: GoldenSet }) {
  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      <Table
        size="small"
        rowKey="id"
        pagination={false}
        dataSource={g.golden_points}
        title={() => <b>关键测试点（{g.golden_points.length}）：生成结果中须有一条该需求的用例同时包含全部关键事实</b>}
        columns={[
          { title: "编号", dataIndex: "id", width: 70 },
          { title: "需求", dataIndex: "req", width: 120 },
          { title: "测试点", dataIndex: "desc" },
          { title: "关键事实", dataIndex: "must_contain", width: 260, render: (v: string[]) => v.map((x) => <Tag key={x} className="mono">{x}</Tag>) },
        ]}
      />
      <Descriptions size="small" bordered column={1} items={[
        { key: "r", label: "应抽取的需求", children: g.golden_requirements.map((x) => <Tag key={x}>{x}</Tag>) },
        { key: "o", label: "依赖顺序约束", children: g.golden_req_order_constraints.length ? g.golden_req_order_constraints.map(([a, b]) => <Tag key={a + b}>{a} 先于 {b}</Tag>) : <span className="muted">无</span> },
        {
          key: "s", label: "信号处理顺序",
          children: Object.keys(g.golden_signal_orders).length
            ? Object.entries(g.golden_signal_orders).map(([r, o]) => <div key={r}><b>{r}</b>：<span className="mono">{o.join(" → ")}</span></div>)
            : <span className="muted">无（该业务线不涉及车端信号时序）</span>,
        },
      ]} />
    </Space>
  );
}

// ---------------------------------------------------------------- 并排对比
function CompareDrawer({ rows, golden, onClose }: { rows: EvalReportRow[]; golden?: GoldenSet; onClose: () => void }) {
  if (rows.length !== 2) return null;
  const [a, b] = [...rows].sort((x, y) => x.created_at - y.created_at); // a=较早，b=较新
  const ma = new Set(a.missed_points), mb = new Set(b.missed_points);
  const fixed = [...ma].filter((x) => !mb.has(x));
  const added = [...mb].filter((x) => !ma.has(x));
  const still = [...mb].filter((x) => ma.has(x));
  const head = (r: EvalReportRow, t: string) => <Space direction="vertical" size={0}><span className="muted" style={{ fontSize: 12 }}>{t} · {fmtTime(r.created_at)}</span><ModelTag model={modelOf(r.model)} /></Space>;
  return (
    <Drawer open width={760} title={`并排对比 · ${golden?.name ?? a.golden}`} onClose={onClose}>
      <Table
        size="small"
        bordered
        pagination={false}
        rowKey="key"
        dataSource={[...METRICS, { key: "n_cases", label: "用例数", better: "up" as const }]}
        columns={[
          { title: "指标", dataIndex: "label", width: 160 },
          { title: head(a, "较早"), width: 170, render: (_, m) => (m.key === "n_cases" ? a.n_cases : pct(metricOf(a, m.key))) },
          {
            title: head(b, "较新"), width: 220,
            render: (_, m) => (m.key === "n_cases" ? b.n_cases : <>{pct(metricOf(b, m.key))}{RECALL_KEYS.has(m.key) && judgeMode(a) !== judgeMode(b)
              ? <span className="muted" style={{ fontSize: 12, marginLeft: 6 }}>判定口径不同</span>
              : <Delta cur={metricOf(b, m.key)} prev={metricOf(a, m.key)} better={m.better} />}</>),
          },
        ]}
      />
      <Row gutter={12} style={{ marginTop: 16 }}>
        {[["已修复的漏测", fixed, "success"], ["新增的漏测", added, "error"], ["仍然漏测", still, "default"]].map(([t, xs, c]) => (
          <Col span={8} key={t as string}>
            <Card size="small" title={<Space>{t as string}<Tag color={c as string}>{(xs as string[]).length}</Tag></Space>}>
              {(xs as string[]).length ? <ul className="list-tight" style={{ fontSize: 12 }}>{(xs as string[]).map((x) => <li key={x}>{x}</li>)}</ul> : <span className="muted">无</span>}
            </Card>
          </Col>
        ))}
      </Row>
    </Drawer>
  );
}

// ---------------------------------------------------------------- 单次报告详情
function JudgedReview({ row, points, reviews, onChanged }: {
  row: EvalReportRow; points: JudgedPoint[]; reviews: Record<string, { verdict: ReviewVerdict }>; onChanged: () => void;
}) {
  const { message } = App.useApp();
  const set = async (pid: string, v: ReviewVerdict | "clear") => {
    try { await api.reviewPoint(row.report, row.golden, pid, v); onChanged(); } catch (e) { message.error((e as Error).message); }
  };
  const rv = points.filter((p) => reviews[p.id]);
  const agree = rv.filter((p) => reviews[p.id].verdict === "agree").length;
  return (
    <Card size="small" title={<Space>模型判定（{points.length}）<span className="muted" style={{ fontWeight: 400 }}>关键词未命中、由评审模型复判的测试点，请抽样人工复核</span></Space>}
      extra={<span>已复核 {rv.length}/{points.length}{rv.length ? ` · 与人工一致 ${pct(agree / rv.length)}` : ""}</span>}>
      {!points.length ? <span className="muted">本次所有关键测试点都由关键词直接判定，无需复核</span> : (
        <List
          itemLayout="vertical"
          dataSource={points}
          renderItem={(p) => {
            const v = reviews[p.id]?.verdict;
            return (
              <List.Item key={p.id} style={{ paddingInline: 0 }}>
                <Space style={{ width: "100%", justifyContent: "space-between" }} align="start">
                  <Space direction="vertical" size={4} style={{ flex: 1 }}>
                    <Space size={6} wrap>
                      <Typography.Text strong>{p.id}</Typography.Text><Tag bordered={false}>{p.req}</Tag><span>{p.desc}</span>
                      {p.covered ? <Tag color="success" icon={<CheckOutlined />}>模型判为覆盖</Tag> : <Tag color="warning" icon={<CloseOutlined />}>模型判为漏测</Tag>}
                    </Space>
                    <span className="muted" style={{ fontSize: 12 }}>关键事实：{p.must_contain.map((k) => <Tag key={k} className="mono" style={{ fontSize: 11 }}>{k}</Tag>)}</span>
                    <div style={{ fontSize: 13 }}><span className="muted">判定依据：</span>{p.evidence}</div>
                    {p.cases.map((c) => (
                      <details key={c.case_id} style={{ fontSize: 12 }}>
                        <summary style={{ cursor: "pointer", color: "var(--accent)" }}>{c.case_id} {c.title}</summary>
                        <div className="lbl muted">步骤</div>{c.steps.map((x, i) => <div key={i}>{x}</div>)}
                        <div className="lbl muted" style={{ marginTop: 4 }}>期望</div><ul className="list-tight">{c.expected.map((x, i) => <li key={i}>{x}</li>)}</ul>
                      </details>
                    ))}
                  </Space>
                  <Space direction="vertical" size={4} style={{ flex: "none" }}>
                    <Button size="small" type={v === "agree" ? "primary" : "default"} icon={<CheckOutlined />} onClick={() => set(p.id, v === "agree" ? "clear" : "agree")}>判定正确</Button>
                    <Button size="small" danger={v === "disagree"} type={v === "disagree" ? "primary" : "default"} icon={<CloseOutlined />} onClick={() => set(p.id, v === "disagree" ? "clear" : "disagree")}>判定错误</Button>
                  </Space>
                </Space>
              </List.Item>
            );
          }}
        />
      )}
    </Card>
  );
}

function Detail({ row, onClose }: { row?: EvalReportRow; onClose: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["evalReport", row?.report], queryFn: () => api.evalReport(row!.report), enabled: !!row });
  const r = data?.results.find((x) => x.id === row?.golden);
  const cj = r?.coverage_judge;
  const refresh = () => { qc.invalidateQueries({ queryKey: ["evalReport", row?.report] }); qc.invalidateQueries({ queryKey: ["eval"] }); };
  return (
    <Drawer open={!!row} width={880} title={row ? `${row.golden} · ${modelOf(row.model)} · ${fmtTime(row.created_at)}` : ""} onClose={onClose}>
      {isLoading && <Spin />}
      {r && row && (r.error ? <Alert type="error" message={r.error} /> : (
        <Space direction="vertical" size={14} style={{ width: "100%" }}>
          {cj ? (
            <Alert type={cj.self_judge ? "warning" : "info"} showIcon
              message={`关键测试点判定：关键词命中 ${cj.keyword_hits} 个；评审模型 ${cj.model} 复判 ${cj.llm_checked} 个，其中判为覆盖 ${cj.llm_hits} 个`}
              description={cj.self_judge ? "评审模型与生成模型相同，可能偏宽松，建议换用其它模型评审或加大人工复核比例。" : cj.model === "none" ? "未启用模型判定，只按关键词匹配，措辞不同会被误判为漏测。" : undefined} />
          ) : <Alert type="info" showIcon message="该报告生成于引入模型判定之前，关键测试点只按关键词匹配" />}
          <List size="small" header={<b>漏测的关键测试点（{r.missed_points.length}）</b>} dataSource={r.missed_points} locale={{ emptyText: "无" }} renderItem={(x) => <List.Item>{x}</List.Item>} />
          {r.judged_points && <JudgedReview row={row} points={r.judged_points} reviews={data?.reviews[row.golden] ?? {}} onChanged={refresh} />}
          <Table size="small" title={() => <b>未自动通过的用例（前 20）</b>} rowKey="case_id" pagination={false} dataSource={r.low_quality_cases}
            columns={[{ title: "用例", dataIndex: "case_id", width: 150 }, { title: "评分", dataIndex: "score", width: 70 }, { title: "硬规则问题", dataIndex: "errors", render: (e: string[]) => e.join("；") || "–" }]} />
        </Space>
      ))}
    </Drawer>
  );
}

// ---------------------------------------------------------------- 某个评测集的历次结果
function GoldenResults({ rows, golden, onOpen }: { rows: EvalReportRow[]; golden?: GoldenSet; onOpen: (r: EvalReportRow) => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [cmp, setCmp] = useState(false);
  const sorted = [...rows].sort((a, b) => b.created_at - a.created_at);
  const prevOf = (r: EvalReportRow) => sorted.slice(sorted.indexOf(r) + 1).find((x) => !x.error); // 时间上紧邻的上一次
  const key = (r: EvalReportRow) => r.report;
  if (!rows.length) return <Empty description="该评测集还没有评测记录" />;
  return (
    <>
      <Space style={{ marginBottom: 8 }}>
        <Button icon={<SwapOutlined />} disabled={sel.length !== 2} onClick={() => setCmp(true)}>并排对比所选（{sel.length}/2）</Button>
        <span className="muted">勾选两次评测并排查看；箭头为与上一次评测相比的变化（百分点）</span>
      </Space>
      <Table<EvalReportRow>
        size="small"
        rowKey={key}
        dataSource={sorted}
        pagination={{ pageSize: 10, hideOnSinglePage: true }}
        rowSelection={{ selectedRowKeys: sel, onChange: (k) => setSel((k as string[]).slice(-2)), hideSelectAll: true }}
        onRow={(r) => ({ onClick: () => onOpen(r), style: { cursor: "pointer" } })}
        columns={[
          { title: "时间", dataIndex: "created_at", width: 110, render: fmtTime },
          { title: "模型", dataIndex: "model", width: 200, render: (m: string) => <ModelTag model={modelOf(m)} /> },
          { title: "用例", dataIndex: "n_cases", width: 60, align: "right" },
          ...METRICS.filter((m) => m.main).map((m) => ({
            title: m.label, key: m.key, width: 150,
            render: (_: unknown, r: EvalReportRow) => {
              if (r.error) return <Tag color="error">失败</Tag>;
              const v = metricOf(r, m.key), p = prevOf(r);
              const warn = m.key.startsWith("L4") && v != null && v < 0.85;
              const incomparable = p && RECALL_KEYS.has(m.key) && judgeMode(p) !== judgeMode(r);
              return (
                <span>
                  <span style={{ fontWeight: 600, color: warn ? "#b26b00" : undefined }}>{pct(v)}</span>
                  {RECALL_KEYS.has(m.key) && judgeMode(r) === "keyword" && <Tag bordered={false} style={{ marginLeft: 6, fontSize: 11 }}>仅关键词</Tag>}
                  {p && (incomparable ? <span className="muted" style={{ fontSize: 12, marginLeft: 6 }}>判定口径不同</span> : <Delta cur={v} prev={metricOf(p, m.key)} better={m.better} />)}
                </span>
              );
            },
          })),
          ...METRICS.filter((m) => !m.main && !m.key.startsWith("L1")).map((m) => ({
            title: m.label, key: m.key, width: 90, align: "right" as const, render: (_: unknown, r: EvalReportRow) => (r.error ? "" : metricOf(r, m.key) == null ? <span className="muted">不适用</span> : pct(metricOf(r, m.key))),
          })),
          { title: "漏测", width: 60, align: "right", render: (_, r) => (r.error ? "" : r.missed_points?.length ?? "–") },
          {
            title: "人工复核", width: 150,
            render: (_, r) => {
              const v = r.review;
              if (r.error || !r.coverage_judge) return <span className="muted">–</span>;
              if (!v?.judged) return <span className="muted">无需复核</span>;
              return <span>{v.reviewed}/{v.judged}{v.agreement != null && <span className="muted"> · 一致 {pct(v.agreement)}</span>}</span>;
            },
          },
        ]}
      />
      {cmp && <CompareDrawer rows={sorted.filter((r) => sel.includes(key(r)))} golden={golden} onClose={() => setCmp(false)} />}
    </>
  );
}

// ---------------------------------------------------------------- 页面
export default function Eval() {
  const { message } = App.useApp();
  const { data: models } = useModels();
  const { data: profiles = [] } = useProfiles();
  const { data: goldens = [] } = useQuery({ queryKey: ["golden"], queryFn: api.evalGolden });
  const { data, refetch } = useQuery({ queryKey: ["eval"], queryFn: api.evalReports, refetchInterval: (q) => (q.state.data?.jobs.some((j) => j.state === "running") ? 3000 : false) });
  const [model, setModel] = useState<string>();
  const [picked, setPicked] = useState<string[]>([]);
  const [tab, setTab] = useState<string>();
  const [open, setOpen] = useState<EvalReportRow>();
  useEffect(() => { if (models && !model) setModel(models.default); }, [models, model]);
  useEffect(() => { if (goldens.length && !picked.length) setPicked(goldens.map((g) => g.id)); }, [goldens]); // eslint-disable-line react-hooks/exhaustive-deps
  const running = data?.jobs.filter((j) => j.state === "running") ?? [];
  const pname = (id: string) => profiles.find((p) => p.id === id)?.name ?? id;
  const byGolden = useMemo(() => {
    const m: Record<string, EvalReportRow[]> = {};
    (data?.reports ?? []).forEach((r) => (m[r.golden] ??= []).push(r));
    Object.values(m).forEach((xs) => xs.sort((a, b) => b.created_at - a.created_at)); // 新的在前
    return m;
  }, [data]);
  const curTab = tab ?? goldens[0]?.id;

  const run = async () => {
    if (!picked.length) return message.warning("请至少选择一个评测集");
    await api.runEval(model!, picked);
    message.success(`评测已启动（${picked.length} 个评测集并行），真实模型约需 5–10 分钟`);
    refetch();
  };

  return (
    <div className="page">
      <div className="page-title">
        <h2>评测中心</h2>
        <span className="desc">用带标准答案的评测集检验生成能力；任何模型、提示词、画像、规则的变更都先过评测</span>
      </div>
      <Purpose />

      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col xs={24} xxl={17}>
          <Card title="评测集" extra={<span className="muted">勾选要运行的评测集；展开查看标准答案</span>}>
            <Table<GoldenSet>
              rowKey="id"
              pagination={false}
              dataSource={goldens}
              rowSelection={{ selectedRowKeys: picked, onChange: (k) => setPicked(k as string[]) }}
              expandable={{ expandedRowRender: (g) => <GoldenDetail g={g} /> }}
              columns={[
                { title: "评测集", render: (_, g) => <Space direction="vertical" size={0}><Typography.Text strong>{g.name}</Typography.Text><span className="muted mono">{g.id}</span></Space> },
                { title: "业务线", dataIndex: "profile", width: 160, render: pname },
                { title: "输入文档", dataIndex: "inputs", render: (v: string[]) => <Space size={[4, 4]} wrap>{v.map((x) => <Tag key={x} bordered={false}>{x.split("/").pop()}</Tag>)}</Space> },
                { title: "标准需求", width: 96, align: "right", render: (_, g) => g.counts.requirements },
                { title: "关键测试点", width: 110, align: "right", render: (_, g) => g.counts.points },
                { title: "依赖约束", width: 96, align: "right", render: (_, g) => g.counts.order_constraints },
                { title: "信号顺序", width: 96, align: "right", render: (_, g) => g.counts.signal_orders || <span className="muted">–</span> },
                { title: "最近准确率", width: 150, align: "right", render: (_, g) => { const r = (byGolden[g.id] ?? []).find((x) => !x.error); return r ? <Space size={6}><span>{pct(metricOf(r, "L4_准确率.用例准确率"))}</span><ModelTag model={modelOf(r.model)} /></Space> : <span className="muted">未评测</span>; } },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} xxl={7}>
          <Card title="发起评测">
            <Space direction="vertical" style={{ width: "100%" }}>
              <div className="muted">推理模型</div>
              <Select style={{ width: "100%" }} value={model} onChange={setModel} options={models?.models.map((m) => ({ value: m.id, label: m.label, disabled: !m.available }))} />
              <div className="muted" style={{ marginTop: 4 }}>评测集（{picked.length}）</div>
              <Space size={[4, 4]} wrap>{picked.length ? picked.map((id) => <Tag key={id}>{goldens.find((g) => g.id === id)?.name ?? id}</Tag>) : <span className="muted">在左侧表格中勾选</span>}</Space>
              <Button type="primary" block icon={<PlayCircleOutlined />} onClick={run} disabled={!model || !picked.length} style={{ marginTop: 8 }}>运行评测</Button>
              <span className="muted" style={{ fontSize: 12 }}>多个评测集并行执行；评测使用独立记忆库，不受日常沉淀的规则影响。</span>
            </Space>
            {running.map((j) => <div key={j.id} style={{ marginTop: 10 }}><Spin text={`${j.model} · ${(j.golden?.length ? j.golden : ["全部"]).join("、")} 评测中（${fmtTime(j.started_at)} 开始）`} /></div>)}
            {data?.jobs.filter((j) => j.state === "failed").slice(0, 1).map((j) => <Alert key={j.id} style={{ marginTop: 10 }} type="error" message={`${j.model} 评测失败`} description={<pre style={{ whiteSpace: "pre-wrap", fontSize: 11, margin: 0 }}>{j.output.slice(-600)}</pre>} />)}
          </Card>
        </Col>
      </Row>

      <Card title="评测结果" extra={<span className="muted">同一评测集的历次结果放在一起比较；点击一行查看漏测与低分用例</span>}>
        <Tabs
          activeKey={curTab}
          onChange={setTab}
          items={goldens.map((g) => ({
            key: g.id,
            label: <span>{g.name} <Tag bordered={false} style={{ marginLeft: 4 }}>{(byGolden[g.id] ?? []).length}</Tag></span>,
            children: <GoldenResults rows={byGolden[g.id] ?? []} golden={g} onOpen={setOpen} />,
          }))}
        />
      </Card>
      <Detail row={open} onClose={() => setOpen(undefined)} />
    </div>
  );
}
