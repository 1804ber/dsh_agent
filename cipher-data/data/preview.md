# 古典密码数据集样例（每种密码 1 条）

## CP-0001 · 波利比奥斯方阵（polybius，easy，答案类别：city）

```
情报员截获了一段英文密文。
采用波利比奥斯方阵（Polybius），5×5 方阵按行填入 A–Z（I/J 合并，共 25 个字母：A=11、B=12、C=13、D=14、E=15、F=21、……），每个字母用行列坐标两位数字表示，字母之间用空格分隔，单词之间用 / 分隔。
密文：
11 22 15 33 44 / 32 15 42 13 15 42 / 52 24 31 31 / 11 42 42 24 51 15 / 24 33 / 13 11 24 42 34 / 34 33 / 34 13 44 34 12 15 42 / 33 24 33 15 44 15 15 33 / 52 24 44 23 / 13 34 14 15 / 52 34 42 14 / 13 42 24 32 43 34 33

根据解密后的情报，接头城市是哪里？ 请只给出解密文本中的英文城市名。
```

- 明文：`AGENT MERCER WILL ARRIVE IN CAIRO ON OCTOBER NINETEEN WITH CODE WORD CRIMSON`
- 答案：**CAIRO**（别名：CAIRO, Cairo, 开罗）
- 密钥：`{}`

## CP-0002 · 单表替换密码（substitution，medium，答案类别：codeword）

```
请解读下面这段英文密文。
采用单表替换密码，密钥词为 FOREST：将密钥词去重后放在最前，再把未出现的字母按 A–Z 顺序补在后面，得到 26 位密文字母表（与正常字母表按位置一一对应），空格保持不变。
密文：
QBS WKNE MUFNQZ IUPQ OS UPSE TKN QBS JKVSIOSN SCABQ ENKL CJ VCSJJF

根据解密内容，接头暗号是哪个词？ 请只给出该英文口令词。
```

- 明文：`THE WORD QUARTZ MUST BE USED FOR THE NOVEMBER EIGHT DROP IN VIENNA`
- 答案：**QUARTZ**（别名：QUARTZ, Quartz, 石英）
- 密钥：`{"keyword": "FOREST"}`

## CP-0003 · 维吉尼亚密码（vigenere，medium，答案类别：object）

```
请解读下面这段英文密文。
采用维吉尼亚密码，密钥为 LANTERN；仅对字母按 A=0 循环移位加密，密钥字母依次循环使用，空格不参与移位。
密文：
AAYFII OZUTAX R ELRR KMET TN ZTHIVO OA TYXHDT GAMIGPEA

解密文本中出现的物品名称是什么？ 请只给出该英文物品名称。
```

- 明文：`PALMER BOUGHT A RARE RING IN MADRID ON AUGUST THIRTEEN`
- 答案：**RING**（别名：RING, Ring, 戒指）
- 密钥：`{"keyword": "LANTERN"}`

## CP-0004 · 仿射密码（affine，medium，答案类别：number）

```
下面是一段被加密的英文情报。
采用仿射密码，加密公式为 E(x) = (9x + 7) mod 26，其中 x 为明文字母序号（A=0），空格保持不变。
密文：
OHFCW ABAWRRU BU VFBWD DMRUN XBWS WSR XDEI ZDQHCW

根据解密内容，保险库的编号是什么？ 请给出英文数词（也可写阿拉伯数字）。
```

- 明文：`VAULT FIFTEEN IN QUITO OPENS WITH THE WORD COBALT`
- 答案：**FIFTEEN**（别名：FIFTEEN, Fifteen, 15）
- 密钥：`{"a": 9, "b": 7}`

## CP-0005 · 摩斯电码（morse，easy，答案类别：place）

```
请解读下面这段英文密文。
采用摩斯电码，字母之间用空格分隔，单词之间用 / 分隔（. 表示点，- 表示划）。
密文：
- .... . / --. ..- .. - .- .-. / .. ... / ... - --- .-. . -.. / .. -. / - .... . / -.-. .- ... - .-.. . / -... . .... .. -. -.. / - .... . / -. --- .-. - .... / --. .- - . / .. -. / -... .-. ..- ... ... . .-.. ...

根据解密内容，目标地点是哪个地方？ 请只给出该英文地点名称。
```

- 明文：`THE GUITAR IS STORED IN THE CASTLE BEHIND THE NORTH GATE IN BRUSSELS`
- 答案：**CASTLE**（别名：CASTLE, Castle, 城堡）
- 密钥：`{}`

## CP-0006 · 栅栏密码（railfence，medium，答案类别：city）

```
请解读下面这段英文密文。
采用栅栏密码（Z 字形），栏数为 5，空格作为普通字符参与排布。
密文：
AL I  WEIGOALA NOOET ID PLENNLRE TNNWYTOW GN  IRVQI UETHCODRMTWIUJN RI

解密后，请找出文中出现的城市名。 请只给出解密文本中的英文城市名。
```

