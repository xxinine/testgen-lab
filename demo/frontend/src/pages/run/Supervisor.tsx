import { useEffect, useRef, useState } from "react";
import { Button, Card, Input, Space, Tabs, Tag, Tooltip } from "antd";
import { RobotOutlined, SendOutlined, ToolOutlined } from "@ant-design/icons";
import { api } from "../../api";
import { Spin } from "../../components/common";
import type { ChatAction, RunSnapshot } from "../../types";

interface Msg { role: "user" | "assistant"; text: string; actions?: ChatAction[] }
// 对话按任务保存在内存里，切换页签 / 收起面板不丢失
const HISTORY = new Map<string, Msg[]>();

const QUICK = [
  "现在进度如何？",
  "需求依赖和信号顺序是怎样的？",
  "有哪些待澄清问题？",
  "继续",
  "以后前置条件里必须写明车型和软件版本，并重新生成",
];

const TOOL_CN: Record<string, string> = {
  get_status: "查询状态", query_artifacts: "检索产出物", pause_run: "暂停", resume_run: "继续",
  rerun_stage: "重跑阶段", update_case: "更新用例", add_rule: "沉淀规则",
};

export default function Supervisor({ run, onChanged }: { run: RunSnapshot; onChanged: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>(() => HISTORY.get(run.id) ?? [
    { role: "assistant", text: `我是监督 Agent，会持续跟踪任务 ${run.id} 的执行。可以问我进度、需求依赖、待澄清问题，也可以让我暂停、继续、重跑某个阶段、驳回用例或沉淀长期规则。` },
  ]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const logBox = useRef<HTMLDivElement>(null);

  useEffect(() => { HISTORY.set(run.id, msgs); box.current?.scrollTo({ top: 1e9 }); }, [msgs, run.id]);
  useEffect(() => { logBox.current?.scrollTo({ top: 1e9 }); }, [run.events.length]);

  async function send(text?: string) {
    const t = (text ?? q).trim();
    if (!t || busy) return;
    setQ("");
    setMsgs((m) => [...m, { role: "user", text: t }]);
    setBusy(true);
    try {
      const r = await api.chat(run.id, t);
      setMsgs((m) => [...m, { role: "assistant", text: r.reply, actions: r.actions }]);
      onChanged();
    } catch (e) {
      setMsgs((m) => [...m, { role: "assistant", text: `出错了：${(e as Error).message}` }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card size="small" styles={{ body: { paddingTop: 0 } }}>
      <Tabs
        size="small"
        items={[
          {
            key: "agent",
            label: <span><RobotOutlined /> 监督 Agent</span>,
            children: (
              <>
                <div className="chat-box" ref={box}>
                  {msgs.map((m, i) => (
                    <div key={i} className={`msg ${m.role}`}>
                      {m.text}
                      {!!m.actions?.length && (
                        <div className="acts">
                          {m.actions.map((a, j) => (
                            <Tooltip key={j} title={<pre style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 11 }}>{JSON.stringify(a.input, null, 1)}{"\n→ "}{a.result}</pre>}>
                              <Tag icon={<ToolOutlined />} bordered={false} color="blue">{TOOL_CN[a.tool] ?? a.tool}</Tag>
                            </Tooltip>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  {busy && <div className="msg assistant"><Spin text={run.mode === "real" ? `${run.model} 思考中…` : "处理中…"} /></div>}
                </div>
                <Space size={[4, 4]} wrap style={{ margin: "8px 0" }}>
                  {QUICK.map((x) => <Button key={x} size="small" onClick={() => send(x)} disabled={busy}>{x}</Button>)}
                </Space>
                <Space.Compact style={{ width: "100%" }}>
                  <Input placeholder="例如：REQ-003 的信号处理顺序是什么？" value={q} onChange={(e) => setQ(e.target.value)} onPressEnter={() => send()} disabled={busy} />
                  <Button type="primary" icon={<SendOutlined />} onClick={() => send()} loading={busy} />
                </Space.Compact>
              </>
            ),
          },
          {
            key: "log",
            label: "运行日志",
            children: (
              <div className="log-box" ref={logBox} style={{ height: "calc(100vh - 300px)", minHeight: 300 }}>
                {run.events.map((e, i) => <div key={i} className={e.level}>{e.ts} {e.msg}</div>)}
              </div>
            ),
          },
        ]}
      />
    </Card>
  );
}
