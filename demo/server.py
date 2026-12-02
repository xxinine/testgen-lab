"""平台 API 服务（仅标准库）：python3 server.py  →  http://127.0.0.1:8765

- /api/*  JSON API（任务、业务画像、模型、记忆、评测）
- 其它路径 托管前端构建产物 frontend/dist（SPA，未命中的路径回落到 index.html）
  开发前端时：cd frontend && npm run dev（Vite 把 /api 代理到本服务）
"""
from __future__ import annotations

import base64
import glob
import json
import mimetypes
import os
import re
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
os.chdir(ROOT)
sys.path.insert(0, ROOT)

from core import llm, memory, stages, supervisor  # noqa: E402
from core.pipeline import RUNS, STAGE_CN, STAGES, Run  # noqa: E402

UPLOAD = os.path.join(ROOT, "uploads")
DIST = os.path.join(ROOT, "frontend", "dist")
REPORTS = os.path.join(ROOT, "eval", "reports")
os.makedirs(UPLOAD, exist_ok=True)
EVAL_JOBS: dict = {}


def _profiles():
    profs = [json.load(open(f, encoding="utf8")) for f in sorted(glob.glob("profiles/*.json"))]
    return [{**p, "prompt": stages.profile_prompt(p)} for p in profs]


LAYERS = ["L1_结构", "L2_覆盖", "L3_逻辑", "L4_准确率", "画像符合度"]


def _goldens():
    out = []
    for f in sorted(glob.glob(os.path.join("eval", "golden", "*.json"))):
        g = json.load(open(f, encoding="utf8"))
        out.append({**g, "name": g.get("name", g["id"]),
                    "counts": {"requirements": len(g["golden_requirements"]), "points": len(g["golden_points"]),
                               "order_constraints": len(g["golden_req_order_constraints"]),
                               "signal_orders": len(g["golden_signal_orders"])}})
    return out


def _review_path(report: str) -> str:
    return os.path.join(REPORTS, f"review_{report}.json")


def _load_reviews(report: str) -> dict:
    """人工复核记录：{golden_id: {point_id: {"verdict": "agree"|"disagree", "ts": ...}}}"""
    f = _review_path(report)
    return json.load(open(f, encoding="utf8")) if os.path.isfile(f) else {}


def _review_stats(judged: list, reviews: dict) -> dict:
    rv = [reviews[j["id"]]["verdict"] for j in judged if j["id"] in reviews]
    return {"judged": len(judged), "reviewed": len(rv), "agree": rv.count("agree"),
            "agreement": (rv.count("agree") / len(rv)) if rv else None}


def _reports():
    """评测记录：每个报告文件 × 每个评测集一行，带全部分层指标，供前端按评测集对比。"""
    out = []
    for f in sorted(glob.glob(os.path.join(REPORTS, "report_*.json")), reverse=True):
        try:
            data = json.load(open(f, encoding="utf8"))
        except Exception:
            continue
        name = os.path.basename(f)[:-5]
        reviews = _load_reviews(name)
        for r in data:
            metrics = {f"{layer}.{k}": v for layer in LAYERS for k, v in (r.get(layer) or {}).items()
                       if k not in ("目标", "达标")}
            out.append({"report": name, "created_at": os.path.getmtime(f), "golden": r.get("id"), "model": r.get("model"),
                        "error": r.get("error"), "n_cases": r.get("n_cases"), "metrics": metrics,
                        "missed_points": r.get("missed_points", []),
                        "coverage_judge": r.get("coverage_judge"),
                        "review": _review_stats(r.get("judged_points") or [], reviews.get(r.get("id"), {})),
                        "accuracy": (r.get("L4_准确率") or {}).get("用例准确率"),
                        "tp_recall": (r.get("L2_覆盖") or {}).get("黄金测试点召回率"),
                        "conformance": (r.get("画像符合度") or {}).get("写法符合率")})
    return out


