import { useMemo, useState } from "react";
import { App, Button, Drawer, Empty, Form, Input, Popover, Segmented, Select, Space, Table, Tag, Tooltip, Typography } from "antd";
import { CheckOutlined, CloseOutlined, EditOutlined } from "@ant-design/icons";
import { api } from "../../api";
import { CASE_STATUS_ORDER, CaseStatusTag, caseStatusText } from "../../components/common";
import type { RunSnapshot, TestCase } from "../../types";

const lines = (s?: string) => (s ?? "").split("\n").map((x) => x.trim()).filter(Boolean);

function ScoreCell({ c }: { c: TestCase }) {
  const r = c.review;
  if (!r) return <span className="muted">–</span>;
  return (
    <Popover
      title={`评审得分 ${r.score}`}
      content={
        <div style={{ maxWidth: 320, fontSize: 12 }}>
          <div>正确性 {r.scores.correctness} · 可执行性 {r.scores.executability} · 可观测性 {r.scores.observability}</div>
          <div className="muted" style={{ marginTop: 4 }}>{r.scores.comment}</div>
        </div>
      }
    >
      <span style={{ cursor: "help", borderBottom: "1px dashed var(--ink-3)" }}>{r.score}</span>
    </Popover>
  );
}

export default function Cases({ run, hl, onChanged }: { run: RunSnapshot; hl?: string; onChanged: () => void }) {
  const { message, modal } = App.useApp();
  const cases = run.artifacts.cases;
  const [status, setStatus] = useState<string>("all");
  const [req, setReq] = useState<string>();
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<TestCase | null>(null);
  const [form] = Form.useForm();

  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    (cases ?? []).forEach((c) => (m[c.status ?? "draft"] = (m[c.status ?? "draft"] ?? 0) + 1));
    return m;
  }, [cases]);

  if (!cases) return <Empty description="用例生成完成后显示" />;
  const rows = cases.filter((c) => (status === "all" || c.status === status) && (!req || c.req_ids.includes(req)) && (!q || JSON.stringify(c).includes(q)));

  const act = async (c: TestCase, action: "approve" | "reject", reason = "") => {
    try { await api.updateCase(run.id, c.case_id, action, reason); message.success(action === "approve" ? "已通过，并存入历史用例库" : "已驳回，原因已写入记忆"); onChanged(); }
    catch (e) { message.error((e as Error).message); }
  };
  const reject = (c: TestCase) => {
    let reason = "";
    modal.confirm({
      title: `驳回 ${c.case_id}`,
      icon: null,
      content: <Input.TextArea rows={3} autoFocus placeholder="驳回原因（会写入长期记忆，后续生成自动规避）" onChange={(e) => (reason = e.target.value)} />,
      okText: "驳回",
      okButtonProps: { danger: true },
      onOk: () => act(c, "reject", reason),
    });
  };
  const openEdit = (c: TestCase) => {
    setEditing(c);
    form.setFieldsValue({ title: c.title, preconditions: c.preconditions.join("\n"), steps: c.steps.join("\n"), expected: c.expected.join("\n"), reason: "" });
  };
  const save = async () => {
    const v = await form.validateFields();
    try {
      await api.updateCase(run.id, editing!.case_id, "edit", v.reason, { title: v.title, preconditions: lines(v.preconditions), steps: lines(v.steps), expected: lines(v.expected) });
      message.success("已保存，修改前后差异已记录");
      setEditing(null);
      onChanged();
    } catch (e) { message.error((e as Error).message); }
  };

  return (
    <>
      <Space style={{ marginBottom: 10 }} wrap>
        <Segmented
          value={status}
          onChange={(v) => setStatus(v as string)}
          options={[{ value: "all", label: `全部 ${cases.length}` }, ...CASE_STATUS_ORDER.filter((s) => counts[s]).map((s) => ({ value: s, label: `${caseStatusText(s)} ${counts[s]}` }))]}
        />
        <Select allowClear placeholder="按需求筛选" style={{ width: 150 }} value={req} onChange={setReq} options={(run.artifacts.requirements ?? []).map((r) => ({ value: r.id, label: r.id }))} />
        <Input.Search allowClear placeholder="搜索用例内容 / 信号名" style={{ width: 240 }} onSearch={setQ} onChange={(e) => !e.target.value && setQ("")} />
      </Space>
      <Table<TestCase>
        size="small"
        rowKey="case_id"
        dataSource={rows}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        rowClassName={(c) => (c.case_id === hl ? "row-hl" : "")}
        scroll={{ x: 1300 }}
        columns={[
          {
            title: "用例", dataIndex: "case_id", width: 150, fixed: "left",
            render: (v, c) => <Space direction="vertical" size={2}><Typography.Text strong className="mono">{v}</Typography.Text><Space size={4}><Tag color={c.priority === "P0" ? "red" : "default"}>{c.priority}</Tag><Tag bordered={false}>{c.test_method}</Tag></Space></Space>,
          },
          { title: "标题 / 追溯", width: 220, render: (_, c) => <><div>{c.title}</div><div className="muted" style={{ fontSize: 12 }}>{c.req_ids.join(",")} ← {c.tp_ids.join(",")}</div></> },
          { title: "前置条件", width: 280, render: (_, c) => <ul className="list-tight">{c.preconditions.map((x, i) => <li key={i}>{x}</li>)}</ul> },
          { title: "步骤", width: 280, render: (_, c) => c.steps.map((x, i) => <div key={i}>{x}</div>) },
          { title: "期望结果", width: 280, render: (_, c) => <ul className="list-tight">{c.expected.map((x, i) => <li key={i}>{x}</li>)}</ul> },
          {
            title: "评审", width: 170,
            render: (_, c) => (
              <Space direction="vertical" size={4}>
                <Space size={6}><CaseStatusTag status={c.status} /><ScoreCell c={c} /></Space>
                {c.review?.hard_errors.map((e, i) => <div key={i} style={{ color: "#d03b3b", fontSize: 12 }}>✕ {e}</div>)}
                {c.reject_reason && <div className="muted" style={{ fontSize: 12 }}>驳回：{c.reject_reason}</div>}
              </Space>
            ),
          },
          {
            title: "操作", width: 70, fixed: "right",
            render: (_, c) => (
              <Space direction="vertical" size={2}>
                <Tooltip title="编辑" placement="left"><Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEdit(c)} /></Tooltip>
                <Tooltip title="通过" placement="left"><Button size="small" type="text" icon={<CheckOutlined style={{ color: "#0ca30c" }} />} onClick={() => act(c, "approve")} /></Tooltip>
                <Tooltip title="驳回" placement="left"><Button size="small" type="text" icon={<CloseOutlined style={{ color: "#d03b3b" }} />} onClick={() => reject(c)} /></Tooltip>
              </Space>
            ),
          },
        ]}
      />
      <Drawer
        title={editing ? `编辑 ${editing.case_id}` : ""}
        open={!!editing}
        width={640}
        onClose={() => setEditing(null)}
        extra={<Space><Button onClick={() => setEditing(null)}>取消</Button><Button type="primary" onClick={save}>保存</Button></Space>}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="title" label="标题" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="preconditions" label="前置条件（每行一条）"><Input.TextArea autoSize={{ minRows: 4 }} /></Form.Item>
          <Form.Item name="steps" label="步骤（每行一条）"><Input.TextArea autoSize={{ minRows: 4 }} /></Form.Item>
          <Form.Item name="expected" label="期望结果（每行一条）"><Input.TextArea autoSize={{ minRows: 4 }} /></Form.Item>
          <Form.Item name="reason" label="修改原因" extra="可选；修改前后差异和原因会记录到记忆中心，用于提炼规则"><Input /></Form.Item>
        </Form>
      </Drawer>
    </>
  );
}
