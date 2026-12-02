import { Card, Col, Collapse, Row, Table, Tag } from "antd";
import type { Profile } from "../types";

/** 差异化实现机制：同一份业务画像在 4 个环节生效 */
export function MechanismFlow({ p }: { p: Profile }) {
  const cards = [
    {
      t: "Prompt 注入", where: "测试点设计 · 用例生成 · 质量评审",
      body: (
        <>
          画像渲染成固定的“画像注入片段”，放进三个阶段的 system prompt：
          <ul className="list-tight" style={{ marginTop: 4 }}>
            <li>前置模板：{p.precondition_template.join(" / ")}</li>
            <li>步骤：{p.step_style}</li>
            <li>期望：{p.expected_style}</li>
            <li>优先级：{p.priority_rule}</li>
          </ul>
        </>
      ),
    },
    {
      t: "Schema 约束", where: "测试点设计 · 用例生成（Structured Outputs）",
      body: (
        <>
          测试方法字段的 JSON Schema <code>enum</code> = 本画像方法集，模型<b>无法</b>输出其它业务线的方法：
          <div style={{ marginTop: 6 }}>{p.test_methods.map((m) => <Tag key={m} style={{ marginBottom: 4 }}>{m}</Tag>)}</div>
        </>
      ),
    },
    {
      t: "硬规则校验", where: "质量评审 · 画像符合度报告",
      body: (
        <>
          不满足即判“需复核”，并量化为符合度：
          <ul className="list-tight" style={{ marginTop: 4 }}>
            {(p.conformance ?? []).map((c) => <li key={c.desc}>{c.desc}</li>)}
            <li>测试方法必须在白名单内</li>
            {!!p.must_cover_methods?.length && <li>每条需求必须覆盖：{p.must_cover_methods.join("、")}</li>}
          </ul>
        </>
      ),
    },
    {
      t: "记忆作用域", where: "所有生成阶段",
      body: (
        <>
          驳回原因、沉淀规则按业务线 <code>{p.id}</code> 隔离注入，其它业务线的经验不会混入。
          {!!p.extra_rules?.length && <ul className="list-tight" style={{ marginTop: 4 }}>{p.extra_rules.map((r) => <li key={r}>{r}</li>)}</ul>}
        </>
      ),
    },
  ];
  return (
    <>
      <Row gutter={12}>
        {cards.map((c, i) => (
          <Col span={6} key={c.t}>
            <Card size="small" className="flow-card">
              <div><span className="num">{i + 1}</span><b>{c.t}</b></div>
              <div className="where">{c.where}</div>
              <div style={{ fontSize: 13, color: "var(--ink-2)" }}>{c.body}</div>
            </Card>
          </Col>
        ))}
      </Row>
      <Collapse ghost size="small" style={{ marginTop: 4 }} items={[{ key: "p", label: <span className="muted">查看实际注入 Prompt 的“画像注入片段”原文</span>, children: <pre className="prompt">{p.prompt}</pre> }]} />
    </>
  );
}

/** 多条业务线画像逐项对照；当前业务线列高亮 */
export function ProfileCompareTable({ profiles, current }: { profiles: Profile[]; current?: string }) {
  const rows: [string, (p: Profile) => React.ReactNode][] = [
    ["测试关注点", (p) => p.focus],
    ["测试方法", (p) => p.test_methods.join(" / ")],
    ["必测方法", (p) => p.must_cover_methods?.join(" / ") || "–"],
    ["前置条件模板", (p) => p.precondition_template.join(" / ")],
    ["步骤写法", (p) => p.step_style],
    ["期望写法", (p) => p.expected_style],
    ["优先级规则", (p) => p.priority_rule],
    ["评审硬规则", (p) => (p.conformance ?? []).map((c) => c.desc).join("；")],
  ];
  return (
    <Table
      size="small"
      pagination={false}
      rowKey="k"
      bordered
      dataSource={rows.map(([k, f]) => ({ k, f }))}
      columns={[
        { title: "", dataIndex: "k", width: 110, render: (v) => <span className="muted">{v}</span> },
        ...profiles.map((p) => ({
          title: p.name,
          key: p.id,
          onHeaderCell: () => ({ className: p.id === current ? "cur-col" : "" }),
          onCell: () => ({ className: p.id === current ? "cur-col" : "" }),
          render: (_: unknown, r: { f: (p: Profile) => React.ReactNode }) => r.f(p),
        })),
      ]}
    />
  );
}
