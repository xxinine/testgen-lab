"""多格式文档接入层：把 docx/xlsx/pdf/md/txt/csv/图片/xmind/飞书/Figma 统一成 DocChunk。

设计要点
- 纯文本类格式在本地解析（仅依赖标准库，docx/xlsx/xmind 本质是 zip+xml/json）；
- PDF / 图片 / Figma 截图 等版面信息重要的格式，real 模式下直接以 document/image block
  交给 Foundry 多模态模型理解（DeepSeek 不支持 PDF 时先转写）（保留表格、流程图、UI 布局），mock 模式只做占位；
- 飞书文档 / 飞书思维导图 / Figma 通过连接器拉取（需要企业 token），此处给出接口桩。
- 每个文件自动识别文档类型：PRD / SWRD / SWRS / UI / SIGNAL_MATRIX / OTHER。
"""
from __future__ import annotations

import base64
import csv
import io
import json
import os
import re
import zipfile
from dataclasses import dataclass, field, asdict
from typing import List, Optional

DOC_TYPES = ["PRD", "SWRD", "SWRS", "UI", "API", "WEB", "SIGNAL_MATRIX", "OTHER"]   # API=接口说明，WEB=管理端页面说明


@dataclass
class DocChunk:
    source: str              # 文件名或 URL
    fmt: str                 # md/txt/docx/xlsx/csv/pdf/image/xmind/feishu/figma
    doc_type: str            # PRD/SWRD/SWRS/UI/SIGNAL_MATRIX/OTHER
    text: str = ""           # 抽取出的文本（可为空，例如图片）
    table: Optional[list] = None   # 结构化表格（信号矩阵等）
    media_b64: Optional[str] = None  # 图片/PDF 原文件，供多模态模型直接阅读
    media_type: Optional[str] = None
    meta: dict = field(default_factory=dict)

    def to_dict(self):
        d = asdict(self)
        d.pop("media_b64", None)
        return d


# ---------------------------------------------------------------- 文档类型识别
def classify(name: str, text: str) -> str:
    probe = (name + "\n" + text[:2000]).upper()
    if re.search(r"信号矩阵|SIGNAL|DBC|CAN-", probe) and ("," in text[:500] or "|" in text[:500]):
        return "SIGNAL_MATRIX"
    # WEB / API 放在最前：接口说明里常出现 UUID（含 “UI”），页面说明里常出现“接口返回”
    for t, kws in [("WEB", ["页面说明", "管理端页面", "（WEB）"]), ("API", ["接口说明", "接口文档", "OPENAPI", "SWAGGER", "（API）"]),
                   ("SWRS", ["SWRS", "软件需求规格"]), ("SWRD", ["SWRD", "软件需求文档"]),
                   ("UI", ["UI", "UE", "交互稿", "FIGMA", "视觉稿"]), ("PRD", ["PRD", "产品需求"])]:
        if any(k in probe for k in kws):
            return t
    return "OTHER"


# ---------------------------------------------------------------- 各格式解析
def _docx_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        xml = z.read("word/document.xml").decode("utf8")
    paras = re.findall(r"<w:p[ >].*?</w:p>", xml, flags=re.S)
    lines = ["".join(re.findall(r"<w:t[^>]*>(.*?)</w:t>", p, flags=re.S)) for p in paras]
    return "\n".join(l for l in lines if l.strip())


def _xlsx_rows(data: bytes) -> list:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        shared = []
        if "xl/sharedStrings.xml" in z.namelist():
            sx = z.read("xl/sharedStrings.xml").decode("utf8")
            for si in re.findall(r"<si>(.*?)</si>", sx, flags=re.S):
                shared.append("".join(re.findall(r"<t[^>]*>(.*?)</t>", si, flags=re.S)))
        sheet = z.read("xl/worksheets/sheet1.xml").decode("utf8")
    rows = []
    for r in re.findall(r"<row[^>]*>(.*?)</row>", sheet, flags=re.S):
        row = []
        for attrs, body in re.findall(r"<c([^>]*)>(.*?)</c>", r, flags=re.S):
            v = re.search(r"<v>(.*?)</v>", body)
            val = v.group(1) if v else "".join(re.findall(r"<t[^>]*>(.*?)</t>", body))
            if 't="s"' in attrs and v:
                val = shared[int(val)]
            row.append(val)
        rows.append(row)
    return rows


def _xmind_text(data: bytes) -> str:
    """XMind(zip) → 缩进大纲文本。飞书思维导图通过 API 导出 JSON 后同样走这里。"""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        content = json.loads(z.read("content.json"))
    out = []

    def walk(topic, depth):
        out.append("  " * depth + "- " + topic.get("title", ""))
        for c in topic.get("children", {}).get("attached", []):
            walk(c, depth + 1)

    for sheet in content:
        walk(sheet["rootTopic"], 0)
    return "\n".join(out)


def _rows_to_dicts(rows: list) -> list:
    if not rows:
        return []
    head = rows[0]
    return [dict(zip(head, r)) for r in rows[1:] if any(c.strip() for c in r)]


def parse_file(path: str, data: Optional[bytes] = None, doc_type: Optional[str] = None) -> DocChunk:
    name = os.path.basename(path)
    ext = name.rsplit(".", 1)[-1].lower()
    if data is None:
        with open(path, "rb") as f:
            data = f.read()

    if ext in ("md", "txt"):
        text = data.decode("utf8", errors="ignore")
        ch = DocChunk(name, ext, "", text=text)
    elif ext == "csv":
        rows = list(csv.reader(io.StringIO(data.decode("utf-8-sig"))))
        ch = DocChunk(name, "csv", "", text="\n".join(",".join(r) for r in rows), table=_rows_to_dicts(rows))
    elif ext == "docx":
        ch = DocChunk(name, "docx", "", text=_docx_text(data))
    elif ext == "xlsx":
        rows = _xlsx_rows(data)
        ch = DocChunk(name, "xlsx", "", text="\n".join(",".join(r) for r in rows), table=_rows_to_dicts(rows))
    elif ext == "xmind":
        ch = DocChunk(name, "xmind", "", text=_xmind_text(data))
    elif ext == "pdf":
        # real 模式直接把 PDF 作为 file part 交给多模态模型（保留表格/图）
        ch = DocChunk(name, "pdf", "", media_b64=base64.b64encode(data).decode(), media_type="application/pdf")
    elif ext in ("png", "jpg", "jpeg", "webp", "gif"):
        mt = "image/jpeg" if ext in ("jpg", "jpeg") else f"image/{ext}"
        ch = DocChunk(name, "image", "UI", media_b64=base64.b64encode(data).decode(), media_type=mt)
    else:
        ch = DocChunk(name, ext, "OTHER", text=data.decode("utf8", errors="ignore"))

    ch.doc_type = doc_type or ch.doc_type or classify(name, ch.text)
    return ch


# ---------------------------------------------------------------- 在线文档连接器（桩）
def fetch_feishu_doc(url: str, tenant_token: str) -> DocChunk:  # pragma: no cover
    """飞书云文档 / 思维导图：调用 open.feishu.cn docx raw_content / mindnote 导出接口。
    生产环境中由连接器服务统一做鉴权、权限透传与增量同步。"""
    raise NotImplementedError("需配置飞书企业自建应用 token")


def fetch_figma_frames(file_key: str, token: str) -> List[DocChunk]:  # pragma: no cover
    """Figma：GET /v1/files/{key} 取图层树文本 + GET /v1/images 导出每个 Frame 的 PNG，
    文本与截图一起交给多模态模型生成 UI 类用例。"""
    raise NotImplementedError("需配置 Figma token")
