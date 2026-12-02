import { useMemo, useState } from "react";
import { Empty, Select, Space, Table, Tag } from "antd";
import type { RunSnapshot, TestPoint } from "../../types";

export default function TestPoints({ run, hl }: { run: RunSnapshot; hl?: string }) {
  const tps = run.artifacts.test_points;
  const [req, setReq] = useState<string>();
  const [method, setMethod] = useState<string>();
  const methods = useMemo(() => [...new Set((tps ?? []).map((t) => t.method))], [tps]);
  if (!tps) return <Empty description="测试点设计完成后显示" />;
  const rows = tps.filter((t) => (!req || t.req_id === req) && (!method || t.method === method));
  return (
    <>
      <Space style={{ marginBottom: 10 }}>
        <Select allowClear placeholder="按需求筛选" style={{ width: 160 }} value={req} onChange={setReq} options={(run.artifacts.requirements ?? []).map((r) => ({ value: r.id, label: r.id }))} />
        <Select allowClear placeholder="按测试方法筛选" style={{ width: 180 }} value={method} onChange={setMethod} options={methods.map((m) => ({ value: m, label: m }))} />
        <span className="muted">共 {rows.length} 个测试点</span>
      </Space>
      <Table<TestPoint>
        size="small"
        rowKey="tp_id"
        dataSource={rows}
        pagination={{ pageSize: 50, hideOnSinglePage: true }}
        rowClassName={(t) => (t.tp_id === hl ? "row-hl" : "")}
        columns={[
          { title: "测试点", dataIndex: "tp_id", width: 140, render: (v) => <span className="mono">{v}</span> },
          { title: "需求", dataIndex: "req_id", width: 100 },
          { title: "测试方法", dataIndex: "method", width: 140, render: (v) => <Tag>{v}</Tag> },
          { title: "内容", dataIndex: "point" },
          { title: "依据", dataIndex: "acceptance_ref", width: 80 },
          { title: "优先级", dataIndex: "priority", width: 80, render: (v) => <Tag color={v === "P0" ? "red" : "default"}>{v}</Tag> },
        ]}
      />
    </>
  );
}
