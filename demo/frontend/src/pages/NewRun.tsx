import { useEffect, useState } from "react";
import { App, Button, Card, Checkbox, Col, Descriptions, Row, Select, Space, Table, Tag, Timeline, Typography, Upload } from "antd";
import { FileTextOutlined, InboxOutlined, RocketOutlined } from "@ant-design/icons";
import { ModelTag } from "../components/common";
import type { UploadFile } from "antd";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, useHealth, useModels, useProfiles } from "../api";
import type { StageKey } from "../types";

const DOC_TYPES = ["PRD", "SWRD", "SWRS", "UI", "API", "WEB", "SIGNAL_MATRIX", "OTHER"];

// 仅用于预览展示；最终以后端解析时的自动识别为准
const guessType = (n: string) => {
  const u = n.toUpperCase();
  if (/信号矩阵|SIGNAL|DBC/.test(u)) return "SIGNAL_MATRIX";
  if (/页面说明|管理端/.test(u)) return "WEB";
  if (/接口说明|接口文档|OPENAPI|SWAGGER/.test(u)) return "API";
  for (const t of ["SWRS", "SWRD", "PRD"]) if (u.includes(t)) return t;
  if (/UI|UE|FIGMA|交互|视觉/.test(u)) return "UI";
  return "自动识别";
};

const toB64 = (f: File) =>
  new Promise<string>((ok, err) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",")[1]);
    r.onerror = err;
    r.readAsDataURL(f);
  });

