"""用例生成流水线的各阶段。每个阶段有 real（Foundry 模型）与 mock（规则引擎）两种实现，输出结构一致。

S1 ingest   多格式解析 + 文档类型识别                       (parsers.py)
S2 extract  需求结构化：需求点/依赖/信号/验收标准/来源定位
S3 analyze  依赖拓扑 + 信号时序 + 待澄清问题                 (analysis.py, 确定性)
S4 design   测试点设计：按业务画像选择测试方法（等价类/边界/状态迁移/信号时序/异常…）
S5 generate 用例生成：前置/步骤/期望，按业务画像差异化
S6 review   质量评审：硬规则校验 + LLM 评审打分 → 自动通过 / 需人工复核

业务差异化（业务画像 profiles/*.json）在 4 个环节生效：
  ① Prompt 注入   profile_prompt() 生成“画像注入片段”，注入 S4 设计 / S5 生成 / S6 评审的 system prompt；
  ② Schema 约束   测试方法字段 enum = 画像 test_methods，模型无法输出其它业务线的方法；
  ③ 硬规则校验    方法白名单 + conformance 写法正则 + must_cover_methods 覆盖检查（S6 与 profile_report）；
  ④ 记忆作用域    规则 / 驳回原因按业务线 ID 隔离注入（memory.get_rules(["global", profile_id])）。
"""
from __future__ import annotations

import json
import re
from typing import Dict, List

from . import llm, memory

SIG_RE = re.compile(r"\b([A-Z]{2,5}_[A-Za-z0-9]+)\b")

# ============================================================ JSON Schemas（real 模式结构化输出）
def _obj(props: dict) -> dict:
    return {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}

_STR = {"type": "string"}
_STRS = {"type": "array", "items": _STR}

REQ_SCHEMA = _obj({"requirements": {"type": "array", "items": _obj({
    "id": _STR, "title": _STR, "description": _STR, "doc_type": _STR, "priority": {"type": "string", "enum": ["P0", "P1", "P2", "P3"]},
    "depends_on": _STRS,
    "signals": {"type": "array", "items": _obj({"name": _STR, "value": _STR, "role": {"type": "string", "enum": ["precondition", "request", "feedback", "input"]}})},
    "signal_sequences": {"type": "array", "items": _STRS},
    "acceptance": _STRS, "source_ref": _STR, "ambiguities": _STRS, "related_to": _STRS})}})

_PRI = {"type": "string", "enum": ["P0", "P1", "P2", "P3"]}


def tp_schema(profile: dict) -> dict:
    """测试方法 enum = 业务画像的 test_methods（差异化 ②：Schema 级约束）。"""
    return _obj({"test_points": {"type": "array", "items": _obj({
        "tp_id": _STR, "req_id": _STR, "method": {"type": "string", "enum": profile["test_methods"]}, "point": _STR,
        "acceptance_ref": _STR, "priority": _PRI})}})


def case_schema(profile: dict) -> dict:
    return _obj({"cases": {"type": "array", "items": _obj({
        "case_id": _STR, "title": _STR, "req_ids": _STRS, "tp_ids": _STRS, "priority": _PRI,
        "test_method": {"type": "string", "enum": profile["test_methods"]},
        "preconditions": _STRS, "steps": _STRS, "expected": _STRS})}})

JUDGE_SCHEMA = _obj({"scores": {"type": "array", "items": _obj({
    "case_id": _STR, "correctness": {"type": "integer"}, "executability": {"type": "integer"},
    "observability": {"type": "integer"}, "comment": _STR})}})


def profile_prompt(profile: dict) -> str:
    """业务画像 → Prompt 注入片段（差异化 ①）。前端“业务差异化”页展示的就是这段原文。"""
    L = [f"【业务画像：{profile['name']}（{profile['domain']}）】",
         f"- 测试关注点：{profile.get('focus', '')}",
         f"- 可用测试方法（只能从中选择）：{' / '.join(profile['test_methods'])}",
         f"- 每条需求必须覆盖的方法：{' / '.join(profile.get('must_cover_methods') or []) or '无'}",
         f"- 前置条件模板（逐项写明）：{' / '.join(profile['precondition_template'])}",
         f"- 步骤写法：{profile['step_style']}",
         f"- 期望写法：{profile['expected_style']}",
         f"- 优先级规则：{profile['priority_rule']}"]
    if profile.get("conformance"):
        L.append("- 评审硬规则（不满足即判为需复核）：" + "；".join(c["desc"] for c in profile["conformance"]))
    if profile.get("extra_rules"):
        L.append("- 画像附加规则：" + "；".join(profile["extra_rules"]))
    return "\n".join(L)


