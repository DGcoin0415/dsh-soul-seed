"""bench22 评测适配器：把本仓库的 bench/memory-server.mjs 接进评测程序（2026-12-03 加）。

评测方用法（评测仓库里）：
    python -m bench22.runner --release ../dataset --system <这个模块> --split dev --run mine

接入方式二选一：
1. 把本文件所在目录（bench/）加进 PYTHONPATH，然后 `--system bench22_system.SoulSeedSystem`；
2. 或在本文件旁边放一个 `__init__.py`，用完整包名 `bench.bench22_system.SoulSeedSystem`。

约定：
- 所有模型调用（向量 / 重排）都走评测网关：请让评测环境设置 OPENAI_BASE_URL，
  本适配器只把环境原样传给 Node 子进程；soul-seed 的 rag 模块检测到
  OPENAI_BASE_URL 就会走网关、不再读任何自带 key。
- 时间基准：ingest 时把 turn.time 写进 SOUL_RAG_NOW，检索的「现在」用题目的 now，
  不用真实时钟——这样历史日期喂进来不会被当成「过期」。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    from bench22.systems import Gateway, Retrieval, System
except ImportError:  # 本地自检时允许没有 bench22 包
    class Retrieval:  # type: ignore
        def __init__(self, prompt="", used_turns=None):
            self.prompt = prompt
            self.used_turns = used_turns or []

    class Gateway:  # type: ignore
        pass

    class System:  # type: ignore
        pass

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / "bench" / "memory-server.mjs"


def _iso_to_ms(iso: str) -> int:
    try:
        s = str(iso).replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:
        return 0


class SoulSeedSystem(System):
    name = "soul-seed"

    def __init__(self, gw: Gateway):
        self.gw = gw
        node = os.environ.get("BENCH_NODE") or "node"
        env = dict(os.environ)
        self._p = subprocess.Popen(
            [node, str(SERVER)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            env=env,
            cwd=str(ROOT),
        )

    # ---- 子进程通信 ----
    def _call(self, msg: dict) -> dict:
        assert self._p.stdin and self._p.stdout
        self._p.stdin.write(json.dumps(msg, ensure_ascii=False) + "\n")
        self._p.stdin.flush()
        line = self._p.stdout.readline()
        if not line:
            err = ""
            try:
                if self._p.stderr:
                    err = self._p.stderr.read(500)
            except Exception:
                pass
            return {"ok": False, "error": f"memory-server 退出：{err}"}
        try:
            return json.loads(line)
        except Exception:
            return {"ok": False, "error": f"memory-server 返回不是 JSON：{line[:200]}"}

    # ---- bench22 System 接口 ----
    def ingest(self, turn: dict) -> None:
        # 评测的时间基准注入：不让检索拿真实时钟
        ms = _iso_to_ms(turn.get("time", ""))
        if ms:
            os.environ["SOUL_RAG_NOW"] = str(ms)
        self._call({"cmd": "ingest", "turn": turn})

    def retrieve(self, question, now, cutoff_turn, item_id=None) -> Retrieval:
        r = self._call(
            {
                "cmd": "retrieve",
                "question": question,
                "now": now,
                "cutoff": cutoff_turn,
            }
        )
        if not r.get("ok"):
            return Retrieval(prompt="", used_turns=[])
        used = []
        for x in r.get("used_turns") or []:
            try:
                used.append(int(x))
            except (TypeError, ValueError):
                pass
        return Retrieval(prompt=r.get("prompt") or "", used_turns=used)

    # 自然用记忆榜
    def mark(self):
        return self._call({"cmd": "mark"}).get("token", 0)

    def rewind(self, token) -> None:
        self._call({"cmd": "rewind", "token": int(token)})

    def close(self) -> None:
        try:
            if self._p.stdin:
                self._p.stdin.close()
        except Exception:
            pass
        try:
            self._p.terminate()
        except Exception:
            pass


if __name__ == "__main__":
    # 冒烟：不依赖 bench22 包也能跑（做个本地自检）
    server = subprocess.Popen(
        [os.environ.get("BENCH_NODE") or "node", str(SERVER)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        cwd=str(ROOT),
    )
    def call(m):
        server.stdin.write(json.dumps(m, ensure_ascii=False) + "\n")
        server.stdin.flush()
        return json.loads(server.stdout.readline())

    print(call({"cmd": "reset"}))
    print(call({"cmd": "ingest", "turn": {"turn": 1, "time": "2026-09-01T08:00:00+08:00", "user": "我下周三去北京", "assistant": "好，记下了"}}))
    print(call({"cmd": "ingest", "turn": {"turn": 2, "time": "2026-09-02T08:00:00+08:00", "user": "最近有点累", "assistant": "早点休息"}}))
    print(call({"cmd": "retrieve", "question": "我下周三去哪儿？", "now": "2026-09-03T00:00:00+08:00", "cutoff": 2}))
    print(call({"cmd": "mark"}))
    server.stdin.close()
    server.terminate()
