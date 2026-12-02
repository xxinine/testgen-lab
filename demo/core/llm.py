"""模型调用封装：Azure AI Foundry（OpenAI 兼容 /openai/v1 端点）。

- 模型按运行选择（UI 下拉 / API 参数 / 环境变量 TCG_MODEL），"mock" 表示不调用模型、走规则引擎；
- 端点与鉴权读取 demo/.env：AZURE_OPENAI_ENDPOINT_*（可多个区域）+ SCOPE（Entra ID 作用域）；
  token 优先用 azure-identity（DefaultAzureCredential，支持托管身份），未安装时回落到 `az account get-access-token`；
  如需用 API Key：设置 TCG_AUTH=key + FOUNDRY_API_KEY。注意：不会读取通用的 AZURE_OPENAI_API_KEY，
  避免 shell 中其它资源的 key 被误用（会导致 401 invalid subscription key）。
- 仅依赖标准库（urllib），mock 与 real 模式都可以在 Python 3.9 直接运行。
- 所有生成类调用都用 Structured Outputs（JSON Schema strict），保证产出可直接入库、可校验。

各模型差异在本模块内抹平，上层只关心 structured() / tool_turn()：
- 端点路由：按 MODELS 中的区域提示调用；返回 DeploymentNotFound 时自动尝试其它端点并缓存；
- reasoning_effort：GPT 支持 low/medium/high；DeepSeek 只支持 none/high/max；
- GPT 在 /chat/completions 上不支持“工具调用 + 推理”同时开启 → 工具轮次改走 /responses（保留推理）；
- PDF：DeepSeek 不支持 file 输入 → 先由支持 PDF 的模型转写为文本再输入。
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional


# ------------------------------------------------------------------ .env
def _load_env():
    path = os.path.join(os.path.dirname(__file__), "..", ".env")
    if not os.path.exists(path):
        return
    for line in open(path, encoding="utf8"):
        m = re.match(r"\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$", line)
        if m and not line.lstrip().startswith("#"):
            os.environ.setdefault(m.group(1), m.group(2).strip().strip("\"'"))


_load_env()

# ------------------------------------------------------------------ 模型注册表
# region：首选端点（.env 中 AZURE_OPENAI_ENDPOINT_<region>）；找不到部署时会自动在其它端点上重试
MODELS: Dict[str, dict] = {
    "gpt-6.2-astra": {"label": "GPT-6.2 Astra", "vendor": "OpenAI", "region": "WUS", "pdf": True,
                      "efforts": ("low", "medium", "high"), "note": "旗舰推理，复杂需求/评审首选"},
    "gpt-6.2-sol": {"label": "GPT-6.2 Sol", "vendor": "OpenAI", "region": "WUS", "pdf": True,
                    "efforts": ("low", "medium", "high"), "note": "速度与质量均衡"},
    "gpt-6.1-terra": {"label": "GPT-6.1 Terra", "vendor": "OpenAI", "region": "WUS", "pdf": True,
                      "efforts": ("low", "medium", "high"), "note": "上一代主力"},
    "gpt-6-luna": {"label": "GPT-6 Luna", "vendor": "OpenAI", "region": "EASTUS2", "pdf": True,
                   "efforts": ("low", "medium", "high"), "note": "轻量低成本"},
    "DeepSeek-V4.1-Flash-1017": {"label": "DeepSeek V4.1 Flash", "vendor": "DeepSeek", "region": "EASTUS2", "pdf": False,
                                 "efforts": ("none", "high"), "note": "开源权重，可私有化部署"},
}
MOCK = "mock"
# 默认模型：TCG_MODEL > TCG_MODE=mock 时用规则引擎 > gpt-6.2-sol（配置了端点时）> mock
DEFAULT_MODEL = os.environ.get("TCG_MODEL") or (
    MOCK if os.environ.get("TCG_MODE") == "mock" or not any(k.startswith("AZURE_OPENAI_ENDPOINT") for k in os.environ)
    else "gpt-6.2-sol")
MODE = "mock" if DEFAULT_MODEL == MOCK else "real"   # 兼容旧接口：默认运行模式
SCOPE = os.environ.get("SCOPE") or os.environ.get("AZURE_AI_SCOPE") or "https://ai.azure.com/.default"
AUTH = os.environ.get("TCG_AUTH", "entra")           # entra（默认，az login / 托管身份）| key
API_KEY = os.environ.get("FOUNDRY_API_KEY", "") if AUTH == "key" else ""
TIMEOUT = int(os.environ.get("TCG_LLM_TIMEOUT", "900"))


def endpoints() -> Dict[str, str]:
    """{region: base_url}，来自 AZURE_OPENAI_ENDPOINT_<region>（或无后缀的 AZURE_OPENAI_ENDPOINT）。"""
    out = {}
    for k, v in os.environ.items():
        if k.startswith("AZURE_OPENAI_ENDPOINT") and v.strip():
            out[k[len("AZURE_OPENAI_ENDPOINT"):].lstrip("_") or "DEFAULT"] = v.strip().rstrip("/")
    return out


def resolve(model: Optional[str]) -> str:
    m = model or DEFAULT_MODEL
    if m != MOCK and m not in MODELS:
        raise ValueError(f"未知模型 {m}，可选：{', '.join(MODELS)} 或 mock")
    return m


def is_real(model: Optional[str] = None) -> bool:
    return resolve(model) != MOCK


def catalog() -> dict:
    """供前端展示的模型列表。"""
    eps = endpoints()
    items = [{"id": MOCK, "label": "Mock 规则引擎（离线）", "vendor": "-", "region": "-", "note": "不调用模型", "available": True}]
    for mid, m in MODELS.items():
        items.append({"id": mid, "label": m["label"], "vendor": m["vendor"], "region": m["region"], "note": m["note"],
                      "available": bool(eps)})
    return {"default": DEFAULT_MODEL, "models": items, "endpoints": list(eps)}


# ------------------------------------------------------------------ 鉴权
_lock = threading.Lock()
_tok = ("", 0.0)
_cred = None


def _token() -> str:
    global _tok, _cred
    with _lock:
        if _tok[0] and _tok[1] - 300 > time.time():
            return _tok[0]
        try:
            from azure.identity import DefaultAzureCredential  # 可选依赖：生产环境用托管身份
            _cred = _cred or DefaultAzureCredential()
            t = _cred.get_token(SCOPE)
            _tok = (t.token, float(t.expires_on))
        except ImportError:
            try:
                out = subprocess.check_output(["az", "account", "get-access-token", "--scope", SCOPE, "-o", "json"],
                                              text=True, stderr=subprocess.PIPE, timeout=60)
            except (OSError, subprocess.CalledProcessError) as e:
                raise RuntimeError("获取 Entra ID token 失败：请先 `az login`，或安装 azure-identity，或设置 TCG_AUTH=key + FOUNDRY_API_KEY") from e
            d = json.loads(out)
            _tok = (d["accessToken"], float(d.get("expires_on") or time.time() + 1800))
        return _tok[0]


def _invalidate_token():
    global _tok
    with _lock:
        _tok = ("", 0.0)


def auth_info() -> dict:
    """当前鉴权方式（供前端“模型配置”页展示与自检）。"""
    return {"mode": "api-key" if API_KEY else "entra-id", "scope": SCOPE}


def _headers() -> dict:
    h = {"Content-Type": "application/json"}
    if API_KEY:
        h["api-key"] = API_KEY
    else:
        h["Authorization"] = "Bearer " + _token()
    return h


# ------------------------------------------------------------------ HTTP + 端点路由
_route: Dict[str, str] = {}   # model -> region（发现后缓存）


class FoundryError(RuntimeError):
    pass


def _post(base: str, path: str, body: dict) -> dict:
    data = json.dumps(body, ensure_ascii=False).encode("utf8")
    for attempt in range(4):
        req = urllib.request.Request(base + path, data=data, headers=_headers(), method="POST")
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            txt = e.read().decode("utf8", "replace")
            if e.code == 401 and not API_KEY and attempt == 0:   # token 过期 / 期间重新 az login：刷新后重试一次
                _invalidate_token()
                continue
            if e.code == 401:
                hint = "（当前使用 API Key：请检查 FOUNDRY_API_KEY 是否属于该资源）" if API_KEY else \
                       "（当前使用 Entra ID：请确认 az login 的账号对该 Foundry 资源有 Cognitive Services OpenAI User / Azure AI User 角色）"
                err = FoundryError(f"HTTP 401{hint}: {txt[:300]}")
                err.code, err.body = 401, txt
                raise err
            if e.code in (429, 500, 502, 503, 504) and attempt < 3:
                time.sleep(float(e.headers.get("Retry-After") or 2 ** (attempt + 1)))
                continue
            err = FoundryError(f"HTTP {e.code}: {txt[:400]}")
            err.code, err.body = e.code, txt
            raise err
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < 3:
                time.sleep(2 ** (attempt + 1))
                continue
            raise FoundryError(f"网络错误：{e}") from e
    raise FoundryError("重试次数耗尽")


def _chat(model: str, body: dict, path: str = "/chat/completions") -> dict:
    eps = endpoints()
    if not eps:
        raise FoundryError("未配置 Foundry 端点：请在 demo/.env 中设置 AZURE_OPENAI_ENDPOINT_*")
    first = _route.get(model) or MODELS[model]["region"]
    order = ([first] if first in eps else []) + [r for r in eps if r != first]
    last = None
    for region in order:
        try:
            resp = _post(eps[region], path, {**body, "model": model})
            _route[model] = region
            return resp
        except FoundryError as e:
            if getattr(e, "code", None) == 404 and "DeploymentNotFound" in getattr(e, "body", ""):
                last = e
                continue
            raise
    raise FoundryError(f"所有端点均未找到模型部署 {model}：{last}")


def _effort(model: str, effort: Optional[str]) -> Optional[str]:
    allowed = MODELS[model]["efforts"]
    if not effort:
        return None
    if effort in allowed:
        return effort
    if "none" in allowed:          # DeepSeek：low/medium → none，high 及以上 → high
        return "high" if effort in ("high", "max") else "none"
    return None


# ------------------------------------------------------------------ 用量统计（按线程累计，流水线按阶段读取）
_tl = threading.local()


def reset_usage():
    _tl.usage = {"calls": 0, "input": 0, "output": 0, "reasoning": 0}


def take_usage() -> dict:
    u = getattr(_tl, "usage", None) or {"calls": 0, "input": 0, "output": 0, "reasoning": 0}
    reset_usage()
    return u


def _account(resp: dict):
    if not hasattr(_tl, "usage"):
        reset_usage()
    u = resp.get("usage") or {}
    _tl.usage["calls"] += 1
    _tl.usage["input"] += u.get("prompt_tokens", 0)
    _tl.usage["output"] += u.get("completion_tokens", 0)
    _tl.usage["reasoning"] += (u.get("completion_tokens_details") or {}).get("reasoning_tokens", 0) or 0


def _check(resp: dict) -> dict:
    _account(resp)
    ch = resp["choices"][0]
    msg = ch["message"]
    if msg.get("refusal"):
        raise FoundryError(f"模型拒绝：{msg['refusal']}")
    if ch.get("finish_reason") == "length":
        raise FoundryError("输出被截断（max_completion_tokens），请拆分输入或调大上限")
    if ch.get("finish_reason") == "content_filter":
        raise FoundryError("输出被内容安全策略拦截")
    return msg


# ------------------------------------------------------------------ 文档 → content parts
def doc_blocks(chunks, model: Optional[str] = None) -> List[Dict[str, Any]]:
    """DocChunk → OpenAI content parts：PDF→file，图片→image_url，其它→text。
    不支持 PDF 的模型（DeepSeek）先由支持 PDF 的模型转写为文本。"""
    model = resolve(model)
    parts = []
    for c in chunks:
        header = f"<document source=\"{c.source}\" type=\"{c.doc_type}\">"
        if c.fmt == "pdf" and c.media_b64:
            if MODELS[model]["pdf"]:
                parts.append({"type": "text", "text": header})
                parts.append({"type": "file", "file": {"filename": c.source, "file_data": f"data:{c.media_type};base64,{c.media_b64}"}})
                parts.append({"type": "text", "text": "</document>"})
            else:
                parts.append({"type": "text", "text": f"{header}\n{_transcribe_pdf(c)}\n</document>"})
        elif c.fmt == "image" and c.media_b64:
            parts.append({"type": "text", "text": header})
            parts.append({"type": "image_url", "image_url": {"url": f"data:{c.media_type};base64,{c.media_b64}"}})
            parts.append({"type": "text", "text": "</document>"})
        else:
            parts.append({"type": "text", "text": f"{header}\n{c.text}\n</document>"})
    return parts


PDF_MODEL = os.environ.get("TCG_PDF_MODEL", "gpt-6.2-sol")


def _transcribe_pdf(chunk) -> str:
    msg = _check(_chat(PDF_MODEL, {
        "messages": [{"role": "user", "content": [
            {"type": "file", "file": {"filename": chunk.source, "file_data": f"data:{chunk.media_type};base64,{chunk.media_b64}"}},
            {"type": "text", "text": "把这份文档完整转写为 Markdown：保留章节编号、需求编号、表格（用 Markdown 表格）、数值与原文文案，不要总结或改写。"}]}],
        "max_completion_tokens": 32000}))
    return f"（由 {PDF_MODEL} 转写）\n" + (msg.get("content") or "")


# ------------------------------------------------------------------ 对外接口
def structured(system: str, content: List[Dict[str, Any]], schema: Dict[str, Any], effort: str = "high",
               max_tokens: int = 32000, model: Optional[str] = None, name: str = "output") -> Dict[str, Any]:
    """一次结构化生成：返回符合 schema 的 dict。system 放稳定内容（角色 + 业务画像 + 规则），利于前缀缓存命中。"""
    model = resolve(model)
    body = {"messages": [{"role": "system", "content": system}, {"role": "user", "content": content}],
            "response_format": {"type": "json_schema", "json_schema": {"name": name, "strict": True, "schema": schema}},
            "max_completion_tokens": max_tokens}
    eff = _effort(model, effort)
    if eff:
        body["reasoning_effort"] = eff
    msg = _check(_chat(model, body))
    text = msg.get("content") or ""
    try:
        return json.loads(text)
    except json.JSONDecodeError:   # 少数模型会包一层 ```json
        m = re.search(r"\{.*\}", text, re.S)
        if not m:
            raise FoundryError(f"模型未返回 JSON：{text[:200]}")
        return json.loads(m.group(0))


def tool_turn(system: str, messages: List[Dict[str, Any]], tools: List[Dict[str, Any]],
              model: Optional[str] = None, effort: str = "medium") -> dict:
    """监督 Agent 的一轮（工具循环由调用方驱动）。
    入参 / 返回都是 chat/completions 格式（messages、tools、assistant message），调用方无需关心底层 API。"""
    model = resolve(model)
    if MODELS[model]["vendor"] == "OpenAI":
        return _responses_tool_turn(model, system, messages, tools, effort)
    body = {"messages": [{"role": "system", "content": system}] + messages, "tools": tools, "max_completion_tokens": 8000}
    eff = _effort(model, effort)
    if eff:
        body["reasoning_effort"] = eff
    return _check(_chat(model, body))


def _responses_tool_turn(model, system, messages, tools, effort) -> dict:
    """GPT：chat/completions 不支持“工具 + 推理”，改走 /responses，并在两种格式之间转换。"""
    items = []
    for m in messages:
        if m["role"] == "tool":
            items.append({"type": "function_call_output", "call_id": m["tool_call_id"], "output": m["content"]})
            continue
        if m.get("content"):
            items.append({"role": m["role"], "content": m["content"]})
        for c in m.get("tool_calls") or []:
            items.append({"type": "function_call", "call_id": c["id"], "name": c["function"]["name"],
                          "arguments": c["function"]["arguments"]})
    rtools = [{"type": "function", **t["function"]} for t in tools]
    body = {"instructions": system, "input": items, "tools": rtools, "max_output_tokens": 8000, "store": False}
    eff = _effort(model, effort)
    if eff:
        body["reasoning"] = {"effort": eff}
    resp = _chat(model, body, "/responses")
    u = resp.get("usage") or {}
    _account({"usage": {"prompt_tokens": u.get("input_tokens", 0), "completion_tokens": u.get("output_tokens", 0),
                        "completion_tokens_details": u.get("output_tokens_details") or {}}})
    if resp.get("status") == "incomplete":
        raise FoundryError(f"输出不完整：{resp.get('incomplete_details')}")
    text, calls = [], []
    for o in resp.get("output", []):
        if o["type"] == "message":
            text += [c.get("text", "") for c in o.get("content", []) if c.get("type") == "output_text"]
            text += [f"（模型拒绝：{c.get('refusal')}）" for c in o.get("content", []) if c.get("type") == "refusal"]
        elif o["type"] == "function_call":
            calls.append({"id": o["call_id"], "type": "function", "function": {"name": o["name"], "arguments": o.get("arguments") or "{}"}})
    return {"role": "assistant", "content": "".join(text), **({"tool_calls": calls} if calls else {})}