def _context_rules(profile: dict) -> str:
    """长期记忆中按作用域（global + 业务线）沉淀的规则与驳回原因（差异化 ④）。"""
    rules = memory.get_rules(["global", profile["id"]])
    rejects = memory.reject_reasons_for(profile["id"])
    s = "\n".join(f"- {r}" for r in rules) or "- （无）"
    if rejects:
        s += "\n历史驳回原因（务必避免再犯）：\n" + "\n".join(f"- {r}" for r in rejects)
    return s


def _sys(base: str, profile: dict) -> str:
    return f"{base}\n\n{profile_prompt(profile)}\n\n长期生成规则（记忆）：\n{_context_rules(profile)}"


# ============================================================ S2 需求抽取
EXTRACT_SYS = """你是汽车座舱领域的资深测试架构师。从输入文档（PRD/SWRD/SWRS/UI/信号矩阵，可能多份组合）中抽取可测试的需求点。
要求：
- 每条需求保留原文编号；无编号时按 REQ-AUTO-序号 生成；source_ref 写明“文件名#章节”。
- doc_type 填该需求来源文档的类型（即 <document type="..."> 中的值，如 PRD / API / WEB）。
- depends_on：只填写文档中明确或强隐含的前置需求（如“唤醒后…”依赖唤醒需求）。
- signals：列出需求涉及的全部信号；role 区分 precondition(前置状态)/request(下发请求)/feedback(反馈)/input(用户/环境输入)。value 写目标值，没有则空串。
- signal_sequences：文档中出现的显式信号先后顺序，每条为有序信号名数组。
- acceptance：逐条保留验收标准原文中的数值、文案、时间约束，不得改写数值。
- ambiguities：需求不清、矛盾、缺失的点（例如未定义超时时间），用于向需求方澄清。
- 同一业务线的多份文档（如 PRD + SWRS + UI）描述同一功能时，合并为一条需求，并把多处来源都写进 source_ref；
- 其它业务线的文档（API=云端接口说明，WEB=管理端页面说明）中的需求保留各自编号，不与车端需求合并；
  related_to 填与之描述同一功能的其它文档需求编号（文档中写了“关联需求”的必须填，双向都填），没有则为空数组。"""


def extract(chunks, profile: dict, model: str = None) -> List[dict]:
    if llm.is_real(model):
        content = llm.doc_blocks(chunks, model) + [{"type": "text", "text": f"业务线：{profile['name']}（关注点：{profile.get('focus', '')}）。请抽取需求。"}]
        return llm.structured(EXTRACT_SYS, content, REQ_SCHEMA, model=model)["requirements"]
    return _mock_extract(chunks)


def _mock_extract(chunks) -> List[dict]:
    reqs = []
    for c in chunks:
        if c.doc_type == "SIGNAL_MATRIX" or not c.text:
            continue
        parts = re.split(r"^###\s+", c.text, flags=re.M)[1:]
        for p in parts:
            head, _, body = p.partition("\n")
            m = re.match(r"(REQ-[\w-]+)\s*(.*)", head.strip())
            if not m:
                continue
            rid, title = m.group(1), m.group(2)
            desc = (re.search(r"描述：(.*)", body) or [None, ""])[1]
            dep_line = (re.search(r"依赖需求：(.*)", body) or [None, ""])[1]
            rel_line = (re.search(r"关联需求：(.*)", body) or [None, ""])[1]
            sig_line = (re.search(r"依赖信号：(.*)", body) or [None, ""])[1]
            acc = re.findall(r"^\s+\d+\.\s*(.+)$", body, flags=re.M)
            signals, seen = [], set()
            for name, val in re.findall(r"([A-Z]{2,5}_[A-Za-z0-9]+)\s*(?:=\s*([^\s；;，,）)]+))?", sig_line + " " + " ".join(acc)):
                if name in seen:
                    continue
                seen.add(name)
                role = "request" if "Req" in name else ("feedback" if name.startswith(("HVAC_", "SCM_")) else "precondition")
                signals.append({"name": name, "value": re.sub(r"\(.*", "", val or ""), "role": role})
            seqs = [SIG_RE.findall(s) for s in re.findall(r"信号顺序：([^）)]+)", body)]
            pri = "P0" if re.search(r"唤醒|电源|安全", title + desc) else "P1"
            amb = []
            if "超时" not in body and any(s["role"] == "request" for s in signals):
                amb.append("未定义指令下发后的反馈超时时间与超时处理")
            reqs.append({"id": rid, "title": title, "description": desc, "doc_type": c.doc_type, "priority": pri,
                         "depends_on": re.findall(REQ_ID, dep_line), "signals": signals,
                         "signal_sequences": seqs, "acceptance": [a.strip() for a in acc],
                         "source_ref": f"{c.source}#{rid}", "ambiguities": amb, "related_to": re.findall(REQ_ID, rel_line)})
    by_id = {r["id"]: r for r in reqs}
    for r in reqs:   # 关联关系双向补齐
        for x in r["related_to"]:
            if x in by_id and r["id"] not in by_id[x]["related_to"]:
                by_id[x]["related_to"].append(r["id"])
    return reqs


