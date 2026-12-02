"""长期记忆：用户决策、生成规则、历史用例（SQLite，生产可换 PG + 向量库）。

三类记忆的用法
- rules     : 按 业务线/需求类型/全局 作用域沉淀的“特定生成规则”，每次生成注入 prompt；
- decisions : 用户对用例的 驳回/修改/通过 及原因，用于（1）相似需求生成时作为反例/正例 few-shot，
              （2）统计高频驳回原因，自动提炼成新规则（需人确认后生效）；
- cases     : 历史通过的用例，用于相似需求检索复用、回归集维护。
"""
from __future__ import annotations

import json
import os
import sqlite3
import time
from typing import List, Optional

DB_PATH = os.environ.get("TCG_DB", os.path.join(os.path.dirname(__file__), "..", "memory.db"))

_SCHEMA = """
CREATE TABLE IF NOT EXISTS rules(id INTEGER PRIMARY KEY, scope TEXT, rule TEXT, source TEXT, active INTEGER DEFAULT 1, ts REAL);
CREATE TABLE IF NOT EXISTS decisions(id INTEGER PRIMARY KEY, run_id TEXT, target TEXT, action TEXT, reason TEXT, payload TEXT, ts REAL);
CREATE TABLE IF NOT EXISTS cases(id INTEGER PRIMARY KEY, profile TEXT, req_text TEXT, case_json TEXT, ts REAL);
"""


def _conn():
    c = sqlite3.connect(DB_PATH)
    c.executescript(_SCHEMA)
    return c


def add_rule(scope: str, rule: str, source: str = "user") -> int:
    with _conn() as c:
        cur = c.execute("INSERT INTO rules(scope,rule,source,ts) VALUES(?,?,?,?)", (scope, rule, source, time.time()))
        return cur.lastrowid


def get_rules(scopes: List[str]) -> List[str]:
    q = "SELECT rule FROM rules WHERE active=1 AND scope IN (%s) ORDER BY id" % ",".join("?" * len(scopes))
    with _conn() as c:
        return [r[0] for r in c.execute(q, scopes)]


def list_rules() -> List[dict]:
    with _conn() as c:
        return [dict(id=r[0], scope=r[1], rule=r[2], source=r[3], ts=r[4]) for r in
                c.execute("SELECT id,scope,rule,source,ts FROM rules WHERE active=1 ORDER BY id")]


def deactivate_rule(rule_id: int):
    """停用规则（保留审计记录，不物理删除）。"""
    with _conn() as c:
        c.execute("UPDATE rules SET active=0 WHERE id=?", (rule_id,))


def stats() -> dict:
    with _conn() as c:
        acts = dict(c.execute("SELECT action, COUNT(*) FROM decisions GROUP BY action").fetchall())
        return {"rules": c.execute("SELECT COUNT(*) FROM rules WHERE active=1").fetchone()[0],
                "cases": c.execute("SELECT COUNT(*) FROM cases").fetchone()[0], "decisions": acts}


def record_decision(run_id: str, target: str, action: str, reason: str = "", payload: Optional[dict] = None):
    with _conn() as c:
        c.execute("INSERT INTO decisions(run_id,target,action,reason,payload,ts) VALUES(?,?,?,?,?,?)",
                  (run_id, target, action, reason, json.dumps(payload or {}, ensure_ascii=False), time.time()))


def recent_decisions(limit: int = 20) -> List[dict]:
    with _conn() as c:
        return [dict(run_id=r[0], target=r[1], action=r[2], reason=r[3], ts=r[4]) for r in
                c.execute("SELECT run_id,target,action,reason,ts FROM decisions ORDER BY id DESC LIMIT ?", (limit,))]


def reject_reasons_for(profile: str, limit: int = 10) -> List[str]:
    """最近的驳回原因 → 作为“避免再犯”的负例约束注入生成 prompt。"""
    with _conn() as c:
        return [r[0] for r in c.execute(
            "SELECT reason FROM decisions WHERE action='reject' AND reason!='' ORDER BY id DESC LIMIT ?", (limit,))]


def save_cases(profile: str, req_text: str, cases: list):
    with _conn() as c:
        c.executemany("INSERT INTO cases(profile,req_text,case_json,ts) VALUES(?,?,?,?)",
                      [(profile, req_text, json.dumps(x, ensure_ascii=False), time.time()) for x in cases])


def similar_cases(profile: str, keywords: List[str], limit: int = 3) -> List[dict]:
    """简化版相似检索（关键词命中计数）。生产环境替换为向量检索 + BM25 混合召回。"""
    with _conn() as c:
        rows = list(c.execute("SELECT req_text, case_json FROM cases WHERE profile=? ORDER BY id DESC LIMIT 500", (profile,)))
    scored = sorted(rows, key=lambda r: -sum(k in r[0] for k in keywords))
    return [json.loads(r[1]) for r in scored[:limit] if any(k in r[0] for k in keywords)]
