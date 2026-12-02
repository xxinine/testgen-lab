import { useMemo, useState } from "react";
import { Button, Card, Input, Progress, Select, Space, Table, Tooltip, Typography } from "antd";
import { PlusOutlined } from "@ant-design/icons";
import { useNavigate } from "react-router-dom";
import { useProfiles, useRuns } from "../api";
import { CASE_STATUS_ORDER, ModelTag, RunStateTag, caseStatusText, fmtTime, pct } from "../components/common";
import type { RunState, RunSummary } from "../types";

const STATES: { value: RunState; label: string }[] = [
  { value: "running", label: "运行中" }, { value: "paused", label: "已暂停" }, { value: "done", label: "已完成" },
  { value: "failed", label: "失败" }, { value: "interrupted", label: "已中断" },
];

export default function RunList() {
  const nav = useNavigate();
  const { data: runs = [], isLoading } = useRuns();
  const { data: profiles = [] } = useProfiles();
  const [q, setQ] = useState("");
  const [profile, setProfile] = useState<string>();
  const [state, setState] = useState<RunState>();

  const rows = useMemo(
    () => runs.filter((r) => (!q || (r.name + r.id).toLowerCase().includes(q.toLowerCase())) && (!profile || r.profile_id === profile) && (!state || r.state === state)),
    [runs, q, profile, state],
  );

  return (
    <div className="page">
      <div className="page-title">
        <h2>生成任务</h2>
        <span className="desc">共 {runs.length} 个任务，重启服务后历史任务仍可查看、编辑和重跑</span>
        <span style={{ flex: 1 }} />
        <Button type="primary" icon={<PlusOutlined />} onClick={() => nav("/runs/new")}>新建生成任务</Button>
      </div>
      <Card>
        <Space style={{ marginBottom: 12 }} wrap>
          <Input.Search allowClear placeholder="搜索任务名称 / ID" style={{ width: 260 }} onSearch={setQ} onChange={(e) => !e.target.value && setQ("")} />
          <Select allowClear placeholder="业务线" style={{ width: 180 }} value={profile} onChange={setProfile} options={profiles.map((p) => ({ value: p.id, label: p.name }))} />
          <Select allowClear placeholder="状态" style={{ width: 120 }} value={state} onChange={setState} options={STATES} />
        </Space>
        <Table<RunSummary>
          rowKey="id"
          loading={isLoading}
          dataSource={rows}
          pagination={{ pageSize: 15, hideOnSinglePage: true }}
          onRow={(r) => ({ onClick: () => nav(`/runs/${r.id}`), style: { cursor: "pointer" } })}
          columns={[
            { title: "任务", dataIndex: "name", ellipsis: true, width: 300, render: (v, r) => <Space direction="vertical" size={0}><Typography.Text strong>{v}</Typography.Text><span className="muted mono">{r.id}</span></Space> },
            { title: "业务线", dataIndex: "profile", width: 150 },
            { title: "模型", dataIndex: "model", width: 190, render: (m) => <ModelTag model={m} /> },
            { title: "状态", dataIndex: "state", width: 190, render: (s, r) => <Space size={6}><RunStateTag state={s} />{s !== "done" && <span className="muted">{r.stage_cn}</span>}</Space> },
            { title: "需求 / 测试点 / 用例", width: 150, render: (_, r) => <span className="mono">{r.n_reqs} / {r.n_tps} / {r.n_cases}</span> },
            {
              title: "用例状态", width: 200,
              render: (_, r) => {
                if (!r.n_cases) return <span className="muted">–</span>;
                const ok = (r.case_status.auto_pass ?? 0) + (r.case_status.approved ?? 0) + (r.case_status.edited ?? 0);
                const tip = CASE_STATUS_ORDER.filter((k) => r.case_status[k]).map((k) => `${caseStatusText(k)} ${r.case_status[k]}`).join(" · ");
                return <Tooltip title={tip}><Progress percent={Math.round((ok * 100) / r.n_cases)} size="small" format={(p) => `可用 ${p}%`} /></Tooltip>;
              },
            },
            { title: "画像符合率", dataIndex: "conformance_rate", width: 100, align: "right", render: (v) => pct(v) },
            { title: "待澄清", dataIndex: "n_issues", width: 80, align: "right" },
            { title: "创建时间", dataIndex: "created_at", width: 110, render: fmtTime, sorter: (a, b) => a.created_at - b.created_at },
          ]}
        />
      </Card>
    </div>
  );
}
