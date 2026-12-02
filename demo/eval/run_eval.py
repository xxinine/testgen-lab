"""用例生成独立评测：python -m eval.run_eval [--golden eval/golden] [--out eval/reports]

指标体系（与方案文档第 3 章一致）
  L1 结构质量（自动，100% 覆盖）
     字段完整率、可判定率（期望无模糊词）、信号合法率（信号在矩阵中）、追溯率、重复率
  L2 覆盖质量（对照黄金集）
     需求召回率、验收标准覆盖率、黄金测试点召回率（关键词初筛 + 模型判定，见 eval/coverage.py）、关键词命中率（仅初筛）
  L3 逻辑正确性（对照黄金集）
     需求依赖顺序约束满足率、信号处理顺序一致率
  L4 用例准确率（核心 KPI，目标 ≥85%）
     准确 = 硬规则全部通过 且 评审分 ≥ 4.0（real 模式为 LLM 评审，抽样再经人工校准）
     上线后以“人工评审通过率 = (通过 + 轻微修改) / 总数”作为最终口径，LLM 评审与人工一致率需 ≥90%
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
# 评测使用独立记忆库，避免演示过程中沉淀的规则影响评测可复现性
os.environ.setdefault("TCG_DB", os.path.join(os.path.dirname(os.path.abspath(__file__)), "eval_memory.db"))

from core.pipeline import Run  # noqa: E402
from core import llm  # noqa: E402
from eval import coverage  # noqa: E402

MODEL = llm.DEFAULT_MODEL
JUDGE = coverage.DEFAULT_JUDGE


def _text(c):
    return " ".join([c["title"]] + c["preconditions"] + c["steps"] + c["expected"] + c["req_ids"])


def evaluate(golden: dict) -> dict:
    run = Run([{"path": p} for p in golden["inputs"]], golden["profile"], model=MODEL)
    run.persist = False  # 评测任务不进入平台任务列表
    run.start()
    while run.state not in ("done", "failed"):
        time.sleep(0.2)
    if run.state == "failed":
        return {"id": golden["id"], "error": run.events[-1]["msg"]}
    a = run.artifacts
    cases, reqs = a["cases"], a["requirements"]
    n = len(cases) or 1

    # L1
    field_ok = sum(not any("缺少字段" in e for e in c["review"]["hard_errors"]) for c in cases) / n
    decidable = sum(not any("不可判定" in e for e in c["review"]["hard_errors"]) for c in cases) / n
    sig_ok = sum(not any("信号矩阵" in e for e in c["review"]["hard_errors"]) for c in cases) / n
    traced = sum(bool(c["req_ids"]) and not any("追溯" in e for e in c["review"]["hard_errors"]) for c in cases) / n
    dup = 1 - len({c["title"] for c in cases}) / n

    # L2
    got_reqs = {r["id"] for r in reqs}
    req_recall = len(got_reqs & set(golden["golden_requirements"])) / len(golden["golden_requirements"])
    tr = run.trace()
    ac_cov = sum(len(t["covered_acceptance"]) for t in tr) / max(1, sum(t["total_acceptance"] for t in tr))
    verdicts = coverage.judge(golden["golden_points"], cases, JUDGE)
    pts = golden["golden_points"]
    hit = [g for g in pts if verdicts[g["id"]]["covered"]]
    miss = [g for g in pts if not verdicts[g["id"]]["covered"]]
    kw_hit = [g for g in pts if verdicts[g["id"]]["method"] == "keyword" and verdicts[g["id"]]["covered"]]
    tp_recall = len(hit) / len(pts)
    by_case = {c["case_id"]: c for c in cases}
    # 模型判定过的测试点（含判为未覆盖的）连同被引用用例原文一起保存，供人工抽样复核
    judged = [{"id": g["id"], "req": g["req"], "desc": g["desc"], "must_contain": g["must_contain"], **verdicts[g["id"]],
               "cases": [{k: by_case[cid][k] for k in ("case_id", "title", "preconditions", "steps", "expected")}
                         for cid in verdicts[g["id"]]["case_ids"]]}
              for g in pts if verdicts[g["id"]]["method"] == "llm"]

    # L3
    order = a["analysis"]["req_order"]
    cons = golden["golden_req_order_constraints"]
    # 没有标注的维度记为 None（不适用），不参与比较
    dep_ok = sum(order.index(x) < order.index(y) for x, y in cons if x in order and y in order) / len(cons) if cons else None
    so = {s["req_id"]: [x for x in s["order"]] for s in a["analysis"]["signal_orders"]}
    gso = golden["golden_signal_orders"]
    sig_order_ok = sum([x for x in so.get(rid, []) if x in exp] == exp for rid, exp in gso.items()) / len(gso) if gso else None

    # L4
    accurate = sum(not c["review"]["hard_errors"] and c["review"]["score"] >= 4.0 for c in cases) / n

    return {
        "id": golden["id"], "name": golden.get("name", golden["id"]), "profile": golden["profile"],
        "mode": "real" if llm.is_real(MODEL) else "mock",
        "model": MODEL if llm.is_real(MODEL) else "rule-engine(mock)",
        "n_cases": len(cases),
        "L1_结构": {"字段完整率": field_ok, "可判定率": decidable, "信号合法率": sig_ok, "追溯率": traced, "重复率": dup},
        "L2_覆盖": {"需求召回率": req_recall, "验收标准覆盖率": ac_cov, "黄金测试点召回率": tp_recall,
                  "关键词命中率": len(kw_hit) / len(pts)},
        "coverage_judge": {"model": JUDGE if JUDGE not in (None, "none", "mock") else "none", "self_judge": JUDGE == MODEL,
                           "keyword_hits": len(kw_hit), "llm_checked": len(judged), "llm_hits": sum(j["covered"] for j in judged)},
        "judged_points": judged,
        "L3_逻辑": {"需求依赖顺序满足率": dep_ok, "信号处理顺序一致率": sig_order_ok},
        "L4_准确率": {"用例准确率": accurate, "目标": 0.85, "达标": accurate >= 0.85},
        "画像符合度": {"方法合规率": a["profile_report"]["method_ok_rate"], "写法符合率": a["profile_report"]["conformance_rate"],
                  "必测方法覆盖率": a["profile_report"]["must_cover_rate"]},
        "missed_points": [f"{g['id']} {g['req']} {g['desc']}" for g in miss],
        "low_quality_cases": [{"case_id": c["case_id"], "errors": c["review"]["hard_errors"], "score": c["review"]["score"]}
                              for c in cases if c["status"] != "auto_pass"][:20],
    }


def to_md(results: list) -> str:
    pct = lambda v: "不适用" if v is None else (f"{v*100:.1f}%" if isinstance(v, (int, float)) and not isinstance(v, bool) else str(v))
    out = ["# 用例生成评测报告", f"时间：{time.strftime('%Y-%m-%d %H:%M')}", ""]
    for r in results:
        if "error" in r:
            out.append(f"## {r['id']}：运行失败 {r['error']}")
            continue
        out += [f"## {r['id']}（{r['model']}，{r['n_cases']} 条用例）", "", "| 层级 | 指标 | 值 |", "|---|---|---|"]
        for layer in ("L1_结构", "L2_覆盖", "L3_逻辑", "L4_准确率", "画像符合度"):
            for k, v in r[layer].items():
                out.append(f"| {layer} | {k} | {pct(v)} |")
        cj = r.get("coverage_judge") or {}
        if cj:
            out += ["", f"关键测试点判定：关键词命中 {cj['keyword_hits']} 个；评审模型 {cj['model']} 复判 {cj['llm_checked']} 个，判为覆盖 {cj['llm_hits']} 个"
                    + ("（注意：评审模型与生成模型相同）" if cj.get("self_judge") else "")]
        out += ["", "**漏测的黄金测试点**："] + ([f"- {m}" for m in r["missed_points"]] or ["- 无"]) + [""]
    return "\n".join(out)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--golden", default=os.path.join(os.path.dirname(__file__), "golden"))
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "reports"))
    ap.add_argument("--model", default=None, help="mock 或 Foundry 模型名，默认取 TCG_MODEL / TCG_MODE")
    ap.add_argument("--only", default="", help="只跑指定评测集，逗号分隔的 id，如 tsp_remote_hvac,web_remote_records")
    ap.add_argument("--judge-model", default=None, help=f"关键测试点覆盖的评审模型，默认 {coverage.DEFAULT_JUDGE}；none = 只用关键词")
    args = ap.parse_args()
    MODEL = llm.resolve(args.model)
    JUDGE = args.judge_model or coverage.DEFAULT_JUDGE
    if JUDGE != "none":
        JUDGE = llm.resolve(JUDGE)
    os.chdir(os.path.join(os.path.dirname(__file__), ".."))
    os.makedirs(args.out, exist_ok=True)
    goldens = [json.load(open(f, encoding="utf8")) for f in sorted(glob.glob(os.path.join(args.golden, "*.json")))]
    only = {x.strip() for x in args.only.split(",") if x.strip()}
    if only:
        goldens = [g for g in goldens if g["id"] in only]
    if not goldens:
        sys.exit(f"没有匹配的评测集：{args.only}")
    # 各评测集互相独立，并行执行（真实模型下可显著缩短总耗时）
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=len(goldens)) as ex:
        results = list(ex.map(evaluate, goldens))
    tag = f"{MODEL}_{time.strftime('%Y%m%d_%H%M%S')}"
    with open(os.path.join(args.out, f"report_{tag}.json"), "w", encoding="utf8") as fh:
        json.dump(results, fh, ensure_ascii=False, indent=2)
    md = to_md(results)
    with open(os.path.join(args.out, f"report_{tag}.md"), "w", encoding="utf8") as fh:
        fh.write(md)
    print(md)
