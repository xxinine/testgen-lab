"""需求依赖 & 信号处理逻辑分析（确定性算法）。

核心思路：「LLM 负责抽取，算法负责排序与校验」
- LLM 从 PRD/SWRS 中抽取：需求间依赖边、每条需求涉及的信号及其角色、显式时序约束（A→B→C）；
- 本模块用确定性算法完成：
  1) 需求依赖图拓扑排序 → 测试执行/设计优先次序（同层按优先级、被依赖次数排序）；
  2) 信号处理先后：先按信号矩阵分层（0-电源 → 1-服务 → 2-请求 → 3-反馈），
     再叠加需求里的显式时序约束做拓扑排序；
  3) 校验：循环依赖、悬空依赖、信号不在矩阵中、取值越界 → 生成“待澄清问题”给人确认；
  4) 影响分析：需求变更时，找出所有下游需求及关联用例（回归范围）。
这样排序结果可解释、可复现，不依赖模型“猜”。
"""
from __future__ import annotations

import re
from collections import defaultdict, deque
from typing import Dict, List, Optional

PRIORITY_RANK = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}


def _layer_of(sig: str, matrix: Dict[str, dict]) -> int:
    m = matrix.get(sig)
    if not m:
        return 9
    try:
        return int(str(m.get("layer", "9")).split("-")[0])
    except ValueError:
        return 9


def topo_requirements(reqs: List[dict]) -> dict:
    ids = {r["id"] for r in reqs}
    by_id = {r["id"]: r for r in reqs}
    indeg = {i: 0 for i in ids}
    children = defaultdict(list)
    issues = []
    for r in reqs:
        for d in r.get("depends_on", []):
            if d not in ids:
                issues.append({"type": "悬空依赖", "target": r["id"], "detail": f"{r['id']} 依赖的 {d} 不在本次输入中，请补充文档或确认"})
                continue
            children[d].append(r["id"])
            indeg[r["id"]] += 1
    fan_out = {i: len(children[i]) for i in ids}

    def key(i):
        return (PRIORITY_RANK.get(by_id[i].get("priority", "P2"), 2), -fan_out[i], i)

    order, levels = [], {}
    q = sorted([i for i in ids if indeg[i] == 0], key=key)
    for i in q:
        levels[i] = 0
    q = deque(q)
    while q:
        n = q.popleft()
        order.append(n)
        for c in sorted(children[n], key=key):
            indeg[c] -= 1
            levels[c] = max(levels.get(c, 0), levels[n] + 1)
            if indeg[c] == 0:
                q.append(c)
    cyc = [i for i in ids if i not in order]
    if cyc:
        issues.append({"type": "循环依赖", "target": ",".join(sorted(cyc)), "detail": f"需求 {sorted(cyc)} 存在循环依赖，无法确定先后"})
        order += sorted(cyc)
    return {"order": order, "levels": levels, "fan_out": fan_out, "issues": issues,
            "edges": [{"from": d, "to": r["id"]} for r in reqs for d in r.get("depends_on", []) if d in ids]}


def order_signals(req: dict, matrix: Dict[str, dict]) -> dict:
    """单条需求内的信号处理顺序：矩阵分层 + 显式时序约束的拓扑排序。"""
    sigs = [s["name"] for s in req.get("signals", [])]
    seq_edges = []
    for chain in req.get("signal_sequences", []):   # 例如 ["IVI_HVACReq", "HVAC_ACSts", "HVAC_DrvTempSet"]
        for a, b in zip(chain, chain[1:]):
            seq_edges.append((a, b))
            for x in (a, b):
                if x not in sigs:
                    sigs.append(x)
    indeg = {s: 0 for s in sigs}
    nxt = defaultdict(list)
    for a, b in seq_edges:
        nxt[a].append(b)
        indeg[b] += 1
    key = lambda s: (_layer_of(s, matrix), s)
    ready = sorted([s for s in sigs if indeg[s] == 0], key=key)
    out = []
    while ready:
        s = ready.pop(0)
        out.append(s)
        for b in nxt[s]:
            indeg[b] -= 1
            if indeg[b] == 0:
                ready.append(b)
                ready.sort(key=key)
    issues = []
    if len(out) < len(sigs):
        issues.append({"type": "信号时序冲突", "target": req["id"], "detail": "显式时序约束存在环"})
        out += [s for s in sigs if s not in out]
    for s in req.get("signals", []):
        m = matrix.get(s["name"])
        if not m:
            issues.append({"type": "未知信号", "target": req["id"], "detail": f"信号 {s['name']} 不在信号矩阵中，请确认名称或补充矩阵"})
            continue
        v = s.get("value")
        if v is not None and re.fullmatch(r"-?\d+(\.\d+)?", str(v)):
            lo, hi = float(m.get("min", "-inf")), float(m.get("max", "inf"))
            if not lo <= float(v) <= hi:
                issues.append({"type": "信号取值越界", "target": req["id"], "detail": f"{s['name']}={v} 超出矩阵范围 [{lo},{hi}]"})
    return {"req_id": req["id"], "order": out,
            "layers": {s: (matrix.get(s, {}).get("layer") or "未知") for s in out}, "issues": issues}


def analyze(reqs: List[dict], signal_table: Optional[List[dict]]) -> dict:
    matrix = {row["signal"]: row for row in (signal_table or []) if row.get("signal")}
    g = topo_requirements(reqs)
    by_id = {r["id"]: r for r in reqs}
    sig = []
    for r in reqs:
        # 继承所有上游需求的信号：如 REQ-003 依赖 REQ-002 依赖 REQ-001，则电源/语音服务信号必须先就绪
        anc = [a for a in g["order"] if a != r["id"] and r["id"] in impact(a, g["edges"])]
        inherited = [s for a in anc for s in by_id[a].get("signals", []) if s["role"] in ("precondition", "input")]
        own = {s["name"] for s in r.get("signals", [])}
        eff = dict(r, signals=[s for s in inherited if s["name"] not in own] + r.get("signals", []))
        res = order_signals(eff, matrix)
        res["inherited_from"] = anc
        res["issues"] = [i for i in res["issues"] if i["target"] == r["id"]]
        sig.append(res)
    issues = g["issues"] + [i for s in sig for i in s["issues"]]
    issues += [{"type": "需求不明确", "target": r["id"], "detail": a} for r in reqs for a in r.get("ambiguities", [])]
    # 去重（继承信号可能重复上报）
    seen, uniq = set(), []
    for i in issues:
        k = (i["type"], i["detail"])
        if k not in seen:
            seen.add(k)
            uniq.append(i)
    issues = uniq
    return {"req_order": g["order"], "req_levels": g["levels"], "req_edges": g["edges"],
            "fan_out": g["fan_out"], "signal_orders": sig, "issues": issues,
            "matrix_loaded": bool(matrix)}


def impact(req_id: str, edges: List[dict]) -> List[str]:
    """需求变更影响面：返回所有直接/间接依赖它的需求。"""
    nxt = defaultdict(list)
    for e in edges:
        nxt[e["from"]].append(e["to"])
    seen, q = [], deque([req_id])
    while q:
        for c in nxt[q.popleft()]:
            if c not in seen:
                seen.append(c)
                q.append(c)
    return seen
