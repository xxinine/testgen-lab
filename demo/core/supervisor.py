"""监督 Agent：贯穿整个生成过程，追踪执行状态、回答问题、对用户意图做决策。

意图 → 动作
- 问状态/进度          → get_status
- 问内容（某需求/用例/依赖/待澄清问题）→ query_artifacts（检索产出物后回答）
- “先停一下/暂停”      → pause_run
- “继续”              → resume_run
- “用例X期望不对，重新生成，要求…” → rerun_stage(stage, feedback)  + 可选 add_rule 沉淀
- “以后都要…”         → add_rule（长期记忆）
- “驳回/通过 TC-xxx”  → update_case

real 模式：Foundry 模型（与本次运行所选模型一致）+ 工具调用（手写工具循环，便于在每次调用前做权限/审计）；
mock 模式：关键词意图路由，演示同样的动作。
"""
from __future__ import annotations

import json
import re
from typing import List

from . import llm, memory
from .pipeline import STAGES, STAGE_CN, Run

SYSTEM = """你是“测试用例生成流水线”的监督助手，服务于座舱集成验证的测试工程师。
你可以通过工具查看运行状态、检索产出物（需求、依赖分析、测试点、用例、评审结果）、暂停/继续/从某阶段重跑、驳回或通过用例、沉淀长期生成规则。
工作原则：
- 回答前先用工具获取事实，不臆测；回答简洁，引用具体编号（REQ-xxx / TP-xxx / TC-xxx）。
- 用户表达“以后/每次/都要”等长期偏好时，调用 add_rule 沉淀规则，并告知作用域。
- 重跑前判断应从哪个阶段开始：需求理解有误→extract；依赖/信号顺序问题→analyze；覆盖不全→design；写法/格式问题→generate。
- 运行中重跑需先暂停。破坏性操作（批量驳回）先向用户确认。"""

TOOLS = [
    {"name": "get_status", "description": "获取当前运行的各阶段状态、最近日志与统计。", "strict": True,
     "input_schema": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}},
    {"name": "query_artifacts", "description": "检索产出物。kind: requirements/analysis/test_points/cases/trace；keyword 可为编号或关键词，空串表示全部（会截断）。", "strict": True,
     "input_schema": {"type": "object", "properties": {"kind": {"type": "string", "enum": ["requirements", "analysis", "test_points", "cases", "trace"]}, "keyword": {"type": "string"}},
                      "required": ["kind", "keyword"], "additionalProperties": False}},
    {"name": "pause_run", "description": "在当前阶段完成后暂停流水线。", "strict": True,
     "input_schema": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}},
    {"name": "resume_run", "description": "继续已暂停的流水线。", "strict": True,
     "input_schema": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}},
    {"name": "rerun_stage", "description": "从指定阶段重跑（其后阶段全部重跑），feedback 为给模型的补充要求。", "strict": True,
     "input_schema": {"type": "object", "properties": {"stage": {"type": "string", "enum": STAGES}, "feedback": {"type": "string"}},
                      "required": ["stage", "feedback"], "additionalProperties": False}},
    {"name": "update_case", "description": "驳回或通过一条用例。", "strict": True,
     "input_schema": {"type": "object", "properties": {"case_id": {"type": "string"}, "action": {"type": "string", "enum": ["reject", "approve"]}, "reason": {"type": "string"}},
                      "required": ["case_id", "action", "reason"], "additionalProperties": False}},
    {"name": "add_rule", "description": "沉淀一条长期生成规则。scope: global 或业务线ID（vehicle_voice/tsp_api/web_admin）。", "strict": True,
     "input_schema": {"type": "object", "properties": {"scope": {"type": "string"}, "rule": {"type": "string"}},
                      "required": ["scope", "rule"], "additionalProperties": False}},
]


# OpenAI function calling 格式
OA_TOOLS = [{"type": "function", "function": {"name": t["name"], "description": t["description"],
                                              "parameters": t["input_schema"], "strict": True}} for t in TOOLS]


def _exec(run: Run, name: str, args: dict) -> str:
    a = run.artifacts
    if name == "get_status":
        cases = a.get("cases", [])
        st = {}
        for c in cases:
            st[c.get("status", "draft")] = st.get(c.get("status", "draft"), 0) + 1
        return json.dumps({"state": run.state, "stages": {STAGE_CN[k]: v for k, v in run.status.items()},
                           "case_status": st, "recent_events": run.events[-6:]}, ensure_ascii=False)
    if name == "query_artifacts":
        kind, kw = args["kind"], args.get("keyword", "")
        data = run.trace() if kind == "trace" else a.get(kind)
        if data is None:
            return "该产出物尚未生成"
        if kind == "analysis":
            data = [data] if not kw else [i for i in data["issues"] if kw in json.dumps(i, ensure_ascii=False)] or data["signal_orders"]
        items = [x for x in data if kw in json.dumps(x, ensure_ascii=False)] if kw else data
        return json.dumps(items[:15], ensure_ascii=False)[:12000]
    if name == "pause_run":
        run.pause(); return "已请求暂停"
    if name == "resume_run":
        run.resume(); return "已继续"
    if name == "rerun_stage":
        if run.state == "running":
            run.pause()
            return "流水线正在运行，已请求暂停；请在暂停后再次发起重跑"
        run.rerun(args["stage"], args.get("feedback", "")); return f"已从 {STAGE_CN[args['stage']]} 重跑"
    if name == "update_case":
        c = run.update_case(args["case_id"], args["action"], args.get("reason", ""))
        return f"{c['case_id']} → {c['status']}"
    if name == "add_rule":
        rid = memory.add_rule(args["scope"], args["rule"], "supervisor")
        return f"规则 #{rid} 已保存（作用域 {args['scope']}），后续生成自动生效"
    return "未知工具"


