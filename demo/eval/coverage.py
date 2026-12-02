"""关键测试点覆盖判定：关键词初筛 + 模型判定 + 人工抽样复核。

1. 关键词初筛：同一需求下有用例同时包含全部关键事实 → 直接判为覆盖（确定、零成本）；
2. 模型判定：初筛未命中的测试点，交给评审模型判断是否已被覆盖（措辞可以不同，数值与场景必须等价）。
   判为覆盖时必须引用用例编号和依据原文；引用的用例不存在或不属于该需求时，一律按未覆盖处理；
3. 人工复核：报告保存每个模型判定的依据和被引用用例原文，平台上逐条标记“判定正确 / 判定错误”，统计一致率。

评审模型默认与生成模型分开（gpt-6.2-astra），减少“自己评自己”的偏差。
"""
from __future__ import annotations

import json
import os
import sys
from typing import Dict, List, Optional

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from core import llm  # noqa: E402

# 离线演示（TCG_MODE=mock）或没有配置端点时只用关键词，不访问网络
DEFAULT_JUDGE = os.environ.get("TCG_JUDGE_MODEL") or (
    "none" if os.environ.get("TCG_MODE") == "mock" or not llm.endpoints() else "gpt-6.2-astra")

JUDGE_SYS = """你是汽车软件测试评审专家。判断每个“关键测试点”是否已被生成的测试用例覆盖。

判定标准（从严）：
- 覆盖 = 至少有一条该需求的用例，在【步骤 + 期望结果】中实际执行并验证了测试点描述的场景，且关键事实等价成立；
- 措辞可以不同（如“钳位至 16.0℃”与“设为最低温度 16 度”等价），但数值、边界、错误码、文案必须等价；
- 只在前置条件或标题里提到、没有对应的步骤和可判定的期望，不算覆盖；
- 测试点要求的是边界/异常/反向场景时，只有正常流程的用例不算覆盖；
- 一条用例同时覆盖多个测试点是允许的。

covered=true 时必须在 case_ids 中给出用例编号，并在 evidence 中摘录用例里验证该测试点的原句；covered=false 时 case_ids 为空，evidence 说明缺了什么。"""

SCHEMA = {"type": "object", "additionalProperties": False, "required": ["judgments"], "properties": {"judgments": {
    "type": "array", "items": {"type": "object", "additionalProperties": False,
                               "required": ["point_id", "covered", "case_ids", "evidence"],
                               "properties": {"point_id": {"type": "string"}, "covered": {"type": "boolean"},
                                              "case_ids": {"type": "array", "items": {"type": "string"}},
                                              "evidence": {"type": "string"}}}}}}


def _text(c: dict) -> str:
    return " ".join([c["title"]] + c["preconditions"] + c["steps"] + c["expected"] + c["req_ids"])


def _brief(c: dict) -> dict:
    return {"case_id": c["case_id"], "title": c["title"], "test_method": c.get("test_method", ""),
            "preconditions": c["preconditions"], "steps": c["steps"], "expected": c["expected"]}


def judge(points: List[dict], cases: List[dict], judge_model: Optional[str] = DEFAULT_JUDGE) -> Dict[str, dict]:
    """返回 {point_id: {covered, method: keyword|llm|none, case_ids, evidence}}。"""
    out: Dict[str, dict] = {}
    pending = []
    for g in points:
        kw = [c["case_id"] for c in cases if g["req"] in c["req_ids"] and all(k in _text(c) for k in g["must_contain"])]
        if kw:
            out[g["id"]] = {"covered": True, "method": "keyword", "case_ids": kw[:3], "evidence": "关键事实全部命中"}
        elif not any(g["req"] in c["req_ids"] for c in cases):
            out[g["id"]] = {"covered": False, "method": "keyword", "case_ids": [], "evidence": "该需求没有生成任何用例"}
        else:
            pending.append(g)
    if not pending:
        return out
    if not judge_model or judge_model == "none" or not llm.is_real(judge_model):
        for g in pending:
            out[g["id"]] = {"covered": False, "method": "keyword", "case_ids": [], "evidence": "关键词未命中（未启用模型判定）"}
        return out

    reqs = sorted({g["req"] for g in pending})
    payload = {"points": [{"point_id": g["id"], "req": g["req"], "desc": g["desc"], "key_facts": g["must_contain"]} for g in pending],
               "cases_by_req": {r: [_brief(c) for c in cases if r in c["req_ids"]] for r in reqs}}
    res = llm.structured(JUDGE_SYS, [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}], SCHEMA,
                         effort="medium", model=judge_model, name="coverage")
    by_id = {c["case_id"]: c for c in cases}
    got = {j["point_id"]: j for j in res["judgments"]}
    for g in pending:
        j = got.get(g["id"])
        if not j:
            out[g["id"]] = {"covered": False, "method": "llm", "case_ids": [], "evidence": "评审模型未返回该测试点的判定"}
            continue
        # 校验引用：用例必须存在且属于该需求，否则不认可“覆盖”
        valid = [cid for cid in j["case_ids"] if cid in by_id and g["req"] in by_id[cid]["req_ids"]]
        covered = bool(j["covered"] and valid)
        ev = j["evidence"] if covered or not j["covered"] else f"模型判为覆盖但引用的用例无效：{j['case_ids']}"
        out[g["id"]] = {"covered": covered, "method": "llm", "case_ids": valid if covered else [], "evidence": ev}
    return out
