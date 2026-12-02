import { useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { App, Badge, Button, Card, Descriptions, Result, Space, Spin, Tabs, Typography } from "antd";
import { DownloadOutlined, MenuFoldOutlined, MenuUnfoldOutlined, PauseOutlined, CaretRightOutlined } from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { api, useRun } from "../../api";
import { ModelTag, RunStateTag, fmtTime } from "../../components/common";
import StageBar from "./StageBar";
import Supervisor from "./Supervisor";
import Overview from "./Overview";
import Requirements from "./Requirements";
import Dependency from "./Dependency";
import TestPoints from "./TestPoints";
import Cases from "./Cases";
import Trace from "./Trace";
import Differentiation from "./Differentiation";
import Docs from "./Docs";

export type Go = (tab: string, id?: string) => void;

export default function RunDetail() {
  const { id } = useParams();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") ?? "overview";
  const hl = sp.get("hl") ?? undefined;
  // 监督 Agent 面板：宽表格页签（用例 / 测试点 / 业务差异化）默认收起，其它页签默认展开；用户手动切换后以用户为准
  const [sidePref, setSidePref] = useState<boolean | null>(null);
  const side = sidePref ?? !["cases", "tp", "diff"].includes(tab);
  const setSide = (v: boolean) => setSidePref(v);
  const { data: run, isLoading, error } = useRun(id);
  const qc = useQueryClient();
  const { message } = App.useApp();

  if (isLoading) return <div className="page"><Spin /></div>;
  if (error || !run) return <Result status="404" title="任务不存在" subTitle={String((error as Error)?.message ?? "")} />;

  const go: Go = (t, hid) => { setSidePref(null); setSp(hid ? { tab: t, hl: hid } : { tab: t }); };
  const refresh = () => qc.invalidateQueries({ queryKey: ["run", id] });
  const ctl = async (action: "pause" | "resume") => {
    try { await api.control(run.id, action); refresh(); } catch (e) { message.error((e as Error).message); }
  };

  const a = run.artifacts;
  const cnt = (n?: number) => (n ? <Badge count={n} size="small" color="#8a9099" offset={[6, -2]} /> : null);
  const items = [
    { key: "overview", label: "总览", children: <Overview run={run} go={go} /> },
    { key: "diff", label: "业务差异化", children: <Differentiation run={run} onChanged={refresh} /> },
    { key: "docs", label: <span>文档{cnt(a.docs?.length)}</span>, children: <Docs run={run} /> },
    { key: "req", label: <span>需求{cnt(a.requirements?.length)}</span>, children: <Requirements run={run} hl={hl} /> },
    { key: "dep", label: "依赖与信号", children: <Dependency run={run} go={go} /> },
    { key: "tp", label: <span>测试点{cnt(a.test_points?.length)}</span>, children: <TestPoints run={run} hl={hl} /> },
    { key: "cases", label: <span>用例{cnt(a.cases?.length)}</span>, children: <Cases run={run} hl={hl} onChanged={refresh} /> },
    { key: "trace", label: "追溯链路", children: <Trace run={run} go={go} /> },
  ];

  return (
    <div className="page">
      <Card size="small" style={{ marginBottom: 16 }} styles={{ body: { padding: "14px 18px" } }}>
        <Space style={{ width: "100%", marginBottom: 12 }} align="start">
          <div style={{ flex: 1, minWidth: 0 }}>
            <Space size={10} align="center">
              <Typography.Title level={4} style={{ margin: 0 }} ellipsis>{run.name || run.id}</Typography.Title>
              <RunStateTag state={run.state} />
            </Space>
            <Descriptions size="small" column={5} style={{ marginTop: 6 }} items={[
              { key: "id", label: "任务 ID", children: <span className="mono">{run.id}</span> },
              { key: "p", label: "业务线", children: run.profile },
              { key: "m", label: "模型", children: <ModelTag model={run.model} /> },
              { key: "t", label: "创建时间", children: fmtTime(run.created_at) },
              { key: "c", label: "用例", children: a.cases?.length ?? 0 },
            ]} />
          </div>
          <Space>
            {run.state === "running" && <Button icon={<PauseOutlined />} onClick={() => ctl("pause")}>暂停</Button>}
            {run.state === "paused" && <Button type="primary" icon={<CaretRightOutlined />} onClick={() => ctl("resume")}>继续</Button>}
            <Button icon={<DownloadOutlined />} disabled={!a.cases?.length} href={api.exportUrl(run.id)}>导出 MeterSphere CSV</Button>
            <Button icon={side ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />} type={side ? "default" : "primary"} ghost={!side} onClick={() => setSide(!side)}>
              {side ? "收起监督 Agent" : "监督 Agent"}
            </Button>
          </Space>
        </Space>
        <StageBar run={run} onChanged={refresh} />
      </Card>

      <div className={`run-layout ${side ? "" : "no-side"}`}>
        <Card styles={{ body: { paddingTop: 4 } }}>
          <Tabs activeKey={tab} onChange={(k) => go(k)} items={items} destroyOnHidden />
        </Card>
        {side && (
          <div className="side-sticky">
            <Supervisor run={run} onChanged={refresh} />
          </div>
        )}
      </div>
    </div>
  );
}
