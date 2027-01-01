#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""合成古典密码数据集：密文 + 问题 + 答案。

覆盖 11 种古典密码：凯撒、埃特巴什、维吉尼亚、仿射、单表替换、
栅栏、列置换、普莱费尔、波利比奥斯方阵、培根、摩斯电码。

每个样本包含：id / cipher / key / plaintext / ciphertext / question / answer / answer_aliases。
所有样本在生成时都用独立解密函数做往返校验，保证“给定题干中的密钥与规则，答案唯一可解”。
"""

import csv
import json
import os
import random
import re
import string
import sys
from collections import Counter

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
ALPHA = string.ascii_uppercase
SEED = 20261225

# ---------------------------------------------------------------------------
# 实体词库（全部为 A-Z 大写字母，且不含 J / X 等易受方阵合并影响的字母）
# ---------------------------------------------------------------------------

CITIES = [
    ("LISBON", "里斯本"), ("PRAGUE", "布拉格"), ("OSLO", "奥斯陆"),
    ("KYOTO", "京都"), ("CAIRO", "开罗"), ("LIMA", "利马"),
    ("ZURICH", "苏黎世"), ("DUBLIN", "都柏林"), ("VIENNA", "维也纳"),
    ("ATHENS", "雅典"), ("BERLIN", "柏林"), ("MADRID", "马德里"),
    ("OTTAWA", "渥太华"), ("SEOUL", "首尔"), ("QUITO", "基多"),
    ("RIGA", "里加"), ("SOFIA", "索菲亚"), ("TUNIS", "突尼斯"),
    ("HANOI", "河内"), ("NAIROBI", "内罗毕"), ("CANBERRA", "堪培拉"),
    ("HELSINKI", "赫尔辛基"), ("WARSAW", "华沙"), ("BRUSSELS", "布鲁塞尔"),
    ("LAGOS", "拉各斯"), ("DENVER", "丹佛"), ("BOSTON", "波士顿"),
    ("SYDNEY", "悉尼"), ("MUMBAI", "孟买"), ("MILAN", "米兰"),
    ("PORTO", "波尔图"), ("GDANSK", "格但斯克"), ("CORK", "科克"),
]

SURNAMES = [
    ("MILLER", "米勒"), ("CARTER", "卡特"), ("FOSTER", "福斯特"),
    ("HAYES", "海斯"), ("BROOKS", "布鲁克斯"), ("REED", "里德"),
    ("PALMER", "帕尔默"), ("SULLIVAN", "沙利文"), ("BARNES", "巴恩斯"),
    ("GRIFFIN", "格里芬"), ("WALSH", "沃尔什"), ("DUNCAN", "邓肯"),
    ("LOWELL", "洛厄尔"), ("MERCER", "默瑟"), ("ASHTON", "阿什顿"),
    ("HARPER", "哈珀"), ("BENTON", "本顿"), ("WARDEN", "沃登"),
    ("NOLAN", "诺兰"), ("PARKER", "帕克"), ("HOLMES", "霍姆斯"),
    ("DALTON", "道尔顿"), ("FLEMING", "弗莱明"), ("GRANT", "格兰特"),
]

MONTHS = [
    ("JANUARY", "一月", 1), ("FEBRUARY", "二月", 2), ("MARCH", "三月", 3),
    ("APRIL", "四月", 4), ("MAY", "五月", 5), ("JUNE", "六月", 6),
    ("JULY", "七月", 7), ("AUGUST", "八月", 8), ("SEPTEMBER", "九月", 9),
    ("OCTOBER", "十月", 10), ("NOVEMBER", "十一月", 11), ("DECEMBER", "十二月", 12),
]

DAY_WORDS = [
    ("ONE", 1), ("TWO", 2), ("THREE", 3), ("FOUR", 4), ("FIVE", 5),
    ("SIX", 6), ("SEVEN", 7), ("EIGHT", 8), ("NINE", 9), ("TEN", 10),
    ("ELEVEN", 11), ("TWELVE", 12), ("THIRTEEN", 13), ("FOURTEEN", 14),
    ("FIFTEEN", 15), ("SIXTEEN", 16), ("SEVENTEEN", 17), ("EIGHTEEN", 18),
    ("NINETEEN", 19), ("TWENTY", 20), ("TWENTYFIVE", 25), ("THIRTY", 30),
]

HOUR_WORDS = ["THREE", "FIVE", "SEVEN", "NINE", "ELEVEN"]

NUM_WORDS = [
    ("THREE", 3), ("SEVEN", 7), ("NINE", 9), ("TWELVE", 12),
    ("FIFTEEN", 15), ("TWENTY", 20), ("THIRTY", 30), ("FORTY", 40),
]

CODEWORDS = [
    ("FALCON", "猎鹰"), ("ORCHID", "兰花"), ("AMBER", "琥珀"),
    ("COBALT", "钴蓝"), ("QUARTZ", "石英"), ("GARNET", "石榴石"),
    ("NEBULA", "星云"), ("PILGRIM", "朝圣者"), ("SUMMIT", "峰顶"),
    ("VELVET", "天鹅绒"), ("ZEPHYR", "和风"), ("CRIMSON", "绯红"),
    ("LANTERN", "灯笼"), ("ECLIPSE", "日食"), ("TEMPEST", "暴风雨"),
]

OBJECTS = [
    ("COMPASS", "罗盘"), ("KEY", "钥匙"), ("MAP", "地图"), ("MEDAL", "奖章"),
    ("DIARY", "日记本"), ("WATCH", "怀表"), ("RING", "戒指"), ("CHEST", "箱子"),
    ("MIRROR", "镜子"), ("GUITAR", "吉他"), ("CAMERA", "相机"), ("VIOLIN", "小提琴"),
    ("BOTTLE", "瓶子"), ("PENDANT", "吊坠"), ("LETTER", "信件"),
]

PLACES = [
    ("WINDMILL", "风车"), ("LIGHTHOUSE", "灯塔"), ("BRIDGE", "桥"),
    ("LIBRARY", "图书馆"), ("MUSEUM", "博物馆"), ("GARDEN", "花园"),
    ("TOWER", "塔"), ("MARKET", "市场"), ("STATION", "车站"),
    ("CASTLE", "城堡"), ("CHAPEL", "礼拜堂"), ("HARBOR", "港口"),
    ("ORCHARD", "果园"), ("VIADUCT", "高架桥"), ("ABBEY", "修道院"),
]

# ---------------------------------------------------------------------------
# 明文模板：每条模板只包含一个被提问类别的实体
# ---------------------------------------------------------------------------

TEMPLATES = [
    ("AGENT {sur} WILL ARRIVE IN {city} ON {month} {day} WITH CODE WORD {cw}", "city"),
    ("THE MEETING WILL TAKE PLACE AT THE {place} IN {city} AT {hour} OCLOCK", "city"),
    ("PLEASE SEND THE {obj} TO {sur} IN {city} BEFORE {month} {day}", "city"),
    ("THE SHIPMENT LEAVES THE {place} ON {month} {day} BEFORE {hour} IN THE MORNING", "date"),
    ("THE INSPECTION AT THE {place} IN {city} BEGINS ON {month} {day}", "date"),
    ("THE PASSWORD FOR THE {place} IS {cw} AND MUST BE KEPT SECRET", "codeword"),
    ("THE WORD {cw} MUST BE USED FOR THE {month} {day} DROP IN {city}", "codeword"),
    ("{sur} WILL GUARD THE {obj} UNTIL THE {month} {day} DEADLINE", "surname"),
    ("THE MESSAGE FROM {sur} WAS DELIVERED BY A COURIER FROM {city} ON {month} {day}", "surname"),
    ("THE CODE FOR VAULT {num} IS HIDDEN UNDER THE OLD {place}", "number"),
    ("VAULT {num} IN {city} OPENS WITH THE WORD {cw}", "number"),
    ("THE MISSING {obj} WAS LAST SEEN NEAR THE {place} IN {city}", "object"),
    ("{sur} BOUGHT A RARE {obj} IN {city} ON {month} {day}", "object"),
    ("THE {obj} IS STORED IN THE {place} BEHIND THE NORTH GATE IN {city}", "place"),
    ("THE {cw} MAP LEADS TO THE {place} OUTSIDE {city}", "place"),
]

QUESTION_BANK = {
    "city": [
        "密文解密后，行动发生的城市是哪座？",
        "根据解密后的情报，接头城市是哪里？",
        "解密文本中提到的城市名称是什么？",
        "解密后，请找出文中出现的城市名。",
    ],
    "date": [
        "根据解密内容，行动日期是哪一天？",
        "解密后，文中约定的日期是什么？",
        "密文解密后，提到的具体日期（月与日）是哪天？",
    ],
    "codeword": [
        "解密后，文中提到的口令词是什么？",
        "根据解密内容，接头暗号是哪个词？",
        "解密文本中作为口令的单词是什么？",
    ],
    "surname": [
        "解密后，文中提到的人物姓氏是什么？",
        "根据解密内容，负责人的姓氏是？",
        "解密文本中出现的人物姓氏是哪个？",
    ],
    "number": [
        "解密后，密码箱（保险库）的编号是多少？",
        "根据解密内容，保险库的编号是什么？",
        "解密文本中提到的保险库编号是哪一个数词？",
    ],
    "object": [
        "解密后，文中提到的物品是什么？",
        "根据解密内容，被提及的物品是？",
        "解密文本中出现的物品名称是什么？",
    ],
    "place": [
        "解密后，文中提到的地点是哪里？",
        "根据解密内容，目标地点是哪个地方？",
        "解密文本中出现的地点名称是什么？",
    ],
}

FORMAT_HINT = {
    "city": "请只给出解密文本中的英文城市名。",
    "date": "请按“月份 日期”的英文写法给出答案（例如 MARCH SEVEN）。",
    "codeword": "请只给出该英文口令词。",
    "surname": "请只给出解密文本中的英文姓氏。",
    "number": "请给出英文数词（也可写阿拉伯数字）。",
    "object": "请只给出该英文物品名称。",
    "place": "请只给出该英文地点名称。",
}

INTROS = [
    "下面是一段被加密的英文情报。",
    "请解读下面这段英文密文。",
    "情报员截获了一段英文密文。",
    "以下是一段经过古典密码处理的英文便条。",
]

DIFFICULTY = {
    "caesar": "easy", "atbash": "easy", "morse": "easy", "bacon": "easy", "polybius": "easy",
    "vigenere": "medium", "affine": "medium", "substitution": "medium",
    "railfence": "medium", "columnar": "medium",
    "playfair": "hard",
}

CIPHER_ZH = {
    "caesar": "凯撒密码", "atbash": "埃特巴什码", "vigenere": "维吉尼亚密码",
    "affine": "仿射密码", "substitution": "单表替换密码", "railfence": "栅栏密码",
    "columnar": "列置换密码", "playfair": "普莱费尔密码", "polybius": "波利比奥斯方阵",
    "bacon": "培根密码", "morse": "摩斯电码",
}

# ---------------------------------------------------------------------------
# 各密码的加密 / 解密实现
# ---------------------------------------------------------------------------


def caesar_enc(t, key):
    k = key["shift"]
    return "".join(chr((ord(c) - 65 + k) % 26 + 65) if c.isalpha() else c for c in t)


def caesar_dec(t, key):
    k = key["shift"]
    return "".join(chr((ord(c) - 65 - k) % 26 + 65) if c.isalpha() else c for c in t)


def atbash_enc(t, key):
    return "".join(chr(90 - (ord(c) - 65)) if c.isalpha() else c for c in t)


def atbash_dec(t, key):
    return atbash_enc(t, key)


def vigenere_enc(t, key):
    kw = key["keyword"]
    out, j = [], 0
    for c in t:
        if c.isalpha():
            out.append(chr((ord(c) - 65 + ord(kw[j % len(kw)]) - 65) % 26 + 65))
            j += 1
        else:
            out.append(c)
    return "".join(out)


def vigenere_dec(t, key):
    kw = key["keyword"]
    out, j = [], 0
    for c in t:
        if c.isalpha():
            out.append(chr((ord(c) - 65 - (ord(kw[j % len(kw)]) - 65)) % 26 + 65))
            j += 1
        else:
            out.append(c)
    return "".join(out)


def affine_enc(t, key):
    a, b = key["a"], key["b"]
    return "".join(chr((a * (ord(c) - 65) + b) % 26 + 65) if c.isalpha() else c for c in t)


def affine_dec(t, key):
    a, b = key["a"], key["b"]
    inv = pow(a, -1, 26)
    return "".join(chr((inv * ((ord(c) - 65) - b)) % 26 + 65) if c.isalpha() else c for c in t)


def keyed_alphabet(keyword):
    seen = []
    for c in keyword:
        if c not in seen:
            seen.append(c)
    return "".join(seen) + "".join(c for c in ALPHA if c not in seen)


def substitution_enc(t, key):
    table = str.maketrans(ALPHA, keyed_alphabet(key["keyword"]))
    return t.translate(table)


def substitution_dec(t, key):
    table = str.maketrans(keyed_alphabet(key["keyword"]), ALPHA)
    return t.translate(table)


def rail_pattern(n, rails):
    period = 2 * (rails - 1)
    pat = []
    for i in range(n):
        p = i % period
        pat.append(p if p < rails else period - p)
    return pat


def railfence_enc(t, key):
    rails = key["rails"]
    pat = rail_pattern(len(t), rails)
    rows = [""] * rails
    for ch, r in zip(t, pat):
        rows[r] += ch
    return "".join(rows)


def railfence_dec(t, key):
    rails = key["rails"]
    pat = rail_pattern(len(t), rails)
    rows, idx = [], 0
    for r in range(rails):
        cnt = pat.count(r)
        rows.append(list(t[idx:idx + cnt]))
        idx += cnt
    ptr = [0] * rails
    out = []
    for r in pat:
        out.append(rows[r][ptr[r]])
        ptr[r] += 1
    return "".join(out)


def columnar_enc(t, key):
    kw = key["keyword"]
    n = len(kw)
    rows = (len(t) + n - 1) // n
    grid = [[""] * n for _ in range(rows)]
    for i, ch in enumerate(t):
        grid[i // n][i % n] = ch
    order = sorted(range(n), key=lambda j: kw[j])
    return "".join(
        "".join(grid[i][j] for i in range(rows) if grid[i][j] != "")
        for j in order
    )


def columnar_dec(t, key):
    kw = key["keyword"]
    n = len(kw)
    L = len(t)
    rows = (L + n - 1) // n
    col_lens = [sum(1 for i in range(rows) if i * n + j < L) for j in range(n)]
    order = sorted(range(n), key=lambda j: kw[j])
    cols, idx = {}, 0
    for j in order:
        cols[j] = list(t[idx:idx + col_lens[j]])
        idx += col_lens[j]
    out = []
    for i in range(rows):
        for j in range(n):
            if i * n + j < L:
                out.append(cols[j][i])
    return "".join(out)


PF_ALPHA = "ABCDEFGHIKLMNOPQRSTUVWXYZ"


def playfair_square(keyword):
    seen = []
    for c in keyword.upper().replace("J", "I"):
        if c not in seen:
            seen.append(c)
    sq_letters = seen + [c for c in PF_ALPHA if c not in seen]
    return [sq_letters[i * 5:(i + 1) * 5] for i in range(5)]


def playfair_enc(t, key):
    """返回 (密文, 预期解密序列)。预期解密序列即去掉空格并补位后的字母流。"""
    sq = playfair_square(key["keyword"])
    pos = {sq[r][c]: (r, c) for r in range(5) for c in range(5)}
    norm = "".join(c for c in t.upper() if c.isalpha()).replace("J", "I")
    stream = []
    i = 0
    while i < len(norm):
        a = norm[i]
        if i + 1 < len(norm):
            b = norm[i + 1]
            if a == b:
                stream += [a, "X"]
                i += 1
            else:
                stream += [a, b]
                i += 2
        else:
            stream += [a, "X"]
            i += 1
    out = []
    for k in range(0, len(stream), 2):
        a, b = stream[k], stream[k + 1]
        ra, ca = pos[a]
        rb, cb = pos[b]
        if ra == rb:
            out.append(sq[ra][(ca + 1) % 5] + sq[rb][(cb + 1) % 5])
        elif ca == cb:
            out.append(sq[(ra + 1) % 5][ca] + sq[(rb + 1) % 5][cb])
        else:
            out.append(sq[ra][cb] + sq[rb][ca])
    return "".join(out), "".join(stream)


def playfair_dec(t, key):
    sq = playfair_square(key["keyword"])
    pos = {sq[r][c]: (r, c) for r in range(5) for c in range(5)}
    out = []
    for k in range(0, len(t), 2):
        a, b = t[k], t[k + 1]
        ra, ca = pos[a]
        rb, cb = pos[b]
        if ra == rb:
            out.append(sq[ra][(ca - 1) % 5] + sq[rb][(cb - 1) % 5])
        elif ca == cb:
            out.append(sq[(ra - 1) % 5][ca] + sq[(rb - 1) % 5][cb])
        else:
            out.append(sq[ra][cb] + sq[rb][ca])
    return "".join(out)


POLY_ALPHA = "ABCDEFGHIKLMNOPQRSTUVWXYZ"  # I/J 合并


def polybius_enc(t, key):
    pos = {c: (i // 5 + 1, i % 5 + 1) for i, c in enumerate(POLY_ALPHA)}
    words = t.split(" ")
    return " / ".join(
        " ".join(f"{pos[c][0]}{pos[c][1]}" for c in w) for w in words
    )


def polybius_dec(t, key):
    idx = {f"{i // 5 + 1}{i % 5 + 1}": c for i, c in enumerate(POLY_ALPHA)}
    return " ".join(
        "".join(idx[x] for x in w.split()) for w in t.split(" / ")
    )


BACON = {
    c: "".join("B" if (i >> (4 - b)) & 1 else "A" for b in range(5))
    for i, c in enumerate(ALPHA)
}
BACON_REV = {v: k for k, v in BACON.items()}


def bacon_enc(t, key):
    return " / ".join(" ".join(BACON[c] for c in w) for w in t.split(" "))


def bacon_dec(t, key):
    return " ".join(
        "".join(BACON_REV[g] for g in w.split()) for w in t.split(" / ")
    )


MORSE = {
    "A": ".-", "B": "-...", "C": "-.-.", "D": "-..", "E": ".", "F": "..-.",
    "G": "--.", "H": "....", "I": "..", "J": ".---", "K": "-.-", "L": ".-..",
    "M": "--", "N": "-.", "O": "---", "P": ".--.", "Q": "--.-", "R": ".-.",
    "S": "...", "T": "-", "U": "..-", "V": "...-", "W": ".--", "X": "-..-",
    "Y": "-.--", "Z": "--..",
}
MORSE_REV = {v: k for k, v in MORSE.items()}


def morse_enc(t, key):
    return " / ".join(" ".join(MORSE[c] for c in w) for w in t.split(" "))


def morse_dec(t, key):
    return " ".join(
        "".join(MORSE_REV[g] for g in w.split()) for w in t.split(" / ")
    )


ENCODERS = {
    "caesar": caesar_enc, "atbash": atbash_enc, "vigenere": vigenere_enc,
    "affine": affine_enc, "substitution": substitution_enc,
    "railfence": railfence_enc, "columnar": columnar_enc,
    "playfair": playfair_enc, "polybius": polybius_enc,
    "bacon": bacon_enc, "morse": morse_enc,
}
DECODERS = {
    "caesar": caesar_dec, "atbash": atbash_dec, "vigenere": vigenere_dec,
    "affine": affine_dec, "substitution": substitution_dec,
    "railfence": railfence_dec, "columnar": columnar_dec,
    "playfair": playfair_dec, "polybius": polybius_dec,
    "bacon": bacon_dec, "morse": morse_dec,
}

# ---------------------------------------------------------------------------
# 参数生成
# ---------------------------------------------------------------------------

KEYWORDS_VIG = [
    "LEMON", "ORBIT", "CIPHER", "KNIGHT", "MAPLE", "OYSTER", "SILVER",
    "WIZARD", "ANCHOR", "BREEZE", "COPPER", "DRAGON", "FALCON", "GARNET",
    "HARBOR", "INDIGO", "LANTERN", "MARBLE", "NEBULA", "ORCHID", "PRISM",
    "QUARTZ", "RAVEN", "SUMMIT", "TUNDRA", "VELVET", "WILLOW", "ZEPHYR",
]
KEYWORDS_SUB = [
    "CRYPTO", "ZEBRA", "ORCHID", "MAPLE", "KNIGHT", "PYRAMID", "HARBOR",
    "FALCON", "GARNET", "MIRAGE", "NEBULA", "PLANET", "SILVER", "TULIP",
    "VIOLET", "WALNUT", "BASKET", "COBALT", "DRAGON", "FOREST",
]
KEYWORDS_RAILCOL = [
    "ZEBRA", "CLOUD", "PRISM", "TULIP", "MANGO", "OLIVE", "CRANE", "BRISK",
    "GLAZE", "FROST", "SPARK", "VELDT", "NYMPH", "WALTZ", "QUILT", "BLEAK",
    "CHIRP", "DROVE", "FLINT", "GLOBE", "HAVEN", "LUMEN", "NORTH", "OCEAN",
    "PEARL", "QUIET", "RIDGE", "STONE", "THORN", "UMBRA", "VIGOR", "WHISK",
    "YACHT", "ZINC", "BLADE", "CROWN", "DUSKY", "EMBER", "GRASP", "HINGE",
]
KEYWORDS_PF = [
    "FALCON", "ORCHID", "AMBER", "COBALT", "QUARTZ", "GARNET", "NEBULA",
    "PILGRIM", "VELVET", "ZEPHYR", "CRIMSON", "LANTERN", "ECLIPSE", "TEMPEST",
    "MONARCH", "PLAYFAIR", "CIPHER", "HARBOR", "SILVER", "PYRAMID",
]


def make_key(rng, cipher):
    if cipher == "caesar":
        return {"shift": rng.choice([3, 5, 6, 7, 9, 11, 14, 17, 19, 21, 23])}
    if cipher in ("atbash", "polybius", "bacon", "morse"):
        return {}
    if cipher == "vigenere":
        return {"keyword": rng.choice(KEYWORDS_VIG)}
    if cipher == "affine":
        return {"a": rng.choice([3, 5, 7, 9, 11, 15, 17, 19, 21, 23, 25]),
                "b": rng.randint(1, 25)}
    if cipher == "substitution":
        return {"keyword": rng.choice(KEYWORDS_SUB)}
    if cipher == "railfence":
        return {"rails": rng.choice([2, 3, 4, 5])}
    if cipher == "columnar":
        return {"keyword": rng.choice([k for k in KEYWORDS_RAILCOL if 5 <= len(k) <= 7])}
    if cipher == "playfair":
        return {"keyword": rng.choice(KEYWORDS_PF)}
    raise ValueError(cipher)


def cipher_desc(cipher, key):
    if cipher == "caesar":
        k = key["shift"]
        return (f"采用凯撒密码，加密规则为每个字母向后移动 {k} 位"
                f"（即 A→{chr(65 + k)}、B→{chr(65 + (k + 1) % 26)}），空格保持不变。")
    if cipher == "atbash":
        return "采用埃特巴什码（Atbash），即 A↔Z、B↔Y、C↔X，依此类推，空格保持不变。"
    if cipher == "vigenere":
        return (f"采用维吉尼亚密码，密钥为 {key['keyword']}；仅对字母按 A=0 循环移位加密，"
                f"密钥字母依次循环使用，空格不参与移位。")
    if cipher == "affine":
        return (f"采用仿射密码，加密公式为 E(x) = ({key['a']}x + {key['b']}) mod 26，"
                f"其中 x 为明文字母序号（A=0），空格保持不变。")
    if cipher == "substitution":
        return (f"采用单表替换密码，密钥词为 {key['keyword']}：将密钥词去重后放在最前，"
                f"再把未出现的字母按 A–Z 顺序补在后面，得到 26 位密文字母表"
                f"（与正常字母表按位置一一对应），空格保持不变。")
    if cipher == "railfence":
        return (f"采用栅栏密码（Z 字形），栏数为 {key['rails']}，"
                f"空格作为普通字符参与排布。")
    if cipher == "columnar":
        n = len(key["keyword"])
        return (f"采用列置换密码，密钥词为 {key['keyword']}：将文本（空格作为普通字符）"
                f"按行写入 {n} 列的方阵，再按密钥词字母的字母顺序依次从上到下读出各列，"
                f"按此顺序拼接得到密文。")
    if cipher == "playfair":
        return (f"采用普莱费尔密码（Playfair），密钥词为 {key['keyword']}：用密钥词构造 "
                f"5×5 方阵（I/J 合并，密钥词去重后按字母序补足其余字母），加密前去掉空格，"
                f"按双字母规则（同行右移、同列下移、异行异列取对角）加密，"
                f"相同字母成对时中间及末尾不足时补 X。解密结果为连续字母（无空格）。")
    if cipher == "polybius":
        return ("采用波利比奥斯方阵（Polybius），5×5 方阵按行填入 A–Z（I/J 合并，"
                "共 25 个字母：A=11、B=12、C=13、D=14、E=15、F=21、……），"
                "每个字母用行列坐标两位数字表示，字母之间用空格分隔，单词之间用 / 分隔。")
    if cipher == "bacon":
        return ("采用培根密码（Bacon，26 字母版本），每个字母对应 5 个 A/B 符号"
                "（A=AAAAA、B=AAAAB、C=AAABA、……按二进制顺序排列），"
                "字母之间用空格分隔，单词之间用 / 分隔。")
    if cipher == "morse":
        return ("采用摩斯电码，字母之间用空格分隔，单词之间用 / 分隔"
                "（. 表示点，- 表示划）。")
    raise ValueError(cipher)


# ---------------------------------------------------------------------------
# 生成单个样本
# ---------------------------------------------------------------------------


def pick(entities, rng, cipher):
    pool = entities
    if cipher == "playfair":
        pool = [e for e in entities if not re.search(r"(.)\1", e[0]) and "X" not in e[0]]
    if cipher in ("playfair", "polybius"):
        pool = [e for e in pool if "J" not in e[0]]
    return rng.choice(pool)


def gen_sample(rng, idx, cipher, tpl, q_variant, intro):
    fmt, category = tpl
    city, city_zh = pick(CITIES, rng, cipher)
    sur, sur_zh = pick(SURNAMES, rng, cipher)
    month, month_zh, month_num = pick(MONTHS, rng, cipher)
    day, day_num = pick(DAY_WORDS, rng, cipher)
    hour = rng.choice(HOUR_WORDS)
    num, num_val = pick(NUM_WORDS, rng, cipher)
    cw, cw_zh = pick(CODEWORDS, rng, cipher)
    obj, obj_zh = pick(OBJECTS, rng, cipher)
    place, place_zh = pick(PLACES, rng, cipher)

    plaintext = fmt.format(
        city=city, sur=sur, month=month, day=day, hour=hour,
        num=num, cw=cw, obj=obj, place=place,
    )
    assert re.fullmatch(r"[A-Z ]+", plaintext), plaintext

    key = make_key(rng, cipher)

    # answers & aliases
    if category == "city":
        answer = city
        aliases = [city, city.title(), city_zh]
    elif category == "date":
        answer = f"{month} {day}"
        aliases = [answer, answer.title(), f"{month_num}月{day_num}日",
                   f"{month} {day_num}", f"{day_num} {month}", f"{day_num} {month.title()}",
                   answer.replace(" ", "")]
    elif category == "codeword":
        answer = cw
        aliases = [cw, cw.title(), cw_zh]
    elif category == "surname":
        answer = sur
        aliases = [sur, sur.title(), sur_zh]
    elif category == "number":
        answer = num
        aliases = [num, num.title(), str(num_val)]
    elif category == "object":
        answer = obj
        aliases = [obj, obj.title(), obj_zh]
    elif category == "place":
        answer = place
        aliases = [place, place.title(), place_zh]
    else:
        raise ValueError(category)

    # 生成密文并自校验
    if cipher == "playfair":
        ciphertext, expected_dec = playfair_enc(plaintext, key)
        got = playfair_dec(ciphertext, key)
        assert got == expected_dec, (cipher, plaintext)
        # 解密流中可能含填充 X（重复字母之间/末尾/跨词边界），答案本身不含 X
        assert answer.replace(" ", "") in got.replace("X", ""), (cipher, answer, got)
        assert plaintext.replace(" ", "") in got.replace("X", ""), (cipher, plaintext, got)
        decrypt_note = "解密结果为连续字母（无空格），重复字母之间可能含填充字母 X。"
    else:
        ciphertext = ENCODERS[cipher](plaintext, key)
        got = DECODERS[cipher](ciphertext, key)
        assert got == plaintext, (cipher, plaintext, got)
        assert answer in plaintext
        decrypt_note = "解密结果与原文一致（保留单词间空格）。"

    assert plaintext.count(answer) >= 1
    desc = cipher_desc(cipher, key)
    question = (
        f"{intro}\n{desc}\n"
        f"密文：\n{ciphertext}\n\n"
        f"{QUESTION_BANK[category][q_variant]} {FORMAT_HINT[category]}"
    )

    return {
        "id": f"CP-{idx:04d}",
        "cipher": cipher,
        "cipher_zh": CIPHER_ZH[cipher],
        "difficulty": DIFFICULTY[cipher],
        "category": category,
        "key": key,
        "plaintext": plaintext,
        "ciphertext": ciphertext,
        "question": question,
        "answer": answer,
        "answer_aliases": aliases,
        "ciphertext_len": len(ciphertext),
        "plaintext_len": len(plaintext),
        "decrypt_note": decrypt_note,
    }


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    rng = random.Random(SEED)

    plan = [
        ("caesar", 18), ("atbash", 12), ("vigenere", 18), ("affine", 14),
        ("substitution", 16), ("railfence", 14), ("columnar", 14),
        ("playfair", 16), ("polybius", 12), ("bacon", 12), ("morse", 14),
    ]
    plan = [(c, n) for c, n in plan for _ in range(1)]  # keep order

    # 平衡模板：打乱后循环使用
    tpls = [TEMPLATES[i] for i in rng.sample(range(len(TEMPLATES)), len(TEMPLATES))]
    records = []
    idx = 0
    for cipher, count in plan:
        for j in range(count):
            idx += 1
            tpl = tpls[(idx - 1) % len(tpls)]
            q_variant = (idx + j) % len(QUESTION_BANK[tpl[1]])
            intro = INTROS[idx % len(INTROS)]
            # 同一 (cipher, plaintext, key) 不允许重复
            for attempt in range(200):
                rec = gen_sample(rng, idx, cipher, tpl, q_variant, intro)
                sig = (rec["cipher"], rec["plaintext"], json.dumps(rec["key"], sort_keys=True))
                if sig not in {(r["cipher"], r["plaintext"], json.dumps(r["key"], sort_keys=True)) for r in records}:
                    break
            else:
                raise RuntimeError("无法生成不重复样本")
            records.append(rec)

    rng.shuffle(records)
    for i, r in enumerate(records, 1):
        r["id"] = f"CP-{i:04d}"

    # 输出 JSONL
    jsonl_path = os.path.join(DATA_DIR, "classical_cipher_dataset.jsonl")
    with open(jsonl_path, "w", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    # 输出 JSON（数组，带元信息）
    json_path = os.path.join(DATA_DIR, "classical_cipher_dataset.json")
    meta = {
        "name": "classical-cipher-qa",
        "version": "1.0",
        "seed": SEED,
        "total": len(records),
        "ciphers": dict(Counter(r["cipher"] for r in records)),
        "categories": dict(Counter(r["category"] for r in records)),
        "records": records,
    }
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    # 输出 CSV
    csv_path = os.path.join(DATA_DIR, "classical_cipher_dataset.csv")
    cols = ["id", "cipher", "cipher_zh", "difficulty", "category", "key",
            "plaintext", "ciphertext", "question", "answer", "answer_aliases"]
    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        for r in records:
            w.writerow({
                **{k: r[k] for k in cols if k not in ("key", "answer_aliases")},
                "key": json.dumps(r["key"], ensure_ascii=False),
                "answer_aliases": " | ".join(r["answer_aliases"]),
            })

    # 输出预览 markdown（每个密码抽 1 条）
    seen = set()
    lines = ["# 古典密码数据集样例（每种密码 1 条）", ""]
    for r in records:
        if r["cipher"] in seen:
            continue
        seen.add(r["cipher"])
        lines += [
            f"## {r['id']} · {r['cipher_zh']}（{r['cipher']}，{r['difficulty']}，答案类别：{r['category']}）",
            "",
            "```",
            r["question"],
            "```",
            "",
            f"- 明文：`{r['plaintext']}`",
            f"- 答案：**{r['answer']}**（别名：{', '.join(r['answer_aliases'])}）",
            f"- 密钥：`{json.dumps(r['key'], ensure_ascii=False)}`",
            "",
        ]
    preview_path = os.path.join(DATA_DIR, "preview.md")
    with open(preview_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))

    # 统计摘要
    stats = {
        "total": len(records),
        "by_cipher": dict(Counter(r["cipher"] for r in records)),
        "by_difficulty": dict(Counter(r["difficulty"] for r in records)),
        "by_category": dict(Counter(r["category"] for r in records)),
        "avg_ciphertext_len": round(sum(r["ciphertext_len"] for r in records) / len(records), 1),
        "files": {
            "jsonl": jsonl_path, "json": json_path,
            "csv": csv_path, "preview": preview_path,
        },
    }
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
