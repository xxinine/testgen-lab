import { useState } from "react";
import { App, Button, Card, Col, Input, Popconfirm, Row, Select, Space, Table, Tag } from "antd";
import { PlusOutlined } from "@ant-design/icons";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api, useMemory, useProfiles } from "../api";
import { fmtTime } from "../components/common";
import type { Decision, Rule } from "../types";

const ACTION: Record<string, { c: string; t: string }> = {
  reject: { c: "error", t: "驳回" }, approve: { c: "success", t: "通过" }, edit: { c: "processing", t: "修改" }, rerun: { c: "default", t: "重跑" },
};
const SOURCE: Record<string, string> = { supervisor: "监督 Agent", ui: "手动添加", user: "用户" };

export default function Memory() {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const { data, isLoading } = useMemory();
  const { data: profiles = [] } = useProfiles();
  const [scope, setScope] = useState("global");
  const [rule, setRule] = useState("");
  const [act, setAct] = useState<string>();
  const scopeName = (s: string) => (s === "global" ? "全局" : profiles.find((p) => p.id === s)?.name ?? s);
  const refresh = () => qc.invalidateQueries({ queryKey: ["memory"] });

  const add = async () => {
    if (!rule.trim()) return;
    await api.addRule(scope, rule.trim());
    setRule("");
    message.success("规则已保存，后续生成自动生效");
    refresh();
  };

  return (
    <div className="page">
      <div className="page-title">
        <h2>记忆中心</h2>
        <span className="desc">生成规则（每次生成注入 prompt）· 用户决策（驳回原因作为负例注入）· 历史通过用例（相似需求检索复用）</span>
      </div>
      <Row gutter={16}>
        <Col span={8}><Card size="small"><div className="kpi"><span className="k">长期规则</span><span className="v">{data?.stats.rules ?? "–"}</span><span className="s">按作用域注入</span></div></Card></Col>
        <Col span={8}><Card size="small"><div className="kpi"><span className="k">用户决策</span><span className="v">{Object.values(data?.stats.decisions ?? {}).reduce((a, b) => a + b, 0)}</span><span className="s">{Object.entries(data?.stats.decisions ?? {}).map(([k, v]) => `${ACTION[k]?.t ?? k} ${v}`).join(" · ") || " "}</span></div></Card></Col>
        <Col span={8}><Card size="small"><div className="kpi"><span className="k">历史通过用例</span><span className="v">{data?.stats.cases ?? "–"}</span><span className="s">人工通过的用例自动入库</span></div></Card></Col>
      </Row>
      <Card title="长期生成规则" style={{ marginTop: 16 }}>
        <Space.Compact style={{ width: "100%", marginBottom: 12 }}>
          <Select style={{ width: 200 }} value={scope} onChange={setScope} options={[{ value: "global", label: "全局" }, ...profiles.map((p) => ({ value: p.id, label: p.name }))]} />
          <Input placeholder="例如：期望结果中的时间约束需写明测量起点" value={rule} onChange={(e) => setRule(e.target.value)} onPressEnter={add} />
          <Button type="primary" icon={<PlusOutlined />} onClick={add}>添加规则</Button>
        </Space.Compact>
        <Table<Rule>
          size="small" rowKey="id" loading={isLoading} dataSource={data?.rules} pagination={false} locale={{ emptyText: "暂无规则。可以在这里添加，或对监督 Agent 说“以后……”" }}
          columns={[
            { title: "#", dataIndex: "id", width: 60 },
            { title: "作用域", dataIndex: "scope", width: 170, render: (s) => <Tag color={s === "global" ? "blue" : undefined}>{scopeName(s)}</Tag> },
            { title: "规则", dataIndex: "rule" },
            { title: "来源", dataIndex: "source", width: 110, render: (s) => SOURCE[s] ?? s },
            { title: "时间", dataIndex: "ts", width: 110, render: fmtTime },
            { title: "", width: 70, render: (_, r) => <Popconfirm title="停用这条规则？" description="停用后不再注入生成，审计记录保留" onConfirm={async () => { await api.deleteRule(r.id); refresh(); }}><Button type="link" size="small" danger>停用</Button></Popconfirm> },
          ]}
        />
      </Card>
      <Card title="用户决策记录" style={{ marginTop: 16 }} extra={<Select allowClear placeholder="动作" style={{ width: 120 }} value={act} onChange={setAct} options={Object.entries(ACTION).map(([k, v]) => ({ value: k, label: v.t }))} />}>
        <Table<Decision>
          size="small" rowKey={(_, i) => String(i)} dataSource={(data?.decisions ?? []).filter((d) => !act || d.action === act)} pagination={{ pageSize: 15, hideOnSinglePage: true }}
          columns={[
            { title: "时间", dataIndex: "ts", width: 110, render: fmtTime },
            { title: "任务", dataIndex: "run_id", width: 110, render: (v) => <Link className="mono" to={`/runs/${v}`}>{v}</Link> },
            { title: "对象", dataIndex: "target", width: 150, render: (v) => <span className="mono">{v}</span> },
            { title: "动作", dataIndex: "action", width: 80, render: (a) => <Tag color={ACTION[a]?.c}>{ACTION[a]?.t ?? a}</Tag> },
            { title: "原因 / 补充要求", dataIndex: "reason", render: (v) => v || <span className="muted">–</span> },
          ]}
        />
      </Card>
    </div>
  );
}