- 明文：`AGENT NOLAN WILL ARRIVE IN QUITO ON JUNE TWENTY WITH CODE WORD PILGRIM`
- 答案：**QUITO**（别名：QUITO, Quito, 基多）
- 密钥：`{"rails": 5}`

## CP-0009 · 列置换密码（columnar，medium，答案类别：city）

```
情报员截获了一段英文密文。
采用列置换密码，密钥词为 CHIRP：将文本（空格作为普通字符）按行写入 5 列的方阵，再按密钥词字母的字母顺序依次从上到下读出各列，按此顺序拼接得到密文。
密文：
TEGLEC T A L CHE   ETOIRAEOKETWTP HWNSTVCMNLKAT RWWENO IIALAEE A EL

解密后，请找出文中出现的城市名。 请只给出解密文本中的英文城市名。
```

- 明文：`THE MEETING WILL TAKE PLACE AT THE TOWER IN WARSAW AT ELEVEN OCLOCK`
- 答案：**WARSAW**（别名：WARSAW, Warsaw, 华沙）
- 密钥：`{"keyword": "CHIRP"}`

## CP-0010 · 普莱费尔密码（playfair，hard，答案类别：date）

```
情报员截获了一段英文密文。
采用普莱费尔密码（Playfair），密钥词为 PLAYFAIR：用密钥词构造 5×5 方阵（I/J 合并，密钥词去重后按字母序补足其余字母），加密前去掉空格，按双字母规则（同行右移、同列下移、异行异列取对角）加密，相同字母成对时中间及末尾不足时补 X。解密结果为连续字母（无空格）。
密文：
QMNEOTINDSRNQPSZQMGUBPIZDSEUUVBRBKIHEROTQOHFBDMARUKU

密文解密后，提到的具体日期（月与日）是哪天？ 请按“月份 日期”的英文写法给出答案（例如 MARCH SEVEN）。
```

- 明文：`THE INSPECTION AT THE VIADUCT IN ZURICH BEGINS ON MARCH FIVE`
- 答案：**MARCH FIVE**（别名：MARCH FIVE, March Five, 3月5日, MARCH 5, 5 MARCH, 5 March, MARCHFIVE）
- 密钥：`{"keyword": "PLAYFAIR"}`

## CP-0015 · 埃特巴什码（atbash，easy，答案类别：surname）

```
情报员截获了一段英文密文。
采用埃特巴什码（Atbash），即 A↔Z、B↔Y、C↔X，依此类推，空格保持不变。
密文：
SZBVH DROO TFZIW GSV XZNVIZ FMGRO GSV MLEVNYVI VRTSGVVM WVZWORMV

解密后，文中提到的人物姓氏是什么？ 请只给出解密文本中的英文姓氏。
```

- 明文：`HAYES WILL GUARD THE CAMERA UNTIL THE NOVEMBER EIGHTEEN DEADLINE`
- 答案：**HAYES**（别名：HAYES, Hayes, 海斯）
- 密钥：`{}`

## CP-0020 · 培根密码（bacon，easy，答案类别：surname）

```
情报员截获了一段英文密文。
采用培根密码（Bacon，26 字母版本），每个字母对应 5 个 A/B 符号（A=AAAAA、B=AAAAB、C=AAABA、……按二进制顺序排列），字母之间用空格分隔，单词之间用 / 分隔。
密文：
BABBA AAAAA BAAAB AAABB AABAA ABBAB / BABBA ABAAA ABABB ABABB / AABBA BABAA AAAAA BAAAB AAABB / BAABB AABBB AABAA / BAAAB ABAAA ABBAB AABBA / BABAA ABBAB BAABB ABAAA ABABB / BAABB AABBB AABAA / AAABB AABAA AAABA AABAA ABBAA AAAAB AABAA BAAAB / BAABA AABAA BABAB AABAA ABBAB / AAABB AABAA AAAAA AAABB ABABB ABAAA ABBAB AABAA

根据解密内容，负责人的姓氏是？ 请只给出解密文本中的英文姓氏。
```

- 明文：`WARDEN WILL GUARD THE RING UNTIL THE DECEMBER SEVEN DEADLINE`
- 答案：**WARDEN**（别名：WARDEN, Warden, 沃登）
- 密钥：`{}`

## CP-0025 · 凯撒密码（caesar，easy，答案类别：city）

```
情报员截获了一段英文密文。
采用凯撒密码，加密规则为每个字母向后移动 3 位（即 A→D、B→E），空格保持不变。
密文：
SOHDVH VHQG WKH OHWWHU WR EDUQHV LQ QDLUREL EHIRUH PDUFK ILYH

解密后，请找出文中出现的城市名。 请只给出解密文本中的英文城市名。
```

- 明文：`PLEASE SEND THE LETTER TO BARNES IN NAIROBI BEFORE MARCH FIVE`
- 答案：**NAIROBI**（别名：NAIROBI, Nairobi, 内罗毕）
- 密钥：`{"shift": 3}`
