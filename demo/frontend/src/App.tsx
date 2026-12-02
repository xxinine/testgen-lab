import { useState } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Breadcrumb, Button, Layout, Menu, Space, Tag, Tooltip } from "antd";
import type { MenuProps } from "antd";
import {
  ApiOutlined, AppstoreOutlined, MenuFoldOutlined, MenuUnfoldOutlined, BookOutlined, ExperimentOutlined, IdcardOutlined, PlusCircleOutlined, UnorderedListOutlined,
} from "@ant-design/icons";
import { useHealth } from "./api";
import Dashboard from "./pages/Dashboard";
import RunList from "./pages/RunList";
import NewRun from "./pages/NewRun";
import RunDetail from "./pages/run/RunDetail";
import Profiles from "./pages/Profiles";
import Memory from "./pages/Memory";
import Eval from "./pages/Eval";
import Models from "./pages/Models";

type NavItem = { key: string; icon: React.ReactNode; label: string } | { type: "divider" };
const NAV: NavItem[] = [
  { key: "/", icon: <AppstoreOutlined />, label: "工作台" },
  { key: "/runs/new", icon: <PlusCircleOutlined />, label: "新建生成任务" },
  { key: "/runs", icon: <UnorderedListOutlined />, label: "生成任务" },
  { type: "divider" },
  { key: "/profiles", icon: <IdcardOutlined />, label: "业务画像" },
  { key: "/memory", icon: <BookOutlined />, label: "记忆中心" },
  { key: "/eval", icon: <ExperimentOutlined />, label: "评测中心" },
  { key: "/models", icon: <ApiOutlined />, label: "模型配置" },
];
const TITLES: Record<string, string> = {
  "/": "工作台", "/runs/new": "新建生成任务", "/runs": "生成任务", "/profiles": "业务画像", "/memory": "记忆中心", "/eval": "评测中心", "/models": "模型配置",
};

function selectedKey(path: string) {
  if (path === "/runs/new") return "/runs/new";
  if (path.startsWith("/runs")) return "/runs";
  return "/" + (path.split("/")[1] ?? "");
}

export default function App() {
  const [collapsed, setCollapsed] = useState(false);
  const loc = useLocation();
  const { data: health } = useHealth();
  const key = selectedKey(loc.pathname);
  const crumbs = [{ title: <Link to="/">智测平台</Link> }];
  if (loc.pathname.startsWith("/runs/") && loc.pathname !== "/runs/new") {
    crumbs.push({ title: <Link to="/runs">生成任务</Link> }, { title: <span>{loc.pathname.split("/")[2]}</span> });
  } else if (key !== "/") crumbs.push({ title: <span>{TITLES[key]}</span> });

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Sider trigger={null} collapsible collapsed={collapsed} width={220} style={{ position: "sticky", top: 0, height: "100vh", overflow: "auto", borderRight: "1px solid var(--line)" }}>
        <Link to="/" className="app-logo">
          {collapsed ? <span className="mark">智</span> : <span>智测平台<span className="sub">测试用例生成</span></span>}
        </Link>
        <Menu mode="inline" style={{ borderInlineEnd: 0, paddingTop: 4 }} selectedKeys={[key]} items={NAV.map((n): NonNullable<MenuProps["items"]>[number] => ("key" in n ? { key: n.key, icon: n.icon, label: <Link to={n.key}>{n.label}</Link> } : { type: "divider" }))} />
      </Layout.Sider>
      <Layout>
        <Layout.Header className="app-header">
          <Button type="text" icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />} onClick={() => setCollapsed(!collapsed)} style={{ marginLeft: -12 }} />
          <Breadcrumb items={crumbs} />
          <span style={{ flex: 1 }} />
          {health && (
            <Space size={8}>
              <Tooltip title="新建任务时的默认推理模型，可在模型配置中测试连通性">
                <Tag color="blue" bordered={false}>默认模型 · {health.default_model}</Tag>
              </Tooltip>
              <Tooltip title={`Scope: ${health.auth.scope}`}>
                <Tag bordered={false}>{health.auth.mode === "entra-id" ? "Entra ID 鉴权" : "API Key 鉴权"}</Tag>
              </Tooltip>
              <Tag bordered={false}>Azure AI Foundry · {Object.keys(health.endpoints).length} 个端点</Tag>
            </Space>
          )}
        </Layout.Header>
        <Layout.Content>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/runs" element={<RunList />} />
            <Route path="/runs/new" element={<NewRun />} />
            <Route path="/runs/:id" element={<RunDetail />} />
            <Route path="/profiles" element={<Profiles />} />
            <Route path="/memory" element={<Memory />} />
            <Route path="/eval" element={<Eval />} />
            <Route path="/models" element={<Models />} />
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
