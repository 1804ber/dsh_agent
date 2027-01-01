#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""独立校验脚本：读取最终数据集，仅凭题面密文 + 题干给出的密钥重新解密，确认答案可解。"""

import json
import os
import re
import sys
from collections import Counter

from generate_dataset import DECODERS

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
JSONL = os.path.join(BASE_DIR, "data", "classical_cipher_dataset.jsonl")


def extract_ciphertext(question: str) -> str:
    m = re.search(r"密文：\n(.+?)\n\n", question, re.S)
    if not m:
        raise ValueError("question 中找不到密文块")
    return m.group(1)


def main():
    recs = [json.loads(l) for l in open(JSONL, encoding="utf-8")]
    errors = []
    for r in recs:
        ct = extract_ciphertext(r["question"])
        if ct != r["ciphertext"]:
            errors.append((r["id"], "题面密文与字段不一致"))
        try:
            pt = DECODERS[r["cipher"]](ct, r["key"])
        except Exception as e:  # noqa
            errors.append((r["id"], f"解密异常 {e}"))
            continue
        ans = r["answer"].replace(" ", "")
        # 普莱费尔解密流为连续字母，重复字母/末尾/跨词处会补填充字母 X（答案与原文均不含 X）
        pt_norm = pt.replace(" ", "").replace("X", "") if r["cipher"] == "playfair" else pt.replace(" ", "")
        if ans not in pt_norm:
            errors.append((r["id"], f"答案 {r['answer']} 不在解密结果 {pt}"))
        if r["answer"] in r["ciphertext"]:
            errors.append((r["id"], "答案明文出现在密文中"))
        pt_plain = r["plaintext"].replace(" ", "")
        if r["cipher"] == "playfair":
            pt_plain = pt_plain.replace("X", "")
        if pt_plain not in pt_norm:
            errors.append((r["id"], "明文与解密结果不一致"))
        if not r["answer_aliases"]:
            errors.append((r["id"], "缺少 aliases"))
    dup_ct = [k for k, v in Counter(r["ciphertext"] for r in recs).items() if v > 1]
    dup_q = [k for k, v in Counter(r["question"] for r in recs).items() if v > 1]
    if dup_ct:
        errors.append(("GLOBAL", f"密文重复 {len(dup_ct)} 条"))
    if dup_q:
        errors.append(("GLOBAL", f"题面重复 {len(dup_q)} 条"))
    print(json.dumps({
        "total": len(recs),
        "errors": errors,
        "by_cipher": dict(Counter(r["cipher"] for r in recs)),
        "by_category": dict(Counter(r["category"] for r in recs)),
        "by_difficulty": dict(Counter(r["difficulty"] for r in recs)),
        "unique_ciphertext": len(set(r["ciphertext"] for r in recs)),
        "unique_plaintext": len(set(r["plaintext"] for r in recs)),
    }, ensure_ascii=False, indent=2))
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