def _run_eval(job_id: str, model: str, goldens: list):
    job = EVAL_JOBS[job_id]
    try:
        cmd = [sys.executable, os.path.join("eval", "run_eval.py"), "--model", model]
        if goldens:
            cmd += ["--only", ",".join(goldens)]
        p = subprocess.run(cmd,
                           capture_output=True, text=True, timeout=3600)
        job.update(state="done" if p.returncode == 0 else "failed", output=(p.stdout + p.stderr)[-4000:])
    except Exception as e:
        job.update(state="failed", output=str(e))
    job["finished_at"] = time.time()


def _ping(model: str) -> dict:
    t0 = time.time()
    try:
        llm.structured("只输出 JSON。", [{"type": "text", "text": "回复 ok"}],
                       {"type": "object", "properties": {"reply": {"type": "string"}}, "required": ["reply"], "additionalProperties": False},
                       effort="low", max_tokens=2000, model=model)
        return {"ok": True, "latency_ms": int((time.time() - t0) * 1000), "region": llm._route.get(model)}
    except Exception as e:
        return {"ok": False, "error": str(e)[:500], "latency_ms": int((time.time() - t0) * 1000)}


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
        data = body if isinstance(body, bytes) else (json.dumps(body, ensure_ascii=False) if not isinstance(body, str) else body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def _json(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    def _static(self, p: str):
        if not os.path.isdir(DIST):
            return self._send(200, "<h3>前端尚未构建</h3><p>cd frontend &amp;&amp; npm install &amp;&amp; npm run build</p>", "text/html; charset=utf-8")
        f = os.path.normpath(os.path.join(DIST, p.lstrip("/")))
        if not f.startswith(DIST) or not os.path.isfile(f):
            f = os.path.join(DIST, "index.html")
        ctype = mimetypes.guess_type(f)[0] or "application/octet-stream"
        cache = {"Cache-Control": "public, max-age=31536000, immutable"} if "/assets/" in f else {"Cache-Control": "no-cache"}
        with open(f, "rb") as fh:
            return self._send(200, fh.read(), ctype + ("; charset=utf-8" if ctype.startswith("text/") else ""), cache)

    # ------------------------------------------------------------------ GET
    def do_GET(self):
        p = self.path.split("?")[0]
        try:
            if not p.startswith("/api/"):
                return self._static(p)
            if p == "/api/health":
                return self._send(200, {"default_model": llm.DEFAULT_MODEL, "auth": llm.auth_info(), "endpoints": llm.endpoints(),
                                        "stages": [{"key": s, "name": STAGE_CN[s]} for s in STAGES]})
            if p == "/api/profiles":
                return self._send(200, _profiles())
            if p == "/api/models":
                return self._send(200, llm.catalog())
            if p == "/api/samples":
                return self._send(200, sorted(os.path.basename(f) for f in glob.glob("samples/*")))
            if p == "/api/memory":
                return self._send(200, {"rules": memory.list_rules(), "decisions": memory.recent_decisions(100), "stats": memory.stats()})
            if p == "/api/runs":
                return self._send(200, sorted((r.summary() for r in RUNS.values()), key=lambda x: -x["created_at"]))
            if p == "/api/eval/reports":
                return self._send(200, {"reports": _reports(), "jobs": sorted(EVAL_JOBS.values(), key=lambda j: -j["started_at"]),
                                        "golden": [g["id"] for g in _goldens()]})
            if p == "/api/eval/golden":
                return self._send(200, _goldens())
            m = re.match(r"/api/eval/reports/(report_[\w.\-]+)$", p)
            if m:
                f = os.path.join(REPORTS, m.group(1) + ".json")
                if not os.path.isfile(f):
                    return self._send(404, {"error": "not found"})
                return self._send(200, {"results": json.load(open(f, encoding="utf8")), "reviews": _load_reviews(m.group(1))})
            m = re.match(r"/api/runs/(\w+)(/export\.csv)?$", p)
            if m and m.group(1) in RUNS:
                run = RUNS[m.group(1)]
                if m.group(2):
                    return self._send(200, ("﻿" + run.export_csv()).encode("utf8"), "text/csv; charset=utf-8",
                                      {"Content-Disposition": f"attachment; filename=cases_{run.id}.csv"})
                return self._send(200, run.snapshot())
            self._send(404, {"error": "not found"})
        except Exception as e:
            self._send(500, {"error": f"{type(e).__name__}: {e}"})

    # ------------------------------------------------------------------ POST / DELETE
    def do_DELETE(self):
        m = re.match(r"/api/memory/rules/(\d+)$", self.path)
        if m:
            memory.deactivate_rule(int(m.group(1)))
            return self._send(200, {"ok": True})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        p = self.path
        try:
            body = self._json()
            if p == "/api/runs":
                files = [{"path": os.path.join("samples", os.path.basename(s))} for s in body.get("samples", [])]
                if body.get("uploads"):
                    d = os.path.join(UPLOAD, uuid.uuid4().hex[:8])   # 每次上传独立目录，避免同名覆盖
                    os.makedirs(d, exist_ok=True)
                    for f in body["uploads"]:
                        path = os.path.join(d, os.path.basename(f["name"]))
                        with open(path, "wb") as fh:
                            fh.write(base64.b64decode(f["b64"]))
                        files.append({"path": os.path.relpath(path, ROOT), "doc_type": f.get("doc_type") or None})
                if not files:
                    return self._send(400, {"error": "请至少选择一个文件"})
                run = Run(files, body.get("profile", "vehicle_voice"), body.get("pause_after", []), body.get("model"))
                run.start()
                return self._send(200, {"id": run.id})
            if p == "/api/memory/rules":
                return self._send(200, {"id": memory.add_rule(body["scope"], body["rule"], "ui")})
            m = re.match(r"/api/eval/reports/(report_[\w.\-]+)/review$", p)
            if m:   # 人工复核一条模型判定：verdict = agree / disagree / clear
                name = m.group(1)
                if not os.path.isfile(os.path.join(REPORTS, name + ".json")):
                    return self._send(404, {"error": "not found"})
                rv = _load_reviews(name)
                g = rv.setdefault(body["golden"], {})
                if body.get("verdict") in ("agree", "disagree"):
                    g[body["point_id"]] = {"verdict": body["verdict"], "ts": time.time()}
                else:
                    g.pop(body["point_id"], None)
                with open(_review_path(name), "w", encoding="utf8") as fh:
                    json.dump(rv, fh, ensure_ascii=False, indent=1)
                return self._send(200, {"ok": True})
            m = re.match(r"/api/models/([\w.\-]+)/ping$", p)
            if m:
                return self._send(200, _ping(m.group(1)))
            if p == "/api/eval/run":
                model = llm.resolve(body.get("model"))
                goldens = [g for g in body.get("golden") or [] if re.fullmatch(r"[\w-]+", g)]
                jid = uuid.uuid4().hex[:8]
                EVAL_JOBS[jid] = {"id": jid, "model": model, "golden": goldens, "state": "running", "started_at": time.time(), "output": ""}
                threading.Thread(target=_run_eval, args=(jid, model, goldens), daemon=True).start()
                return self._send(200, {"id": jid})
            m = re.match(r"/api/runs/(\w+)/(control|chat|compare|cases/([\w-]+))$", p)
            if not m or m.group(1) not in RUNS:
                return self._send(404, {"error": "not found"})
            run = RUNS[m.group(1)]
            if m.group(2) == "control":
                act = body["action"]
                if act == "pause":
                    run.pause()
                elif act == "resume":
                    run.resume()
                elif act == "rerun":
                    run.rerun(body["stage"], body.get("feedback", ""))
                return self._send(200, {"ok": True})
            if m.group(2) == "compare":
                run.start_compare(body["req_id"], body.get("profiles"))
                return self._send(200, {"ok": True})
            if m.group(2) == "chat":
                return self._send(200, supervisor.chat(run, body["msg"]))
            return self._send(200, run.update_case(m.group(3), body["action"], body.get("reason", ""), body.get("patch")))
        except Exception as e:  # demo：直接把错误返回前端
            return self._send(500, {"error": f"{type(e).__name__}: {e}"})


if __name__ == "__main__":
    Run.load_all()
    port = int(os.environ.get("PORT", 8765))
    print(f"TCG platform: http://127.0.0.1:{port}  (default model={llm.DEFAULT_MODEL}, auth={llm.auth_info()['mode']}, "
          f"endpoints={list(llm.endpoints())}, runs={len(RUNS)})")
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
