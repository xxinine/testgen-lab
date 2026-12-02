import { useState } from "react";
import { Alert, Button, Card, Descriptions, Space, Table, Tag, Typography } from "antd";
import { ThunderboltOutlined } from "@ant-design/icons";
import { api, useHealth, useModels } from "../api";
import type { ModelInfo } from "../types";

type Ping = { ok: boolean; latency_ms: number; region?: string; error?: string } | "loading";

export default function Models() {
  const { data: health } = useHealth();
  const { data: models } = useModels();
  const [ping, setPing] = useState<Record<string, Ping>>({});

  const test = async (id: string) => {
    setPing((p) => ({ ...p, [id]: "loading" }));
    const r = await api.pingModel(id).catch((e) => ({ ok: false, latency_ms: 0, error: String(e.message) }));
    setPing((p) => ({ ...p, [id]: r }));
  };
  const testAll = () => models?.models.filter((m) => m.id !== "mock").forEach((m) => test(m.id));

  return (
    <div className="page">
      <div className="page-title">
        <h2>模型配置</h2>
        <span className="desc">Azure AI Foundry · OpenAI 兼容端点（/openai/v1）· 每个任务可单独选择模型</span>
      </div>
      {health && (
        <Card title="接入配置" style={{ marginBottom: 16 }}>
          <Descriptions size="small" bordered column={1} items={[
            { key: "d", label: "默认模型", children: <Space><Tag color="blue">{health.default_model}</Tag><span className="muted">通过环境变量 TCG_MODEL 修改；TCG_MODE=mock 时默认使用规则引擎</span></Space> },
            { key: "a", label: "鉴权方式", children: <Space><Tag>{health.auth.mode === "entra-id" ? "Entra ID（az login / 托管身份）" : "API Key（FOUNDRY_API_KEY）"}</Tag><span className="mono muted">{health.auth.scope}</span></Space> },
            ...Object.entries(health.endpoints).map(([k, v]) => ({ key: k, label: `端点 ${k}`, children: <span className="mono">{v}</span> })),
          ]} />
          {!Object.keys(health.endpoints).length && <Alert style={{ marginTop: 12 }} type="warning" showIcon message="未配置端点：请在 demo/.env 中设置 AZURE_OPENAI_ENDPOINT_<区域>" />}
        </Card>
      )}
      <Card title="可用模型" extra={<Button icon={<ThunderboltOutlined />} onClick={testAll}>全部测试连通性</Button>}>
        <Table<ModelInfo>
          rowKey="id"
          pagination={false}
          dataSource={models?.models}
          columns={[
            { title: "模型", dataIndex: "id", render: (v, m) => <Space direction="vertical" size={0}><Typography.Text strong className="mono">{v}</Typography.Text><span className="muted">{m.label}</span></Space> },
            { title: "厂商", dataIndex: "vendor", width: 100 },
            { title: "首选端点", dataIndex: "region", width: 100 },
            { title: "说明", dataIndex: "note" },
            { title: "", width: 70, render: (_, m) => m.id === models?.default && <Tag color="blue">默认</Tag> },
            {
              title: "连通性", width: 260,
              render: (_, m) => {
                if (m.id === "mock") return <span className="muted">本地规则引擎</span>;
                const p = ping[m.id];
                if (!p) return <Button size="small" onClick={() => test(m.id)}>测试</Button>;
                if (p === "loading") return <Button size="small" loading>测试中</Button>;
                return p.ok
                  ? <Space><Tag color="success">✓ 可用</Tag><span className="muted">{p.latency_ms} ms · {p.region}</span></Space>
                  : <Space direction="vertical" size={2}><Tag color="error">✕ 失败</Tag><span style={{ fontSize: 12, color: "#d03b3b" }}>{p.error}</span></Space>;
              },
            },
          ]}
        />
      </Card>
      <Card title="模型差异适配" style={{ marginTop: 16 }}>
        <ul className="list-tight" style={{ lineHeight: 2, color: "var(--ink-2)" }}>
          <li>全部生成调用使用 Structured Outputs（JSON Schema strict），产出可直接入库、可校验</li>
          <li>推理强度：GPT 系列 low / medium / high；DeepSeek 仅支持 none / high，自动映射</li>
          <li>监督 Agent 工具调用：GPT 走 Responses API（保留推理），DeepSeek 走 Chat Completions</li>
          <li>PDF：DeepSeek 不支持文件输入，先由 gpt-6.2-sol 转写为 Markdown 再输入</li>
          <li>端点路由：按首选端点调用，部署不存在时自动在其它端点查找并缓存</li>
        </ul>
      </Card>
    </div>
  );
}
