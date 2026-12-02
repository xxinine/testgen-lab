import { Collapse, Empty, Space, Table, Tag, Typography } from "antd";
import type { RunSnapshot } from "../../types";

const TYPE_COLOR: Record<string, string> = { PRD: "blue", SWRD: "purple", SWRS: "geekblue", UI: "magenta", API: "orange", WEB: "green", SIGNAL_MATRIX: "cyan", OTHER: "default" };
const TYPE_CN: Record<string, string> = { API: "接口说明", WEB: "管理端页面说明", SIGNAL_MATRIX: "信号矩阵" };

export default function Docs({ run }: { run: RunSnapshot }) {
  const docs = run.artifacts.docs;
  if (!docs) return <Empty description="文档解析完成后显示" />;
  return (
    <Collapse
      defaultActiveKey={[docs[0]?.source]}
      items={docs.map((d) => ({
        key: d.source,
        label: (
          <Space>
            <Typography.Text strong>{d.source}</Typography.Text>
            <Tag color={TYPE_COLOR[d.doc_type]}>{d.doc_type}{TYPE_CN[d.doc_type] ? ` · ${TYPE_CN[d.doc_type]}` : ""}</Tag>
            <Tag bordered={false}>{d.fmt}</Tag>
            {d.table && <span className="muted">{d.table.length} 行</span>}
          </Space>
        ),
        children: d.table?.length ? (
          <Table size="small" rowKey={(_, i) => String(i)} pagination={{ pageSize: 20, hideOnSinglePage: true }} scroll={{ x: true }} dataSource={d.table}
            columns={Object.keys(d.table[0]).map((k) => ({ title: k, dataIndex: k, render: (v: string) => <span className="mono">{v}</span> }))} />
        ) : d.text ? (
          <pre className="prompt" style={{ maxHeight: 520, overflow: "auto" }}>{d.text}</pre>
        ) : (
          <span className="muted">{d.fmt === "pdf" || d.fmt === "image" ? "版面类文档：交给多模态模型直接阅读（规则引擎模式下不解析）" : "无文本内容"}</span>
        ),
      }))}
    />
  );
}
