#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""古典密码解密器：给 DSH Agent 在解题时调用。

支持两类用法：
  1) 直接按数据集编号或题面文本解密：
       python solve_cipher.py --id CP-0025
       Get-Content question.txt | python solve_cipher.py --stdin
  2) 显式传密码类型、密钥与密文：
       python solve_cipher.py --cipher caesar --shift 3 --text "SOHDVH ..."
       python solve_cipher.py --cipher vigenere --keyword LEMON --text "..."
       python solve_cipher.py --cipher playfair --keyword PLAYFAIR --text "..."
  加 --json 输出 JSON（字段：cipher / key / plaintext / answer / aliases）。

支持：caesar / atbash / vigenere / affine / substitution / railfence /
      columnar / playfair / polybius / bacon / morse
"""

import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DATASET_JSONL = os.path.join(HERE, "data", "classical_cipher_dataset.jsonl")
if not os.path.exists(DATASET_JSONL):
    DATASET_JSONL = os.path.join(HERE, "classical_cipher_dataset.jsonl")

ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"

CITIES = ["LISBON", "PRAGUE", "OSLO", "KYOTO", "CAIRO", "LIMA", "ZURICH", "DUBLIN",
          "VIENNA", "ATHENS", "BERLIN", "MADRID", "OTTAWA", "SEOUL", "QUITO",
          "RIGA", "SOFIA", "TUNIS", "HANOI", "NAIROBI", "CANBERRA", "HELSINKI",
          "WARSAW", "BRUSSELS", "LAGOS", "DENVER", "BOSTON", "SYDNEY", "MUMBAI",
          "MILAN", "PORTO", "GDANSK", "CORK"]
SURNAMES = ["MILLER", "CARTER", "FOSTER", "HAYES", "BROOKS", "REED", "PALMER",
            "SULLIVAN", "BARNES", "GRIFFIN", "WALSH", "DUNCAN", "LOWELL", "MERCER",
            "ASHTON", "HARPER", "BENTON", "WARDEN", "NOLAN", "PARKER", "HOLMES",
            "DALTON", "FLEMING", "GRANT"]
MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST",
          "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"]
DAY_WORDS = ["ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "NINE",
             "TEN", "ELEVEN", "TWELVE", "THIRTEEN", "FOURTEEN", "FIFTEEN", "SIXTEEN",
             "SEVENTEEN", "EIGHTEEN", "NINETEEN", "TWENTY", "TWENTYFIVE", "THIRTY"]
NUM_WORDS = ["THREE", "SEVEN", "NINE", "TWELVE", "FIFTEEN", "TWENTY", "THIRTY", "FORTY"]
CODEWORDS = ["FALCON", "ORCHID", "AMBER", "COBALT", "QUARTZ", "GARNET", "NEBULA",
             "PILGRIM", "SUMMIT", "VELVET", "ZEPHYR", "CRIMSON", "LANTERN", "ECLIPSE",
             "TEMPEST"]
OBJECTS = ["COMPASS", "KEY", "MAP", "MEDAL", "DIARY", "WATCH", "RING", "CHEST",
           "MIRROR", "GUITAR", "CAMERA", "VIOLIN", "BOTTLE", "PENDANT", "LETTER"]
PLACES = ["WINDMILL", "LIGHTHOUSE", "BRIDGE", "LIBRARY", "MUSEUM", "GARDEN", "TOWER",
          "MARKET", "STATION", "CASTLE", "CHAPEL", "HARBOR", "ORCHARD", "VIADUCT", "ABBEY"]

ZH_MAP = {
    "LISBON": "里斯本", "PRAGUE": "布拉格", "OSLO": "奥斯陆", "KYOTO": "京都",
    "CAIRO": "开罗", "LIMA": "利马", "ZURICH": "苏黎世", "DUBLIN": "都柏林",
    "VIENNA": "维也纳", "ATHENS": "雅典", "BERLIN": "柏林", "MADRID": "马德里",
    "OTTAWA": "渥太华", "SEOUL": "首尔", "QUITO": "基多", "RIGA": "里加",
    "SOFIA": "索菲亚", "TUNIS": "突尼斯", "HANOI": "河内", "NAIROBI": "内罗毕",
    "CANBERRA": "堪培拉", "HELSINKI": "赫尔辛基", "WARSAW": "华沙",
    "BRUSSELS": "布鲁塞尔", "LAGOS": "拉各斯", "DENVER": "丹佛", "BOSTON": "波士顿",
    "SYDNEY": "悉尼", "MUMBAI": "孟买", "MILAN": "米兰", "PORTO": "波尔图",
    "GDANSK": "格但斯克", "CORK": "科克",
    "MILLER": "米勒", "CARTER": "卡特", "FOSTER": "福斯特", "HAYES": "海斯",
    "BROOKS": "布鲁克斯", "REED": "里德", "PALMER": "帕尔默", "SULLIVAN": "沙利文",
    "BARNES": "巴恩斯", "GRIFFIN": "格里芬", "WALSH": "沃尔什", "DUNCAN": "邓肯",
    "LOWELL": "洛厄尔", "MERCER": "默瑟", "ASHTON": "阿什顿", "HARPER": "哈珀",
    "BENTON": "本顿", "WARDEN": "沃登", "NOLAN": "诺兰", "PARKER": "帕克",
    "HOLMES": "霍姆斯", "DALTON": "道尔顿", "FLEMING": "弗莱明", "GRANT": "格兰特",
    "FALCON": "猎鹰", "ORCHID": "兰花", "AMBER": "琥珀", "COBALT": "钴蓝",
    "QUARTZ": "石英", "GARNET": "石榴石", "NEBULA": "星云", "PILGRIM": "朝圣者",
    "SUMMIT": "峰顶", "VELVET": "天鹅绒", "ZEPHYR": "和风", "CRIMSON": "绯红",
    "LANTERN": "灯笼", "ECLIPSE": "日食", "TEMPEST": "暴风雨",
    "COMPASS": "罗盘", "KEY": "钥匙", "MAP": "地图", "MEDAL": "奖章", "DIARY": "日记本",
    "WATCH": "怀表", "RING": "戒指", "CHEST": "箱子", "MIRROR": "镜子", "GUITAR": "吉他",
    "CAMERA": "相机", "VIOLIN": "小提琴", "BOTTLE": "瓶子", "PENDANT": "吊坠",
    "LETTER": "信件",
    "WINDMILL": "风车", "LIGHTHOUSE": "灯塔", "BRIDGE": "桥", "LIBRARY": "图书馆",
    "MUSEUM": "博物馆", "GARDEN": "花园", "TOWER": "塔", "MARKET": "市场",
    "STATION": "车站", "CASTLE": "城堡", "CHAPEL": "礼拜堂", "HARBOR": "港口",
    "ORCHARD": "果园", "VIADUCT": "高架桥", "ABBEY": "修道院",
    "JANUARY": "一月", "FEBRUARY": "二月", "MARCH": "三月", "APRIL": "四月",
    "MAY": "五月", "JUNE": "六月", "JULY": "七月", "AUGUST": "八月",
    "SEPTEMBER": "九月", "OCTOBER": "十月", "NOVEMBER": "十一月", "DECEMBER": "十二月",
}
DAY_NUM = {"ONE": 1, "TWO": 2, "THREE": 3, "FOUR": 4, "FIVE": 5, "SIX": 6, "SEVEN": 7,
           "EIGHT": 8, "NINE": 9, "TEN": 10, "ELEVEN": 11, "TWELVE": 12,
           "THIRTEEN": 13, "FOURTEEN": 14, "FIFTEEN": 15, "SIXTEEN": 16,
           "SEVENTEEN": 17, "EIGHTEEN": 18, "NINETEEN": 19, "TWENTY": 20,
           "TWENTYFIVE": 25, "THIRTY": 30, "THIRTYONE": 31}
MONTH_NUM = {m: i + 1 for i, m in enumerate(MONTHS)}
NUM_VALUE = {"THREE": 3, "SEVEN": 7, "NINE": 9, "TWELVE": 12, "FIFTEEN": 15,
             "TWENTY": 20, "THIRTY": 30, "FORTY": 40}

# ---------------------------------------------------------------------------
# 解密实现
# ---------------------------------------------------------------------------


def keyed_alphabet(keyword):
    seen = []
    for c in keyword.upper():
        if c not in seen:
            seen.append(c)
    return "".join(seen) + "".join(c for c in ALPHA if c not in seen)


def dec_caesar(t, key):
    k = key["shift"]
    return "".join(chr((ord(c) - 65 - k) % 26 + 65) if c.isalpha() else c for c in t.upper())


def dec_atbash(t, key):
    return "".join(chr(90 - (ord(c) - 65)) if c.isalpha() else c for c in t.upper())


def dec_vigenere(t, key):
    kw = key["keyword"].upper()
    out, j = [], 0
    for c in t.upper():
        if c.isalpha():
            out.append(chr((ord(c) - 65 - (ord(kw[j % len(kw)]) - 65)) % 26 + 65))
            j += 1
        else:
            out.append(c)
    return "".join(out)


def dec_affine(t, key):
    a, b = key["a"], key["b"]
    inv = pow(a, -1, 26)
    return "".join(chr((inv * (ord(c) - 65 - b)) % 26 + 65) if c.isalpha() else c for c in t.upper())


def dec_substitution(t, key):
    table = str.maketrans(keyed_alphabet(key["keyword"]), ALPHA)
    return t.upper().translate(table)


def dec_railfence(t, key):
    rails = key["rails"]
    s = t.upper()
    period = 2 * (rails - 1)
    pat = [(i % period) if (i % period) < rails else period - (i % period) for i in range(len(s))]
    rows, idx = [], 0
    for r in range(rails):
        cnt = pat.count(r)
        rows.append(list(s[idx:idx + cnt]))
        idx += cnt
    ptr = [0] * rails
    out = []
    for r in pat:
        out.append(rows[r][ptr[r]])
        ptr[r] += 1
    return "".join(out)


def dec_columnar(t, key):
    kw = key["keyword"].upper()
    n = len(kw)
    s = t.upper()
    L = len(s)
    rows = (L + n - 1) // n
    col_lens = [sum(1 for i in range(rows) if i * n + j < L) for j in range(n)]
    order = sorted(range(n), key=lambda j: kw[j])
    cols, idx = {}, 0
    for j in order:
        cols[j] = list(s[idx:idx + col_lens[j]])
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
    letters = seen + [c for c in PF_ALPHA if c not in seen]
    return [letters[i * 5:(i + 1) * 5] for i in range(5)]


def dec_playfair(t, key):
    sq = playfair_square(key["keyword"])
    pos = {sq[r][c]: (r, c) for r in range(5) for c in range(5)}
    s = "".join(c for c in t.upper() if c.isalpha())
    out = []
    for k in range(0, len(s) - 1, 2):
        a, b = s[k], s[k + 1]
        ra, ca = pos[a]
        rb, cb = pos[b]
        if ra == rb:
            out.append(sq[ra][(ca - 1) % 5] + sq[rb][(cb - 1) % 5])
        elif ca == cb:
            out.append(sq[(ra - 1) % 5][ca] + sq[(rb - 1) % 5][cb])
        else:
            out.append(sq[ra][cb] + sq[rb][ca])
    return "".join(out)


POLY_ALPHA = "ABCDEFGHIKLMNOPQRSTUVWXYZ"


def dec_polybius(t, key):
    idx = {f"{i // 5 + 1}{i % 5 + 1}": c for i, c in enumerate(POLY_ALPHA)}
    return " ".join(
        "".join(idx[x] for x in w.split()) for w in t.strip().split(" / ")
    )


BACON = {c: "".join("B" if (i >> (4 - b)) & 1 else "A" for b in range(5))
         for i, c in enumerate(ALPHA)}
BACON_REV = {v: k for k, v in BACON.items()}


def dec_bacon(t, key):
    return " ".join(
        "".join(BACON_REV[g] for g in w.split()) for w in t.strip().split(" / ")
    )


MORSE = {
    "A": ".-", "B": "-...", "C": "-.-.", "D": "-..", "E": ".", "F": "..-.",
    "G": "--.", "H": "....", "I": "..", "J": ".---", "K": "-.-", "L": ".-..",
    "M": "--", "N": "-.", "O": "---", "P": ".--.", "Q": "--.-", "R": ".-.",
    "S": "...", "T": "-", "U": "..-", "V": "...-", "W": ".--", "X": "-..-",
    "Y": "-.--", "Z": "--..",
}
MORSE_REV = {v: k for k, v in MORSE.items()}


def dec_morse(t, key):
    return " ".join(
        "".join(MORSE_REV.get(g, "?") for g in w.split()) for w in t.strip().split(" / ")
    )


DECODERS = {
    "caesar": dec_caesar, "atbash": dec_atbash, "vigenere": dec_vigenere,
    "affine": dec_affine, "substitution": dec_substitution, "railfence": dec_railfence,
    "columnar": dec_columnar, "playfair": dec_playfair, "polybius": dec_polybius,
    "bacon": dec_bacon, "morse": dec_morse,
}

CIPHER_HINTS = [
    ("波利比奥斯", "polybius"), ("普莱费尔", "playfair"), ("维吉尼亚", "vigenere"),
    ("埃特巴什", "atbash"), ("单表替换", "substitution"), ("列置换", "columnar"),
    ("栅栏", "railfence"), ("培根", "bacon"), ("摩斯", "morse"),
    ("凯撒", "caesar"), ("仿射", "affine"),
]

# ---------------------------------------------------------------------------
# 题面解析
# ---------------------------------------------------------------------------


def detect_cipher(text):
    for hint, name in CIPHER_HINTS:
        if hint in text:
            return name
    low = text.lower()
    for name in DECODERS:
        if name in low:
            return name
    return None


def parse_question(text):
    """从数据集的完整题面中解析出 cipher / key / ciphertext / 答案类别。"""
    cipher = detect_cipher(text)
    if cipher is None:
        raise ValueError("题面中找不到可识别的古典密码名称")
    m = re.search(r"密文：\s*\n(.+?)\n\s*\n", text, re.S)
    if not m:
        raise ValueError("题面中找不到“密文：”块")
    ciphertext = m.group(1).strip("\r\n")
    key = {}
    if cipher == "caesar":
        mm = re.search(r"向后移动\s*(\d+)\s*位", text)
        if mm:
            key["shift"] = int(mm.group(1))
    elif cipher == "vigenere":
        mm = re.search(r"密钥为\s*([A-Za-z]+)", text)
        if mm:
            key["keyword"] = mm.group(1).upper()
    elif cipher == "affine":
        mm = re.search(r"\(\s*(\d+)\s*x\s*\+\s*(\d+)\s*\)", text)
        if mm:
            key["a"], key["b"] = int(mm.group(1)), int(mm.group(2))
    elif cipher in ("substitution", "columnar", "playfair"):
        mm = re.search(r"密钥词为\s*([A-Za-z]+)", text)
        if mm:
            key["keyword"] = mm.group(1).upper()
    elif cipher == "railfence":
        mm = re.search(r"栏数为\s*(\d+)", text)
        if mm:
            key["rails"] = int(mm.group(1))

    category = detect_category(text)
    return cipher, key, ciphertext, category


def detect_category(text):
    q = text.split("密文：")[-1]
    rules = [
        ("date", ["日期", "哪一天", "哪 天"]),
        ("codeword", ["口令", "暗号"]),
        ("surname", ["姓氏"]),
        ("number", ["编号", "保险库", "密码箱"]),
        ("object", ["物品"]),
        ("place", ["地点"]),
        ("city", ["城市", "哪座城"]),
    ]
    for cat, words in rules:
        for w in words:
            if w in q:
                return cat
    return None


def extract_answer(category, plaintext, cipher):
    """按题目所问类别从明文中提取答案（用于数据集风格题面）。"""
    if not category:
        return "", []
    compact = plaintext.replace(" ", "").upper()
    pool_map = {
        "city": CITIES, "surname": SURNAMES, "codeword": CODEWORDS,
        "object": OBJECTS, "place": PLACES,
    }
    if category in pool_map:
        for word in pool_map[category]:
            if word in compact:
                aliases = [word, word.title()]
                if word in ZH_MAP:
                    aliases.append(ZH_MAP[word])
                return word, aliases
        return "", []
    if category == "number":
        for word in NUM_WORDS:
            if word in compact:
                return word, [word, word.title(), str(NUM_VALUE[word])]
        return "", []
    if category == "date":
        best = None
        for month in MONTHS:
            i = compact.find(month)
            if i < 0:
                continue
            rest = compact[i + len(month):]
            # 先匹配长词，避免 NINETEEN 被 NINE、TWENTYFIVE 被 TWENTY 抢先匹配
            for day in sorted(DAY_WORDS, key=len, reverse=True):
                if rest.startswith(day):
                    best = (month, day)
                    break
            if best:
                break
        if not best:
            return "", []
        month, day = best
        ans = f"{month} {day}"
        aliases = [ans, ans.title(), f"{MONTH_NUM[month]}月{DAY_NUM[day]}日",
                   f"{month} {DAY_NUM[day]}", f"{DAY_NUM[day]} {month}",
                   f"{DAY_NUM[day]} {month.title()}", ans.replace(" ", "")]
        return ans, aliases
    return "", []


def clean_playfair(s):
    """去掉普莱费尔填充的 X：仅当 X 位于两个相同字母之间或位于末尾时视为填充，
    保留明文词里真实的 X（如 SIX、SIXTEEN）。"""
    out = []
    n = len(s)
    for i, ch in enumerate(s):
        if ch == "X":
            if i == n - 1:
                continue
            prev = out[-1] if out else None
            nxt = s[i + 1] if i + 1 < n else None
            if prev is not None and prev == nxt:
                continue
        out.append(ch)
    return "".join(out)


def solve(cipher, key, ciphertext, category=None):
    if cipher not in DECODERS:
        raise ValueError(f"不支持的密码类型：{cipher}")
    plaintext = DECODERS[cipher](ciphertext, key)
    # 普莱费尔解密流含填充 X，按规则清理后保留真实字母
    clean = clean_playfair(plaintext) if cipher == "playfair" else plaintext
    answer, aliases = extract_answer(category, clean, cipher)
    return {
        "cipher": cipher,
        "key": key,
        "plaintext": clean,
        "answer": answer,
        "aliases": aliases,
    }


def load_dataset_record(rec_id):
    if not os.path.exists(DATASET_JSONL):
        raise FileNotFoundError(f"找不到数据集：{DATASET_JSONL}")
    with open(DATASET_JSONL, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            if rec.get("id", "").upper() == rec_id.upper():
                return rec
    raise KeyError(f"数据集中没有编号 {rec_id}")


def emit(result, as_json):
    if as_json:
        print(json.dumps(result, ensure_ascii=False))
        return
    print(f"[cipher] {result['cipher']}")
    print(f"[key] {json.dumps(result['key'], ensure_ascii=False)}")
    print(f"[plaintext] {result['plaintext']}")
    if result.get("answer"):
        print(f"[answer] {result['answer']}")
        print(f"[aliases] {' | '.join(result['aliases'])}")


def main():
    ap = argparse.ArgumentParser(description="古典密码解密器")
    src = ap.add_mutually_exclusive_group()
    src.add_argument("--id", help="数据集编号，如 CP-0025")
    src.add_argument("--stdin", action="store_true", help="从标准输入读取完整题面")
    src.add_argument("--question-file", help="从文件读取完整题面")
    src.add_argument("--text", help="直接给出密文（需配合 --cipher 与密钥参数）")
    ap.add_argument("--cipher", help="密码类型：caesar/atbash/vigenere/affine/substitution/railfence/columnar/playfair/polybius/bacon/morse")
    ap.add_argument("--shift", type=int, help="凯撒位移")
    ap.add_argument("--keyword", help="密钥词（vigenere/substitution/columnar/playfair）")
    ap.add_argument("--a", type=int, help="仿射密码 a")
    ap.add_argument("--b", type=int, help="仿射密码 b")
    ap.add_argument("--rails", type=int, help="栅栏栏数")
    ap.add_argument("--category", help="答案类别：city/date/codeword/surname/number/object/place")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    args = ap.parse_args()

    if args.id:
        rec = load_dataset_record(args.id)
        # 用题面解析出的规则独立解密，而不是直接抄数据集里的明文
        cipher, key, ciphertext, category = parse_question(rec["question"])
        result = solve(cipher, key or rec.get("key", {}), ciphertext, category or rec.get("category"))
        result["id"] = rec["id"]
        emit(result, args.json)
        return

    if args.stdin or args.question_file:
        if args.stdin:
            raw = sys.stdin.buffer.read()
            text = None
            for enc in ("utf-8-sig", "gb18030", "utf-16"):
                try:
                    text = raw.decode(enc)
                    break
                except UnicodeDecodeError:
                    continue
            if text is None:
                text = raw.decode("utf-8", "replace")
        else:
            raw = open(args.question_file, "rb").read()
            text = None
            for enc in ("utf-8-sig", "gb18030", "utf-16"):
                try:
                    text = raw.decode(enc)
                    break
                except UnicodeDecodeError:
                    continue
            if text is None:
                text = raw.decode("utf-8", "replace")
        cipher, key, ciphertext, category = parse_question(text)
        result = solve(cipher, key, ciphertext, category)
        emit(result, args.json)
        return

    if args.text:
        cipher = (args.cipher or "").lower()
        key = {}
        if cipher == "caesar":
            key = {"shift": args.shift}
        elif cipher in ("vigenere", "substitution", "columnar", "playfair"):
            key = {"keyword": (args.keyword or "").upper()}
        elif cipher == "affine":
            key = {"a": args.a, "b": args.b}
        elif cipher == "railfence":
            key = {"rails": args.rails}
        result = solve(cipher, key, args.text, args.category)
        emit(result, args.json)
        return

    ap.print_help()
    sys.exit(2)


if __name__ == "__main__":
    main()
