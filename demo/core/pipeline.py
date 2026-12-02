"""流水线编排：阶段状态机 + 暂停/继续/从某阶段重跑 + 产出物与追溯链路。

流程由代码编排（确定性、可审计），模型只在单个阶段内工作；监督 Agent 通过本模块的 API 控制运行。
"""
from __future__ import annotations

import json
import os
import threading
import time
import uuid
from typing import Dict, List, Optional

from . import analysis as an
from . import llm, memory, stages
from .parsers import parse_file

STAGES = ["ingest", "extract", "analyze", "design", "generate", "review"]
STAGE_CN = {"ingest": "文档解析", "extract": "需求抽取", "analyze": "依赖与信号分析",
            "design": "测试点设计", "generate": "用例生成", "review": "质量评审"}
PROFILE_DIR = os.path.join(os.path.dirname(__file__), "..", "profiles")
RUN_DIR = os.environ.get("TCG_RUN_DIR", os.path.join(os.path.dirname(__file__), "..", "data", "runs"))
RUNS: Dict[str, "Run"] = {}


def load_profile(pid: str) -> dict:
    with open(os.path.join(PROFILE_DIR, f"{pid}.json"), encoding="utf8") as f:
        return json.load(f)


class Run:
    def __init__(self, files: List[dict], profile_id: str, pause_after: Optional[List[str]] = None,
                 model: Optional[str] = None):
        self.id = uuid.uuid4().hex[:8]
        self.model = llm.resolve(model)          # 每次运行可选模型；"mock" = 规则引擎
        self.created_at = time.time()
        self.name = "、".join(os.path.basename(f["path"]) for f in files)[:80]
        self.persist = True
        self.files = files                       # [{"path":..., "data": bytes|None, "doc_type": None}]
        self.profile = load_profile(profile_id)
        self.status = {s: "pending" for s in STAGES}
        self.artifacts: Dict[str, object] = {}
        self.events: List[dict] = []
        self.pause_after = set(pause_after or [])  # 阶段性暂停点（人工确认后继续）
        self._resume = threading.Event()
        self._pause_req = False
        self.feedback = ""
        self.state = "created"
        self.thread: Optional[threading.Thread] = None
        self._restart_from: Optional[str] = None
        self.chat: List[dict] = []               # 监督 Agent 对话历史
        self.compare: Optional[dict] = None      # 同一需求 × 多业务线 差异化对比
        RUNS[self.id] = self

    # ------------------------------------------------------------ 控制
    def log(self, msg: str, level: str = "info"):
        self.events.append({"ts": time.strftime("%H:%M:%S"), "level": level, "msg": msg})
        self.save()

    # ------------------------------------------------------------ 持久化（重启后可查看历史任务、继续编辑、从任一阶段重跑）
    def save(self):
        if not getattr(self, "persist", False):
            return
        os.makedirs(RUN_DIR, exist_ok=True)
        d = {"id": self.id, "name": self.name, "created_at": self.created_at, "model": self.model, "profile_id": self.profile["id"],
             "files": [{"path": f["path"], "doc_type": f.get("doc_type")} for f in self.files], "state": self.state,
             "status": self.status, "events": self.events[-300:], "artifacts": self.artifacts, "compare": self.compare,
             "feedback": self.feedback}
        tmp = os.path.join(RUN_DIR, f"{self.id}.json.tmp")
        with open(tmp, "w", encoding="utf8") as f:
            json.dump(d, f, ensure_ascii=False)
        os.replace(tmp, os.path.join(RUN_DIR, f"{self.id}.json"))

    @classmethod
    def load_all(cls):
        if not os.path.isdir(RUN_DIR):
            return
        for fn in sorted(os.listdir(RUN_DIR)):
            if not fn.endswith(".json"):
                continue
            try:
                d = json.load(open(os.path.join(RUN_DIR, fn), encoding="utf8"))
                r = cls.__new__(cls)
                r.id, r.name, r.created_at, r.model = d["id"], d.get("name", ""), d.get("created_at", 0), d["model"]
                r.files, r.profile = d["files"], load_profile(d["profile_id"])
                r.status, r.events, r.artifacts = d["status"], d["events"], d["artifacts"]
                r.compare, r.feedback = d.get("compare"), d.get("feedback", "")
                if r.compare and r.compare.get("state") == "running":
                    r.compare["state"] = "failed"
                # 重启前未结束的任务 → interrupted：可查看、编辑，或从任一阶段重跑
                r.state = d["state"] if d["state"] in ("done", "failed") else "interrupted"
                for k, v in r.status.items():
                    if v == "running":
                        r.status[k] = "failed"
                r.pause_after, r._resume, r._pause_req = set(), threading.Event(), False
                r.thread, r._restart_from, r.chat, r.persist = None, None, [], True
                RUNS[r.id] = r
            except Exception as e:  # 单个任务文件损坏不影响启动
                print(f"跳过无法加载的任务 {fn}: {e}")

    def summary(self) -> dict:
        a = self.artifacts
        cases = a.get("cases") or []
        st = {}
        for c in cases:
            st[c.get("status", "draft")] = st.get(c.get("status", "draft"), 0) + 1
        cur = next((s for s in STAGES if self.status[s] in ("running", "failed")), None) or \
            next((s for s in reversed(STAGES) if self.status[s] == "done"), None)
        rep = a.get("profile_report") or {}
        return {"id": self.id, "name": self.name, "created_at": self.created_at, "state": self.state, "model": self.model,
                "profile_id": self.profile["id"], "profile": self.profile["name"], "stage": cur, "stage_cn": STAGE_CN.get(cur, ""),
                "n_docs": len(a.get("docs") or []), "n_reqs": len(a.get("requirements") or []),
                "n_tps": len(a.get("test_points") or []), "n_cases": len(cases), "case_status": st,
                "n_issues": len((a.get("analysis") or {}).get("issues") or []),
                "conformance_rate": rep.get("conformance_rate")}

    def _get_chunks(self):
        if not hasattr(self, "chunks"):
            self.chunks = [parse_file(f["path"], f.get("data"), f.get("doc_type")) for f in self.files]
        return self.chunks

    def start(self, from_stage: str = "ingest"):
        self.thread = threading.Thread(target=self._run, args=(from_stage,), daemon=True)
        self.thread.start()

    def pause(self):
        self._pause_req = True
        self.log("收到暂停请求，将在当前阶段完成后暂停")

    def resume(self):
        self._pause_req = False
        self._resume.set()

    def rerun(self, stage: str, feedback: str = ""):
        if self.thread and self.thread.is_alive() and self.state != "paused":
            raise RuntimeError("当前正在运行，请先暂停")
        self.feedback = feedback
        idx = STAGES.index(stage)
        for s in STAGES[idx:]:
            self.status[s] = "pending"
        memory.record_decision(self.id, stage, "rerun", feedback)
        self.log(f"从「{STAGE_CN[stage]}」重跑" + (f"，补充要求：{feedback}" if feedback else ""))
        if self.state == "paused":
            self._resume.set()
            self._restart_from = stage
        else:
            self.start(stage)

    # ------------------------------------------------------------ 执行
    def _run(self, from_stage: str):
        self.state = "running"
        i = STAGES.index(from_stage)
        while i < len(STAGES):
            s = STAGES[i]
            self.status[s] = "running"
            self.log(f"开始：{STAGE_CN[s]}")
            t0 = time.time()
            llm.reset_usage()
            try:
                getattr(self, f"_s_{s}")()
            except Exception as e:  # 阶段失败：标记并停住，等待用户决策（重跑/修改输入）
                self.status[s] = "failed"
                self.state = "failed"
                self.log(f"{STAGE_CN[s]} 失败：{e}", "error")
                return
            self.status[s] = "done"
            u = llm.take_usage()
            cost = f"，{self.model} 调用 {u['calls']} 次，tokens 入 {u['input']} / 出 {u['output']}" if u["calls"] else ""
            self.log(f"完成：{STAGE_CN[s]}（{time.time() - t0:.1f}s{cost}）{self._summary(s)}")
            if not llm.is_real(self.model):
                time.sleep(0.8)  # mock 模式放慢节奏，便于演示进度
            if s in self.pause_after or self._pause_req:
                self.state = "paused"
                self.log(f"已在「{STAGE_CN[s]}」后暂停，等待确认 / 编辑 / 重跑", "warn")
                self._restart_from = None
                self._resume.clear()
                self._resume.wait()
                self.pause_after.discard(s)
                self.state = "running"
                if self._restart_from:
                    i = STAGES.index(self._restart_from)
                    continue
            i += 1
        self.state = "done"
        self.log("全部完成")

    def _summary(self, s):
        a = self.artifacts
        return {"ingest": lambda: f"{len(a['docs'])} 个文档",
                "extract": lambda: f"{len(a['requirements'])} 条需求",
                "analyze": lambda: f"{len(a['analysis']['issues'])} 个待澄清问题",
                "design": lambda: f"{len(a['test_points'])} 个测试点",
                "generate": lambda: f"{len(a['cases'])} 条用例",
                "review": lambda: f"自动通过 {sum(c['status']=='auto_pass' for c in a['cases'])}/{len(a['cases'])}"}[s]()

    def _s_ingest(self):
        self.chunks = [parse_file(f["path"], f.get("data"), f.get("doc_type")) for f in self.files]
        self.artifacts["docs"] = [c.to_dict() for c in self.chunks]

    def _s_extract(self):
        self.artifacts["requirements"] = stages.extract(self._get_chunks(), self.profile, self.model)

    def _signal_table(self):
        return next((c.table for c in self._get_chunks() if c.doc_type == "SIGNAL_MATRIX" and c.table), None)

    def _s_analyze(self):
        self.artifacts["analysis"] = an.analyze(self.artifacts["requirements"], self._signal_table())

    def _s_design(self):
        ins, ctx = stages.split_scope(self.artifacts["requirements"], self.profile)
        for r in self.artifacts["requirements"]:   # 供前端标注“上下文”需求
            r["in_scope"] = r in ins
        if ctx:
            self.log(f"本业务线只为 {len(ins)} 条需求设计用例；{len(ctx)} 条其它业务线文档的需求作为上下文")
        self.artifacts["test_points"] = stages.design(ins, self.artifacts["analysis"], self.profile, self.model, ctx)

    def _s_generate(self):
        self.artifacts["cases"] = stages.generate(self.artifacts["test_points"], self.artifacts["requirements"],
                                                  self.artifacts["analysis"], self.profile, self.feedback, self.model)

    def _s_review(self):
        self.artifacts["cases"] = stages.review(self.artifacts["cases"], self.artifacts["requirements"],
                                                self._signal_table(), self.profile, self.model)
        self.artifacts["profile_report"] = stages.profile_report(self.artifacts["cases"], self.artifacts["test_points"],
                                                                 self.artifacts["requirements"], self.profile)

    # ------------------------------------------------------------ 人工操作（编辑 / 驳回 / 通过）
    def update_case(self, case_id: str, action: str, reason: str = "", patch: Optional[dict] = None):
        c = next(c for c in self.artifacts["cases"] if c["case_id"] == case_id)
        if action == "edit" and patch:
            before = {k: c.get(k) for k in patch}
            c.update(patch)
            c["status"] = "edited"
            memory.record_decision(self.id, case_id, "edit", reason, {"before": before, "after": patch})
        elif action == "reject":
            c["status"] = "rejected"
            c["reject_reason"] = reason
            memory.record_decision(self.id, case_id, "reject", reason)
        elif action == "approve":
            c["status"] = "approved"
            memory.record_decision(self.id, case_id, "approve")
            memory.save_cases(self.profile["id"], " ".join(c["req_ids"]) + c["title"], [c])
        self.save()
        return c

    # ------------------------------------------------------------ 业务差异化对比
    def start_compare(self, req_id: str, profile_ids: Optional[List[str]] = None):
        """同一条需求，分别按各业务画像走 测试点设计 → 用例生成 → 质量评审，用于展示差异化效果。
        除画像外输入完全相同（同一需求、同一依赖/信号分析、同一模型），差异只来自画像。"""
        a = self.artifacts
        if "analysis" not in a:
            raise RuntimeError("请在“依赖与信号分析”完成后再做对比")
        if self.compare and self.compare["state"] == "running":
            raise RuntimeError("已有对比在进行中")
        req = next((r for r in a["requirements"] if r["id"] == req_id), None)
        if not req:
            raise KeyError(req_id)
        pids = profile_ids or sorted(f[:-5] for f in os.listdir(PROFILE_DIR) if f.endswith(".json"))
        group = stages.feature_group(req_id, a["requirements"])
        self.compare = {"req_id": req_id, "title": req["title"], "model": self.model, "state": "running",
                        "profiles": pids, "results": {p: {"state": "running"} for p in pids}}
        cmp_ = self.compare

        def one(pid):
            t0 = time.time()
            llm.reset_usage()
            try:
                prof = load_profile(pid)
                # 同一功能在各业务线文档中的需求：每条业务线只为本业务线文档的需求设计，其余作为上下文
                focus, ctx = stages.split_scope(group, prof)
                if len(focus) == len(group) and len(group) > 1:   # 本业务线没有自己的文档 → 只用所选需求
                    focus, ctx = [req], [r for r in group if r is not req]
                cmp_["results"][pid]["focus"] = [r["id"] for r in focus]
                tps = stages.design(focus, a["analysis"], prof, self.model, ctx)
                cases = stages.generate(tps, a["requirements"], a["analysis"], prof, "", self.model)
                cases = stages.review(cases, a["requirements"], self._signal_table(), prof, self.model)
                u = llm.take_usage()
                cmp_["results"][pid] = {"state": "done", "profile_name": prof["name"], "test_points": tps, "cases": cases,
                                        "focus": [r["id"] for r in focus], "focus_titles": [f"{r['id']} {r['title']}" for r in focus],
                                        "report": stages.profile_report(cases, tps, focus, prof),
                                        "seconds": round(time.time() - t0, 1), "usage": u}
            except Exception as e:
                cmp_["results"][pid] = {"state": "failed", "error": f"{type(e).__name__}: {e}"}

        def all_():
            ts = [threading.Thread(target=one, args=(p,), daemon=True) for p in pids]
            [t.start() for t in ts]
            [t.join() for t in ts]
            cmp_["state"] = "done"
            self.save()
            self.log(f"差异化对比完成：{req_id} × {len(pids)} 条业务线（{self.model}）")

        self.log(f"开始差异化对比：{req_id} × {len(pids)} 条业务线（{self.model}）")
        threading.Thread(target=all_, daemon=True).start()

    # ------------------------------------------------------------ 视图
    def trace(self) -> List[dict]:
        """需求 → 测试点 → 用例 追溯矩阵。"""
        a = self.artifacts
        out = []
        for r in a.get("requirements", []):
            tps = [t for t in a.get("test_points", []) if t["req_id"] == r["id"]]
            cs = [c for c in a.get("cases", []) if r["id"] in c["req_ids"]]
            out.append({"req_id": r["id"], "title": r["title"], "source": r.get("source_ref"),
                        "test_points": [t["tp_id"] for t in tps], "cases": [c["case_id"] for c in cs],
                        "covered_acceptance": sorted({t["acceptance_ref"] for t in tps if t["acceptance_ref"].startswith("AC")}),
                        "total_acceptance": len(r.get("acceptance", []))})
        return out

    def snapshot(self) -> dict:
        return {"id": self.id, "name": self.name, "created_at": self.created_at,
                "state": self.state, "profile": self.profile["name"], "profile_id": self.profile["id"],
                "mode": "real" if llm.is_real(self.model) else "mock", "model": self.model, "compare": self.compare,
                "status": self.status, "stage_cn": STAGE_CN, "events": self.events[-200:],
                "artifacts": self.artifacts, "trace": self.trace()}

    def export_csv(self) -> str:
        """导出 MeterSphere 功能用例导入格式（简化）。"""
        import csv, io
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["ID", "用例名称", "所属模块", "前置条件", "步骤描述", "预期结果", "用例等级", "需求ID", "评审状态"])
        for c in self.artifacts.get("cases", []):
            if c.get("status") == "rejected":
                continue
            w.writerow([c["case_id"], c["title"], self.profile["name"], "\n".join(c["preconditions"]),
                        "\n".join(c["steps"]), "\n".join(c["expected"]), c["priority"], ",".join(c["req_ids"]), c.get("status")])
        return buf.getvalue()