REQ_ID = r"REQ-(?:[A-Z]+-)?\d+"


# ============================================================ 业务线范围：本业务线文档的需求设计用例，其它文档的需求作为上下文
def split_scope(reqs: List[dict], profile: dict):
    """返回 (in_scope, context)。没有任何需求来自本业务线文档时（如只给了 PRD），全部视为在范围内。"""
    own = set(profile.get("doc_types") or [])
    ins = [r for r in reqs if r.get("doc_type") in own]
    if not ins:
        return list(reqs), []
    return ins, [r for r in reqs if r.get("doc_type") not in own]


def feature_group(req_id: str, reqs: List[dict]) -> List[dict]:
    """同一功能在各文档中的需求：所选需求 + 与它直接关联的需求（related_to 已双向补齐）。
    只取一跳：鉴权、查询这类横切需求会关联多条车端需求，多跳会把整份文档都卷进来。"""
    sel = next((r for r in reqs if r["id"] == req_id), None)
    if not sel:
        return []
    ids = {req_id} | set(sel.get("related_to") or []) | {r["id"] for r in reqs if req_id in (r.get("related_to") or [])}
    return [r for r in reqs if r["id"] in ids]


# ============================================================ S4 测试点设计
DESIGN_SYS = """你是测试设计专家。基于结构化需求、依赖与信号分析结果，为每条需求设计测试点。
- 只能使用业务画像中给出的测试方法，并从该业务线的视角设计（例如同一功能：车端看信号与时序，云端看接口契约与鉴权，管理端看页面与权限）；
- 每条验收标准至少 1 个测试点；画像中“每条需求必须覆盖的方法”必须出现；有数值范围的必须做边界值（边界、边界±步长）；
- 有依赖需求的，增加“前置需求不满足”测试点；有显式信号时序的，增加“信号时序”测试点（含乱序/缺失反馈）；
- acceptance_ref 填对应验收标准序号（如 AC1）或“衍生”。tp_id 形如 TP-<需求号>-<序号>。
- 只为 requirements 中的需求设计测试点；context_requirements 是其它文档中描述同一功能的需求，只用于理解上下游（如车端信号与云端接口的对应关系），不要为它们设计测试点。"""


def design(reqs: List[dict], analysis: dict, profile: dict, model: str = None, context: List[dict] = None) -> List[dict]:
    """reqs：需要设计测试点的需求；context：其它业务线文档中的相关需求，只作参考，不为其设计测试点。"""
    if llm.is_real(model):
        payload = json.dumps({"requirements": reqs, "context_requirements": context or [], "analysis": analysis}, ensure_ascii=False)
        return llm.structured(_sys(DESIGN_SYS, profile), [{"type": "text", "text": payload}], tp_schema(profile),
                              model=model)["test_points"]
    return _mock_design(reqs, profile)


