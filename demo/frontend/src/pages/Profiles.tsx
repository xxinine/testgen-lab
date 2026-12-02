import { useState } from "react";
import { Card, Descriptions, Space, Tabs, Tag, Typography } from "antd";
import { useProfiles } from "../api";
import { MechanismFlow, ProfileCompareTable } from "../components/profile";

export default function Profiles() {
  const { data: profiles = [] } = useProfiles();
  const [cur, setCur] = useState<string>();
  const p = profiles.find((x) => x.id === (cur ?? profiles[0]?.id));
  return (
    <div className="page">
      <div className="page-title">
        <h2>业务画像</h2>
        <span className="desc">每条业务线一份画像（profiles/*.json），驱动测试点设计、用例生成、质量评审与记忆的差异化</span>
      </div>
      <Card title="三条业务线对照" style={{ marginBottom: 16 }}>
        <ProfileCompareTable profiles={profiles} current={p?.id} />
      </Card>
      {p && (
        <Card>
          <Tabs activeKey={p.id} onChange={setCur} items={profiles.map((x) => ({ key: x.id, label: x.name }))} />
          <Space direction="vertical" size={16} style={{ width: "100%" }}>
            <Descriptions size="small" bordered column={2} items={[
              { key: "id", label: "画像 ID", children: <span className="mono">{p.id}</span> },
              { key: "d", label: "领域", children: p.domain === "embedded" ? "嵌入式" : "非嵌入式" },
              { key: "f", label: "测试关注点", span: 2, children: p.focus },
              { key: "m", label: "测试方法", span: 2, children: p.test_methods.map((m) => <Tag key={m} color={p.must_cover_methods?.includes(m) ? "blue" : undefined}>{m}{p.must_cover_methods?.includes(m) ? "（必测）" : ""}</Tag>) },
              { key: "r", label: "必填字段", span: 2, children: p.required_fields.map((m) => <Tag key={m} bordered={false} className="mono">{m}</Tag>) },
              ...(p.conformance ?? []).map((c, i) => ({
                key: `c${i}`, label: `写法规则 ${i + 1}`, span: 2,
                children: <Space><span>{c.desc}</span><Tag bordered={false}>{({ preconditions: "前置", steps: "步骤", expected: "期望" } as Record<string, string>)[c.field]}</Tag><Typography.Text code className="mono">{c.pattern}</Typography.Text></Space>,
              })),
            ]} />
            <div>
              <Typography.Title level={5}>差异化如何生效</Typography.Title>
              <MechanismFlow p={p} />
            </div>
          </Space>
        </Card>
      )}
    </div>
  );
}
