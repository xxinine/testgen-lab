import { useState } from "react";
import { App, Button, Input, Popconfirm, Steps, Tooltip } from "antd";
import { RedoOutlined } from "@ant-design/icons";
import { api } from "../../api";
import type { RunSnapshot, StageKey } from "../../types";

const ORDER: StageKey[] = ["ingest", "extract", "analyze", "design", "generate", "review"];

/** 从事件日志里取每个阶段最近一次的完成摘要（耗时 / tokens / 产出数） */
function stageNote(run: RunSnapshot, s: StageKey) {
  const name = run.stage_cn[s];
  const ev = [...run.events].reverse().find((e) => e.msg.startsWith(`完成：${name}`) || e.msg.startsWith(`${name} 失败`));
  if (!ev) return undefined;
  const m = ev.msg.match(/^完成：\S+（([\d.]+)s[^）]*）(.*)$/);
  return m ? `${m[2]} · ${m[1]}s` : ev.msg.replace(`${name} `, "");
}

export default function StageBar({ run, onChanged }: { run: RunSnapshot; onChanged: () => void }) {
  const { message } = App.useApp();
  const [fb, setFb] = useState("");
  const current = Math.max(0, ORDER.findIndex((s) => run.status[s] === "running" || run.status[s] === "failed"));
  const doneAll = ORDER.every((s) => run.status[s] === "done");
  const canRerun = run.state !== "running";

  const rerun = async (stage: StageKey) => {
    try {
      await api.control(run.id, "rerun", { stage, feedback: fb });
      setFb("");
      message.success(`已从「${run.stage_cn[stage]}」重跑`);
      onChanged();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  return (
    <Steps
      size="small"
      current={doneAll ? ORDER.length : current}
      items={ORDER.map((s) => {
        const st = run.status[s];
        const status = st === "done" ? "finish" : st === "running" ? "process" : st === "failed" ? "error" : "wait";
        const note = stageNote(run, s);
        return {
          status,
          title: (
            <span>
              {run.stage_cn[s]}
              {s !== "ingest" && (
                <Popconfirm
                  icon={null}
                  title={`从「${run.stage_cn[s]}」重跑`}
                  description={
                    <div style={{ width: 300 }}>
                      <div className="muted" style={{ marginBottom: 6 }}>其后的阶段会全部重跑。补充要求（可空）：</div>
                      <Input.TextArea rows={3} value={fb} onChange={(e) => setFb(e.target.value)} placeholder="例如：期望结果里的时间约束要写明测量起点" />
                    </div>
                  }
                  okText="重跑"
                  disabled={!canRerun}
                  onConfirm={() => rerun(s)}
                >
                  <Tooltip title={canRerun ? "从此阶段重跑" : "运行中，请先暂停"}>
                    <Button type="text" size="small" icon={<RedoOutlined />} disabled={!canRerun} style={{ marginLeft: 2 }} />
                  </Tooltip>
                </Popconfirm>
              )}
            </span>
          ),
          description: <span style={{ fontSize: 12 }}>{st === "running" ? "进行中…" : note ?? (st === "pending" ? "待执行" : "")}</span>,
        };
      })}
    />
  );
}