def chat(run: Run, user_msg: str) -> dict:
    run.chat.append({"role": "user", "content": user_msg})
    if llm.is_real(run.model):
        reply, actions = _chat_real(run)
    else:
        reply, actions = _chat_mock(run, user_msg)
    return {"reply": reply, "actions": actions}


def _chat_real(run: Run):
    actions = []
    msgs = list(run.chat)
    start = len(msgs)
    for _ in range(8):
        msg = llm.tool_turn(SYSTEM, msgs, OA_TOOLS, model=run.model)
        calls = msg.get("tool_calls") or []
        msgs.append({"role": "assistant", "content": msg.get("content") or "", **({"tool_calls": calls} if calls else {})})
        if not calls:
            break
        for c in calls:
            fn = c["function"]
            try:
                args = json.loads(fn.get("arguments") or "{}")
                out = _exec(run, fn["name"], args)
            except Exception as e:  # 工具错误回传给模型，让它自行调整
                args, out = {}, f"工具执行失败：{type(e).__name__}: {e}"
            actions.append({"tool": fn["name"], "input": args, "result": out[:200]})
            msgs.append({"role": "tool", "tool_call_id": c["id"], "content": out})
    run.chat = msgs  # 保留完整历史（含 tool_calls / tool 结果）
    # 模型可能在调用工具的同时输出文字，本轮所有文字都要返回给用户
    reply = "\n\n".join(m["content"].strip() for m in msgs[start:] if m.get("role") == "assistant" and (m.get("content") or "").strip())
    return reply or "（已执行上述操作）", actions


def _chat_mock(run: Run, m: str):
    acts = []

    def do(name, **kw):
        out = _exec(run, name, kw)
        acts.append({"tool": name, "input": kw, "result": out[:200]})
        return out

    ids = re.findall(r"(?:TC|TP|REQ)-[\w-]+", m)
    if re.search(r"暂停|停一下|先停", m):
        reply = do("pause_run") + "。当前阶段完成后会停住，你可以检查、编辑后说“继续”。"
    elif re.search(r"继续|恢复", m):
        reply = do("resume_run")
    elif re.search(r"以后|每次|都要|一律", m):
        reply = do("add_rule", scope=run.profile["id"], rule=re.sub(r"[，,]?\s*(并|然后)?\s*重新生成.*$|^以后", "", m))
        if "重" in m:
            reply += "；" + do("rerun_stage", stage="generate", feedback=m)
    elif re.search(r"驳回", m) and ids:
        reply = do("update_case", case_id=ids[0], action="reject", reason=m)
    elif re.search(r"通过", m) and ids:
        reply = do("update_case", case_id=ids[0], action="approve", reason="")
    elif re.search(r"重跑|重新生成|重新抽取|重新设计", m):
        stage = "extract" if "需求" in m or "抽取" in m else "analyze" if "依赖" in m or "信号" in m else \
                "design" if "测试点" in m or "覆盖" in m else "generate"
        reply = do("rerun_stage", stage=stage, feedback=m)
    elif ids:
        kind = {"TC": "cases", "TP": "test_points", "REQ": "requirements"}[ids[0].split("-")[0]]
        data = json.loads(do("query_artifacts", kind=kind, keyword=ids[0]) or "[]")
        reply = "找到：\n" + json.dumps(data[:1], ensure_ascii=False, indent=1)[:1500] if data else "未找到"
    elif re.search(r"依赖|顺序|信号", m):
        an_ = run.artifacts.get("analysis")
        reply = ("需求执行顺序：" + " → ".join(an_["req_order"]) + "\n" +
                 "\n".join(f"{s['req_id']} 信号处理顺序：" + " → ".join(s["order"]) for s in an_["signal_orders"])) if an_ else "依赖分析尚未完成"
        acts.append({"tool": "query_artifacts", "input": {"kind": "analysis"}, "result": "..."})
    elif re.search(r"澄清|问题|风险", m):
        an_ = run.artifacts.get("analysis")
        reply = "\n".join(f"[{i['type']}] {i['detail']}" for i in an_["issues"]) if an_ else "尚未分析"
    else:
        st = json.loads(do("get_status"))
        reply = f"运行状态：{st['state']}；" + "，".join(f"{k}:{v}" for k, v in st["stages"].items()) + \
                (f"；用例状态 {st['case_status']}" if st["case_status"] else "")
    run.chat.append({"role": "assistant", "content": reply})
    return reply, acts