export default function NewRun() {
  const nav = useNavigate();
  const { message } = App.useApp();
  const { data: profiles = [] } = useProfiles();
  const { data: models } = useModels();
  const { data: health } = useHealth();
  const { data: samples = [] } = useQuery({ queryKey: ["samples"], queryFn: api.samples });

  const [profile, setProfile] = useState("vehicle_voice");
  const [model, setModel] = useState<string>();
  const [picked, setPicked] = useState<string[]>([]);
  const [files, setFiles] = useState<UploadFile[]>([]);
  const [docTypes, setDocTypes] = useState<Record<string, string>>({});
  const [pauses, setPauses] = useState<StageKey[]>(["analyze"]);
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (models && !model) setModel(models.default); }, [models, model]);
  // 按业务线推荐示例文档：本业务线文档 + 车端 PRD（提供功能上下文）+ 信号矩阵；不选其它业务线自己的文档
  const recommend = (pid: string) => {
    const own = new Set(profiles.find((p) => p.id === pid)?.doc_types ?? []);
    const others = new Set(profiles.filter((p) => p.id !== pid).flatMap((p) => p.doc_types ?? []).filter((t) => !own.has(t)));
    return samples.filter((n) => !others.has(guessType(n)) || guessType(n) === "PRD");
  };
  useEffect(() => { if (samples.length && profiles.length) setPicked(recommend(profile)); }, [samples, profiles, profile]); // eslint-disable-line react-hooks/exhaustive-deps

  const cur = profiles.find((p) => p.id === profile);
  const docs = [
    ...picked.map((n) => ({ key: n, name: n, type: guessType(n) })),
    ...files.map((f) => ({ key: f.uid, name: f.name, type: docTypes[f.uid] ?? guessType(f.name) })),
  ];
  const curModel = models?.models.find((m) => m.id === model);

  async function submit() {
    if (!picked.length && !files.length) return message.warning("请至少选择或上传一个文档");
    setBusy(true);
    try {
      const uploads = await Promise.all(
        files.map(async (f) => ({ name: f.name, b64: await toB64(f.originFileObj as File), doc_type: docTypes[f.uid] })),
      );
      const r = await api.createRun({ profile, model: model!, samples: picked, uploads, pause_after: pauses });
      message.success("任务已创建");
      nav(`/runs/${r.id}`);
    } catch (e) {
      message.error(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-title">
        <h2>新建生成任务</h2>
        <span className="desc">支持 md / txt / csv / docx / xlsx / pdf / 图片 / xmind，单文件或多文件组合；PRD / SWRD / SWRS / UI / 信号矩阵自动识别</span>
      </div>
      <div className="newrun">
      <div>

      <Card title="① 业务线" extra={<span className="muted">不同业务线使用不同的业务画像，差异化生成测试点与用例</span>} style={{ marginBottom: 16 }}>
        <Row gutter={12}>
          {profiles.map((p) => (
            <Col span={8} key={p.id}>
              <Card
                size="small"
                hoverable
                onClick={() => setProfile(p.id)}
                style={{ borderColor: p.id === profile ? "var(--accent)" : undefined, background: p.id === profile ? "var(--accent-soft)" : undefined, height: "100%" }}
              >
                <Space direction="vertical" size={6} style={{ width: "100%" }}>
                  <Space><Typography.Text strong>{p.name}</Typography.Text><Tag bordered={false}>{p.domain === "embedded" ? "嵌入式" : "非嵌入式"}</Tag></Space>
                  <span className="muted" style={{ fontSize: 12 }}>{p.focus}</span>
                  <div>{p.test_methods.map((m) => <Tag key={m} style={{ marginBottom: 4 }}>{m}</Tag>)}</div>
                </Space>
              </Card>
            </Col>
          ))}
        </Row>
      </Card>

      <Card title="② 推理模型" style={{ marginBottom: 16 }}>
        <Space align="start" size={24} wrap>
          <Select
            style={{ width: 360 }}
            value={model}
            onChange={setModel}
            options={models?.models.map((m) => ({
              value: m.id, disabled: !m.available,
              label: <Space><span>{m.label}</span>{m.id === models.default && <Tag color="blue" bordered={false}>默认</Tag>}{m.id !== "mock" && <span className="muted">{m.region}</span>}</Space>,
            }))}
          />
          {curModel && (
            <span className="muted" style={{ lineHeight: "32px" }}>
              {curModel.id === "mock" ? "不调用模型，各阶段使用规则引擎（离线演示）" : `${curModel.id} · ${curModel.vendor} · 端点 ${curModel.region} · ${curModel.note}`}
            </span>
          )}
        </Space>
        {health && !Object.keys(health.endpoints).length && <Typography.Paragraph type="warning" style={{ marginTop: 8 }}>未配置 Foundry 端点，仅可使用规则引擎。</Typography.Paragraph>}
      </Card>

      <Card title="③ 输入文档" style={{ marginBottom: 16 }}>
        <Row gutter={24}>
          <Col span={10}>
            <Space style={{ width: "100%", justifyContent: "space-between" }}>
              <Typography.Text strong>示例文档</Typography.Text>
              <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setPicked(samples)}>全选（用于三条业务线对比）</Button>
            </Space>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>已按业务线推荐；其它业务线的文档会作为上下文，不为其生成用例</div>
            <Checkbox.Group style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }} value={picked} onChange={(v) => setPicked(v as string[])}
              options={samples.map((s) => ({ value: s, label: <span>{s} <Tag bordered={false} style={{ marginLeft: 4 }}>{guessType(s)}</Tag></span> }))} />
          </Col>
          <Col span={14}>
            <Upload.Dragger multiple fileList={files} beforeUpload={() => false} onChange={({ fileList }) => setFiles(fileList)} showUploadList={false}>
              <p className="ant-upload-drag-icon"><InboxOutlined /></p>
              <p className="ant-upload-text">点击或拖拽上传需求文档</p>
              <p className="ant-upload-hint">飞书文档 / 飞书思维导图 / Figma 通过连接器接入</p>
            </Upload.Dragger>
            {files.length > 0 && (
              <Table
                size="small"
                style={{ marginTop: 8 }}
                rowKey="uid"
                pagination={false}
                dataSource={files}
                columns={[
                  { title: "文件", dataIndex: "name", ellipsis: true },
                  {
                    title: "文档类型", width: 170,
                    render: (_, f) => <Select size="small" allowClear placeholder="自动识别" style={{ width: 150 }} value={docTypes[f.uid]} onChange={(v) => setDocTypes({ ...docTypes, [f.uid]: v })} options={DOC_TYPES.map((t) => ({ value: t, label: t }))} />,
                  },
                  { title: "", width: 60, render: (_, f) => <Button type="link" size="small" onClick={() => setFiles(files.filter((x) => x.uid !== f.uid))}>移除</Button> },
                ]}
              />
            )}
          </Col>
        </Row>
      </Card>

      <Card title="④ 阶段性暂停点" extra={<span className="muted">在选定阶段完成后暂停，人工确认 / 编辑后继续</span>} style={{ marginBottom: 16 }}>
        <Checkbox.Group
          value={pauses}
          onChange={(v) => setPauses(v as StageKey[])}
          options={(health?.stages ?? []).map((s) => ({ value: s.key, label: `${s.name}后暂停` }))}
        />
      </Card>

      </div>

      <div className="newrun-side">
        <Card title="任务预览" styles={{ body: { paddingTop: 12 } }}>
          {cur && (
            <section className="pv-sec">
              <div className="pv-h">业务线 · {cur.name}</div>
              <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>{cur.focus}</div>
              <Descriptions size="small" column={1} colon={false} styles={{ label: { width: 64, color: "var(--ink-3)" } }} items={[
                { key: "pre", label: "前置条件", children: cur.precondition_template.join(" / ") },
                { key: "step", label: "步骤", children: cur.step_style },
                { key: "exp", label: "期望", children: cur.expected_style },
                ...(cur.must_cover_methods?.length ? [{ key: "must", label: "必测方法", children: cur.must_cover_methods.map((m) => <Tag key={m} color="blue" bordered={false}>{m}</Tag>) }] : []),
              ]} />
            </section>
          )}
          <section className="pv-sec">
            <div className="pv-h">推理模型</div>
            {curModel && <Space size={6} wrap><ModelTag model={curModel.id} /><span className="muted" style={{ fontSize: 12 }}>{curModel.id === "mock" ? "离线规则引擎" : `${curModel.vendor} · ${curModel.region} · ${curModel.note}`}</span></Space>}
          </section>
          <section className="pv-sec">
            <div className="pv-h">输入文档（{docs.length}）</div>
            {docs.length ? docs.map((d) => (
              <div key={d.key} className="pv-doc"><FileTextOutlined className="muted" /><span className="pv-doc-name" title={d.name}>{d.name}</span><Tag bordered={false} style={{ marginInlineEnd: 0 }}>{d.type}</Tag>{cur?.doc_types?.includes(d.type) && <Tag color="blue" bordered={false} style={{ marginInlineEnd: 0 }}>本业务线</Tag>}</div>
            )) : <span className="muted">尚未选择</span>}
          </section>
          <section className="pv-sec">
            <div className="pv-h">执行流程</div>
            <Timeline
              style={{ marginTop: 8, marginBottom: -16 }}
              items={(health?.stages ?? []).map((st) => ({
                color: pauses.includes(st.key) ? "orange" : "gray",
                children: <span>{st.name}{pauses.includes(st.key) && <Tag color="warning" bordered={false} style={{ marginLeft: 8 }}>完成后暂停确认</Tag>}</span>,
              }))}
            />
          </section>
          <Button type="primary" size="large" block icon={<RocketOutlined />} loading={busy} onClick={submit}>开始生成</Button>
        </Card>
      </div>
      </div>
    </div>
  );
}