# mock 规则引擎：验收标准先归类，再按业务画像映射为该业务线的测试方法（真实模式由模型完成这一步）
METHOD_MAP = {
    "vehicle_voice": {"normal": "正常功能", "timeout": "异常/超时", "precondition": "前置条件不满足", "invalid": "等价类-无效",
                      "idempotent": "状态迁移", "boundary": "边界值", "dependency": "前置条件不满足", "sequence": "信号时序"},
    "tsp_api": {"normal": "正常请求", "timeout": "上下游依赖失败", "precondition": "异常码", "invalid": "参数校验",
                "idempotent": "幂等", "boundary": "参数校验", "dependency": "上下游依赖失败", "sequence": "并发"},
    "web_admin": {"normal": "正常功能", "timeout": "异常提示", "precondition": "异常提示", "invalid": "表单校验",
                "idempotent": "正常功能", "boundary": "表单校验", "dependency": "异常提示", "sequence": "列表/分页/筛选"},
}
VIEW = {"vehicle_voice": "", "tsp_api": "接口层验证：", "web_admin": "管理端验证："}


def _ac_category(a: str) -> str:
    if re.search(r"超时|未反馈", a):
        return "timeout"
    if re.search(r"OFF|未就绪|不响应|过低", a):
        return "precondition"
    if re.search(r"超出|超过|不下发", a):
        return "invalid"
    if re.search(r"不重复|已经打开", a):
        return "idempotent"
    return "normal"


def _mock_design(reqs: List[dict], profile: dict) -> List[dict]:
    pid = profile["id"]
    mp = METHOD_MAP.get(pid) or {k: profile["test_methods"][0] for k in METHOD_MAP["vehicle_voice"]}
    view = VIEW.get(pid, "")
    tps = []
    for r in reqs:
        n = 0

        def add(cat, point, ref, pri=None):
            nonlocal n
            n += 1
            tps.append({"tp_id": f"TP-{r['id'][4:]}-{n:02d}", "req_id": r["id"], "method": mp[cat] if cat in mp else cat,
                        "point": view + point, "acceptance_ref": ref, "priority": pri or r["priority"]})

        for i, a in enumerate(r["acceptance"], 1):
            cat = _ac_category(a)
            add(cat, a, f"AC{i}", r["priority"] if cat == "normal" else "P2")
            for lo, hi in re.findall(r"(\d+)\s*[~～]\s*(\d+)", a):
                add("boundary", f"取值边界：{lo}、{hi}、{int(lo)-1}、{int(hi)+1}（依据 AC{i}）", f"AC{i}", "P2")
        for d in r["depends_on"]:
            add("dependency", f"前置需求 {d} 未满足时执行本功能", "衍生", "P2")
        for seq in r["signal_sequences"]:
            add("sequence", "信号按序执行：" + " → ".join(seq) + "；并验证中间反馈缺失时的处理", "衍生", "P1")
        for m in profile.get("must_cover_methods") or []:   # 画像要求每条需求必须覆盖的方法
            if not any(t["req_id"] == r["id"] and t["method"] == m for t in tps):
                add(m, f"{m}：无权限账号/角色执行「{r['title']}」", "衍生", "P0")
    return tps


# ============================================================ S5 用例生成
GEN_SYS = """你是车企测试工程师，根据测试点生成可直接在台架/实车/平台上执行的测试用例。
- 前置条件：按“信号处理顺序”逐条列出信号初始状态（先电源层，再服务层，再请求/反馈层），并包含依赖需求已满足的状态；
- 步骤：编号、单一动作；用户语音用『』包裹原话；信号注入写成“注入 信号=值”；
- 期望：与步骤对应、可观测，必须引用需求原文中的数值/文案/时间约束，禁止出现“正常”“成功”等不可判定描述；
- 一个测试点生成 1 条用例（边界值类可合并为 1 条多数据用例）；case_id 形如 TC-<需求号>-<序号>。
- 参考的历史优秀用例仅用于风格对齐，不得照抄。"""


