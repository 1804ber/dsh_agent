# 古典密码密文 + 问题 + 答案数据集

由脚本自动合成的古典密码问答数据集，共 **160 条**，覆盖 **11 种古典密码**、**7 类答案**、3 个难度档。
每条样本都经过独立解密脚本校验：只读题面中的密文与密钥即可解出答案，且答案唯一。

## 文件说明

| 文件 | 说明 |
| --- | --- |
| `data/classical_cipher_dataset.jsonl` | 主数据，每行一条 JSON（160 行） |
| `data/classical_cipher_dataset.json` | 同一批数据的数组形式，带 `meta` 统计字段 |
| `data/classical_cipher_dataset.csv` | 表格版（UTF-8 with BOM，可直接用 Excel 打开） |
| `data/preview.md` | 每种密码各 1 条的题面 + 明文 + 答案预览 |
| `generate_dataset.py` | 生成脚本（含 11 种密码的加解密实现与生成时自检） |
| `verify_dataset.py` | 独立校验脚本（从题面密文重新解密并核对答案、去重） |
| `solve_cipher.py` | 解密器：支持 `--id CP-xxxx`、`--question-file`、`--stdin`、`--cipher ... --text ...`，输出明文与答案，可加 `--json` |

## 记录字段

| 字段 | 说明 |
| --- | --- |
| `id` | 样本编号 `CP-0001` ~ `CP-0160` |
| `cipher` / `cipher_zh` | 密码英文名 / 中文名 |
| `difficulty` | `easy` / `medium` / `hard` |
| `category` | 答案类别：`city` `date` `codeword` `surname` `number` `object` `place` |
| `key` | 该题密钥（凯撒位移、维吉尼亚/替换/列置换/普莱费尔密钥词、仿射 a/b、栅栏栏数等） |
| `plaintext` | 加密前的英文原文（A–Z 与空格） |
| `ciphertext` | 密文 |
| `question` | 自包含的中文题面：加密规则与密钥 + 密文 + 提问 + 作答格式 |
| `answer` | 标准答案（大写英文；日期为 `MONTH DAY`） |
| `answer_aliases` | 可接受别名：原形、首字母大写、中文译名、日期数字写法、数词阿拉伯数字等 |
| `ciphertext_len` / `plaintext_len` | 密文 / 明文长度 |
| `decrypt_note` | 解密结果形态说明（普莱费尔为连续字母并含填充 X，其余保留空格） |

## 分布

| 密码 | 条数 | 难度 |
| --- | --- | --- |
| 凯撒密码 `caesar` | 18 | easy |
| 埃特巴什码 `atbash` | 12 | easy |
| 维吉尼亚密码 `vigenere` | 18 | medium |
| 仿射密码 `affine` | 14 | medium |
| 单表替换密码 `substitution` | 16 | medium |
| 栅栏密码 `railfence` | 14 | medium |
| 列置换密码 `columnar` | 14 | medium |
| 普莱费尔密码 `playfair` | 16 | hard |
| 波利比奥斯方阵 `polybius` | 12 | easy |
| 培根密码 `bacon` | 12 | easy |
| 摩斯电码 `morse` | 14 | easy |

- 难度：easy 68 / medium 76 / hard 16
- 答案类别：city 33 / codeword 22 / number 22 / object 21 / place 21 / date 21 / surname 20
- 密文平均长度 101.2 字符；160 条密文、160 条明文全部互不相同；答案明文不会出现在密文中

## 各密码的约定（已写入每条题面）

- **凯撒**：字母后移 `shift` 位（A=0），空格不变。
- **埃特巴什**：A↔Z、B↔Y…，空格不变。
- **维吉尼亚**：密钥词循环移位，仅字母参与，空格不占密钥位。
- **仿射**：`E(x) = (a·x + b) mod 26`，`a` 与 26 互素。
- **单表替换**：密钥词去重放最前 + 其余字母按 A–Z 补齐，得到 26 位密文字母表，按位替换。
- **栅栏**：Z 字形，栏数 2–5，**空格作为普通字符参与排布**。
- **列置换**：密钥词长度 5–7（字母互不重复），按行写入方阵，**空格作为普通字符参与**，按密钥词字母序读列。
- **普莱费尔**：5×5 方阵（I/J 合并），加密前去掉空格，重复字母间与末尾补 X；解密为连续字母，答案与原文均不含字母 X。
- **波利比奥斯**：5×5 方阵（I/J 合并，A=11…），坐标两位数字，字母空格分隔、单词 `/` 分隔。
- **培根**：26 字母版（A=AAAAA、B=AAAAB…），字母空格分隔、单词 `/` 分隔。
- **摩斯电码**：字母空格分隔、单词 `/` 分隔。

所有实体词库均避开字母 J 与 X，保证普莱费尔/波利比奥斯解密后答案词完整可读；普莱费尔样本额外避开了含连续重复字母的实体词。

## 题面示例

```
情报员截获了一段英文密文。
采用凯撒密码，加密规则为每个字母向后移动 3 位（即 A→D、B→E），空格保持不变。
密文：
SOHDVH VHQG WKH OHWWHU WR EDUQHV LQ QDLUREL EHIRUH PDUFK ILYH

解密后，请找出文中出现的城市名。 请只给出解密文本中的英文城市名。
```

答案：`NAIROBI`（别名 `NAIROBI / Nairobi / 内罗毕`），明文：`PLEASE SEND THE LETTER TO BARNES IN NAIROBI BEFORE MARCH FIVE`。

## 校验结果

```
total: 160
errors: []
unique_ciphertext: 160
unique_plaintext: 160
by_difficulty: easy 68 / medium 76 / hard 16
```

## 解密器用法（`solve_cipher.py`）

```powershell
py solve_cipher.py --id CP-0025
py solve_cipher.py --question-file question.txt --json      # 完整题面（数据集风格）
Get-Content question.txt -Raw | py solve_cipher.py --stdin  # 注意 PS 5.1 管道中文可能乱码，优先用 --question-file
py solve_cipher.py --cipher caesar --shift 3 --text "SOHDVH VHQG ..."
py solve_cipher.py --cipher vigenere --keyword LEMON --text "..."
py solve_cipher.py --cipher playfair --keyword PLAYFAIR --text "..."
```

- `--question-file` / `--id` 会自动从题面识别密码类型、解析密钥与答案类别，输出 `plaintext` 与 `answer`（含别名）。
- `--stdin` 优先按 UTF-8 解码，失败回退 GB18030；`--question-file` 兼容 UTF-8 BOM。
- 普莱费尔只清理填充 X（位于相同字母之间或末尾的 X），保留明文里真实的 X（如 `SIX`、`SIXTEEN`）。
- 日期答案按长词优先匹配（`NINETEEN` 不会被 `NINE` 抢占、`TWENTYFIVE` 不会被 `TWENTY` 抢占）。

## 重新生成

```powershell
cd C:\Users\chen\WorkBuddy\2026-12-24-21-13-02\classical-cipher-dataset
python generate_dataset.py   # 固定随机种子 20261225，可复现
python verify_dataset.py     # 独立解密校验，退出码 0 表示全部通过
```