def generate(tps: List[dict], reqs: List[dict], analysis: dict, profile: dict, feedback: str = "", model: str = None) -> List[dict]:
    if llm.is_real(model):
        hist = memory.similar_cases(profile["id"], [r["title"] for r in reqs])
        payload = {"test_points": tps, "requirements": reqs, "signal_orders": analysis["signal_orders"],
                   "history_examples": hist, "user_feedback": feedback}
        return llm.structured(_sys(GEN_SYS, profile), [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
                              case_schema(profile), model=model)["cases"]
    gen = {"tsp_api": _mock_generate_api, "web_admin": _mock_generate_web}.get(profile["id"], _mock_generate)
    return gen(tps, reqs, analysis, profile)


def _must_fields(profile) -> List[str]:
    """mock 下演示“记忆规则生效”：规则形如“前置条件里必须写明X和Y” → 为每条用例补齐对应前置项。"""
    must = []
    for rule in memory.get_rules(["global", profile["id"]]):
        mm = re.search(r"前置条件.*?写明(.+)", rule)
        if mm:
            must += [x.strip() for x in re.split(r"[和、,，及]", mm.group(1)) if x.strip()]
    return [f"{x}：<待填>（长期规则要求）" for x in must]


def _mock_generate(tps, reqs, analysis, profile) -> List[dict]:
    by_id = {r["id"]: r for r in reqs}
    sig_order = {s["req_id"]: s["order"] for s in analysis["signal_orders"]}
    base_pre = {"BCM_PwrMod": "2(ON)", "IVI_VoiceSrvSts": "1(Ready)", "BMS_SOC": "50", "VCU_VehSpd": "0",
                "HVAC_ACSts": "0(Off)", "SCM_DrvSeatHeatLvl": "0(Off)", "HVAC_DrvTempSet": "24"}
    must = _must_fields(profile)
    cases, cnt = [], {}
    for tp in tps:
        r = by_id[tp["req_id"]]
        cnt[r["id"]] = cnt.get(r["id"], 0) + 1
        all_sigs = list(sig_order.get(r["id"], []))
        for d in r["depends_on"]:  # 前置需求的信号也要纳入前置条件
            all_sigs = sig_order.get(d, []) + [s for s in all_sigs if s not in sig_order.get(d, [])]
        pre = [f"{s} = {base_pre[s]}" for s in sorted(dict.fromkeys(all_sigs), key=lambda s: _layer(s, analysis)) if s in base_pre and "Req" not in s]
        if r["depends_on"]:
            pre.append(f"依赖需求 {'、'.join(r['depends_on'])} 已满足（语音助手已唤醒）")
        quote = re.findall(r"“([^”]+)”", r["description"] + tp["point"])
        utter = quote[0] if quote else r["title"]
        steps = [f"1. 用户说『{utter}』"]
        if tp["method"] == "信号时序":
            steps.append("2. 监控 CAN 总线，记录 " + "、".join(r["signal_sequences"][0]) + " 的变化时间戳")
        elif tp["method"] == "前置条件不满足" and "OFF" in tp["point"]:
            steps.insert(0, "1. 注入 BCM_PwrMod=0(OFF)")
            steps[1] = "2. 用户说『你好小舱』"
        exp = [tp["point"]]
        fb = [s["name"] for s in r["signals"] if s["role"] in ("feedback", "request")] or \
             [n for d in r["depends_on"] for n in sig_order.get(d, []) if "Req" not in n and n not in base_pre or n.startswith(("HVAC_", "SCM_"))]
        if not re.search(r"[A-Z]{2,5}_\w+|TTS|播报|提示|\d+\s*(ms|s|秒)", tp["point"]) and fb:  # 画像期望写法：补总线可观测断言
            exp.append("CAN 总线观测：" + "、".join(dict.fromkeys(fb)) + " 的取值与上述期望一致")
        cases.append({"case_id": f"TC-{r['id'][4:]}-{cnt[r['id']]:02d}", "title": f"[{tp['method']}] {r['title']}-{tp['point'][:18]}",
                      "req_ids": [r["id"]], "tp_ids": [tp["tp_id"]], "priority": tp["priority"], "test_method": tp["method"],
                      "preconditions": must + [p for p in pre if p], "steps": steps, "expected": exp})
    return cases


VIN = "LTEST0000000001"
FEATURES = [("唤醒", "voice/session", "语音会话"), ("温度", "remote/hvac/temperature", "空调温度设置"), ("空调", "remote/hvac", "空调开关"),
            ("座椅", "remote/seat-heating", "座椅加热"), ("连续|多指令", "remote/batch", "组合指令")]


def _feature(r):
    for kw, path, name in FEATURES:
        if re.search(kw, r["title"] + r["description"]):
            return path, name
    return "remote/command", r["title"]


def _ac(tp):
    return re.sub(r"^(接口层验证|管理端验证)：", "", tp["point"])


def _mock_generate_api(tps, reqs, analysis, profile) -> List[dict]:
    """TSP 云端接口：前置=环境/账号Token/车辆绑定/测试数据；步骤=HTTP/MQTT 调用；期望=状态码+业务码+落库/消息。"""
    by_id, must, cases, cnt = {r["id"]: r for r in reqs}, _must_fields(profile), [], {}
    for tp in tps:
        r = by_id[tp["req_id"]]
        cnt[r["id"]] = cnt.get(r["id"], 0) + 1
        path, name = _feature(r)
        api = f"POST /api/v1/vehicles/{{vin}}/{path}"
        ac, m = _ac(tp), tp["method"]
        pre = ["环境/网关：TSP-SIT 环境，API 网关与 MQTT Broker 可用",
               "账号与Token：车主账号 test_owner 已登录，持有有效 access_token",
               f"车辆绑定关系：账号已绑定测试车辆 VIN={VIN}，T-Box 在线",
               f"测试数据：车辆当前状态满足「{r['title']}」前置" + (f"（依赖 {'、'.join(r['depends_on'])} 已完成）" if r["depends_on"] else "")]
        if m == "鉴权/越权":
            steps = [f"1. 使用已过期的 access_token 调用 {api}", f"2. 使用未绑定 VIN={VIN} 的账号 Token 调用 {api}"]
            exp = ["步骤1：HTTP 401，业务码 code=40101（Token 失效）", "步骤2：HTTP 403，业务码 code=40301（无该车辆控制权限）",
                   "两次请求均无 MQTT 下行指令，t_remote_cmd 无新增记录"]
        elif m == "参数校验":
            steps = [f"1. 调用 {api}，body 参数按测试点取越界/非法值：{ac}"]
            exp = ["HTTP 400，业务码 code=40001，message 指明非法参数及合法范围", f"不产生 MQTT 下行指令；业务断言：{ac}"]
        elif m == "幂等":
            steps = [f"1. 调用 {api}，requestId=R-001", f"2. 10s 内以相同 requestId=R-001 再次调用 {api}"]
            exp = ["两次均 HTTP 200，业务码 code=0，返回同一 cmdId", "MQTT topic vehicle/{vin}/cmd 仅下发 1 次", f"业务断言：{ac}"]
        elif m == "上下游依赖失败":
            steps = ["1. 模拟车端不回执（断开 T-Box 或回执延迟超过需求时限）", f"2. 调用 {api}", "3. GET /api/v1/commands/{cmdId} 轮询执行结果"]
            exp = ["步骤2：HTTP 200，业务码 code=0，返回 cmdId", "步骤3：超时后 status=TIMEOUT，业务码 code=50401", f"业务断言：{ac}"]
        elif m == "异常码":
            steps = [f"1. 将车辆置为前置不满足状态（{ac}）", f"2. 调用 {api}"]
            exp = ["HTTP 200，业务码 code=42201（车辆状态不满足），message 给出原因", f"业务断言：{ac}"]
        elif m == "并发":
            steps = ["1. 同一 VIN 并发调用 POST /api/v1/vehicles/{vin}/remote/hvac 与 POST /api/v1/vehicles/{vin}/remote/seat-heating",
                     "2. 订阅 MQTT topic vehicle/{vin}/cmd，记录下行顺序", "3. GET /api/v1/commands/{cmdId} 查询两条指令结果"]
            exp = ["两次请求均 HTTP 200，业务码 code=0，返回不同 cmdId", f"下行顺序与需求一致：{ac}", "一条指令失败不影响另一条，各自 status 独立落库"]
        else:  # 正常请求
            steps = [f"1. 调用 {api}，Header 携带有效 Token，body 含 requestId 与指令参数", "2. 订阅 MQTT topic vehicle/{vin}/cmd，模拟车端成功回执",
                     "3. GET /api/v1/commands/{cmdId} 查询执行结果"]
            exp = ["步骤1：HTTP 200，业务码 code=0，返回 cmdId", "步骤2：MQTT 下行指令参数与请求一致", f"步骤3：status=SUCCESS；业务断言：{ac}"]
        cases.append({"case_id": f"TC-{r['id'][4:]}-{cnt[r['id']]:02d}", "title": f"[{m}] {name}接口-{ac[:16]}",
                      "req_ids": [r["id"]], "tp_ids": [tp["tp_id"]], "priority": tp["priority"], "test_method": m,
                      "preconditions": must + pre, "steps": steps, "expected": exp})
    return cases


def _mock_generate_web(tps, reqs, analysis, profile) -> List[dict]:
    """Web 管理端：前置=浏览器/登录角色/测试数据；步骤=【页面/控件】操作；期望=提示文案/列表数据/接口返回。"""
    by_id, must, cases, cnt = {r["id"]: r for r in reqs}, _must_fields(profile), [], {}
    page = "【车辆服务 > 远程控制记录】"
    for tp in tps:
        r = by_id[tp["req_id"]]
        cnt[r["id"]] = cnt.get(r["id"], 0) + 1
        _, name = _feature(r)
        ac, m = _ac(tp), tp["method"]
        role = "只读客服账号（无远程控制权限）" if m == "权限" else "运营管理员（具备远程控制记录查看/导出权限）"
        pre = ["浏览器/环境：Chrome 最新版，管理端 SIT 环境", f"登录角色：{role}",
               f"测试数据：车辆 VIN={VIN} 已产生「{name}」指令记录（成功 / 失败 / 超时各 1 条）"]
        if m == "权限":
            steps = [f"1. 以只读客服账号登录管理端，进入{page}", "2. 查看记录行操作列", "3. 直接访问【详情】页 URL 并点击【导出】"]
            exp = ["操作列不显示【重新下发】按钮", "导出接口返回 403，页面提示“无权限访问”", "审计日志记录该次越权访问"]
        elif m == "表单校验":
            steps = ["1. 进入【车辆服务 > 远程控制配置】页面", f"2. 在【参数值】输入框按测试点输入越界值：{ac}", "3. 点击【保存】"]
            exp = ["输入框下方提示“请输入有效范围内的数值”，不提交保存接口", f"配置值未变更；依据：{ac}"]
        elif m == "异常提示":
            steps = [f"1. 进入{page}，【状态】筛选“失败/超时”，【指令类型】选择「{name}」，点击【查询】", "2. 点击目标记录【详情】"]
            exp = ["列表状态列显示“失败”或“超时”", f"详情页提示失败原因，与需求一致：{ac}"]
        elif m == "列表/分页/筛选":
            steps = [f"1. 进入{page}，【VIN】输入 {VIN}，点击【查询】", "2. 点击【下发时间】列排序，展开组合指令子记录"]
            exp = [f"列表按下发时间排序，子指令显示顺序与需求一致：{ac}", "分页控件显示总条数，与接口返回 total 一致"]
        else:  # 正常功能
            steps = [f"1. 登录管理端，进入{page}", f"2. 【VIN】输入 {VIN}，【指令类型】选择「{name}」，点击【查询】", "3. 点击记录行【详情】"]
            exp = [f"列表显示「{name}」指令记录，状态列显示“成功”", f"详情页显示执行结果与需求一致：{ac}"]
        cases.append({"case_id": f"TC-{r['id'][4:]}-{cnt[r['id']]:02d}", "title": f"[{m}] {name}管理-{ac[:16]}",
                      "req_ids": [r["id"]], "tp_ids": [tp["tp_id"]], "priority": tp["priority"], "test_method": m,
                      "preconditions": must + pre, "steps": steps, "expected": exp})
    return cases


def _layer(sig, analysis):
    for so in analysis["signal_orders"]:
        if sig in so["layers"]:
            l = so["layers"][sig]
            return int(l.split("-")[0]) if l[0].isdigit() else 9
    return 9


# ============================================================ S6 质量评审
JUDGE_SYS = """你是测试用例评审专家。对每条用例按 1~5 分打分：
- correctness 正确性：期望结果是否与需求原文一致（数值、文案、时序），有无臆造需求；
- executability 可执行性：前置是否充分（含信号初始状态与依赖需求）、步骤是否单一明确、可在台架复现；
- observability 可观测性：期望是否可判定（信号值/时间/文案），不得出现“正常”“成功”等模糊描述。
- 三项都要结合业务画像判断：写法不符合该业务线（如云端接口用例没有状态码断言、车端用例没有信号值）应扣分。
comment 写出最关键的一条问题，没有问题写“无”。"""

VAGUE = re.compile(r"(功能)?正常$|^成功$|符合预期|无异常")


def hard_checks(case: dict, reqs_by_id: dict, matrix: Dict[str, dict], profile: dict) -> List[str]:
    errs = []
    for f in profile["required_fields"]:
        if not case.get(f):
            errs.append(f"缺少字段 {f}")
    for rid in case.get("req_ids", []):
        if rid not in reqs_by_id:
            errs.append(f"追溯失败：{rid} 不存在")
    for e in case.get("expected", []):
        if VAGUE.search(e.strip()):
            errs.append(f"期望不可判定：“{e}”")
    if case.get("test_method") and case["test_method"] not in profile["test_methods"]:
        errs.append(f"测试方法“{case['test_method']}”不在业务画像中")
    for rule in profile.get("conformance") or []:   # 差异化 ③：画像写法硬规则
        if not re.search(rule["pattern"], "\n".join(case.get(rule["field"]) or [])):
            errs.append(f"不符合业务画像：{rule['desc']}")
    if matrix:
        for name in set(SIG_RE.findall(" ".join(case.get("preconditions", []) + case.get("steps", []) + case.get("expected", [])))):
            if name not in matrix:
                errs.append(f"信号 {name} 不在信号矩阵中")
    return errs


def review(cases: List[dict], reqs: List[dict], signal_table, profile: dict, model: str = None) -> List[dict]:
    by_id = {r["id"]: r for r in reqs}
    matrix = {r["signal"]: r for r in (signal_table or [])}
    if llm.is_real(model):
        payload = json.dumps({"requirements": reqs, "cases": cases}, ensure_ascii=False)
        sys = f"{JUDGE_SYS}\n\n{profile_prompt(profile)}"
        scores = {s["case_id"]: s for s in llm.structured(sys, [{"type": "text", "text": payload}], JUDGE_SCHEMA,
                                                          effort="high", model=model)["scores"]}
    else:
        scores = {}
    out = []
    for c in cases:
        errs = hard_checks(c, by_id, matrix, profile)
        s = scores.get(c["case_id"]) or {
            "correctness": 5 if any(any(a[:10] in e for a in by_id.get(c["req_ids"][0], {}).get("acceptance", [])) for e in c["expected"]) else 3,
            "executability": 5 if len(c["preconditions"]) >= 2 else 3,
            "observability": 4 if re.search(r"\d|“", " ".join(c["expected"])) else 2,
            "comment": "（LLM 评审未返回该用例评分，按规则评分）" if llm.is_real(model) else "（mock 规则评分）"}
        score = round((s["correctness"] * 0.5 + s["executability"] * 0.3 + s["observability"] * 0.2), 2)
        status = "auto_pass" if not errs and score >= 4.0 else "need_review"
        out.append({**c, "review": {"hard_errors": errs, "scores": s, "score": score}, "status": status})
    return out


# ============================================================ 业务画像符合度（差异化效果的量化）
def profile_report(cases: List[dict], tps: List[dict], reqs: List[dict], profile: dict) -> dict:
    """本次产出与业务画像的符合度：方法分布、方法合规率、各条写法规则通过率、必测方法覆盖。"""
    n = len(cases) or 1
    dist = {m: sum(c.get("test_method") == m for c in cases) for m in profile["test_methods"]}
    other = sum(c.get("test_method") not in profile["test_methods"] for c in cases)
    rules = []
    for rule in profile.get("conformance") or []:
        ok = sum(bool(re.search(rule["pattern"], "\n".join(c.get(rule["field"]) or []))) for c in cases)
        rules.append({**rule, "pass": ok, "total": len(cases), "rate": ok / n})
    all_ok = sum(all(re.search(r["pattern"], "\n".join(c.get(r["field"]) or [])) for r in profile.get("conformance") or [])
                 and c.get("test_method") in profile["test_methods"] for c in cases)
    must = profile.get("must_cover_methods") or []
    missing = [{"req_id": r["id"], "missing": [m for m in must if not any(t["req_id"] == r["id"] and t["method"] == m for t in tps)]}
               for r in reqs]
    missing = [x for x in missing if x["missing"]]
    return {"profile_id": profile["id"], "profile_name": profile["name"], "n_cases": len(cases),
            "method_dist": dist, "method_other": other, "method_ok_rate": (len(cases) - other) / n,
            "rules": rules, "conformance_rate": all_ok / n,
            "must_cover": must, "must_cover_missing": missing,
            "must_cover_rate": 1 - len(missing) / (len(reqs) or 1) if must else 1.0}
