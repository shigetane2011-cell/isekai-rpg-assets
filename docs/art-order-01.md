# 絵の発注書 第1便（10枚・納品済み）

10枚とも受け取り、取り込んだ（2026-12-28）。

今の12枚はすべて剣と魔法の世界の絵なので、世界ガチャで増えた「現代」「物語の中」「行き来する世界」の場面を補う。

## 10枚に共通の条件

- **大きさ**：横長、1920×1200以上（16:10）。JPEGかPNG。
- **構図**：画面の上では、横に細長い帯（およそ 3.7:1）に切り抜いて使う。主役は**中央の高さ3分の1**に収め、上下が切れても成り立つようにする。左下には題字が載るので、暗めで細かい物を置かない。
- **画風**：今の12枚にそろえる。写実寄りの厚塗りの幻想画、映画のような光、深い影、細かい描き込み。
- **入れないもの**：文字・看板の字・ロゴ・透かし、実在の企業や商品、既存作品の人物や衣装。人物は後ろ姿か遠景にする（どのキャラクターで遊んでも合うように）。
- **ファイル名**：下の表のとおり。リポジトリの直下に置く。

共通の指示文（各絵の指示文の後ろに付ける）：

> highly detailed painterly fantasy illustration, cinematic lighting, deep shadows, rich atmosphere, wide establishing shot, main subject centered vertically in the middle third, lower left area dark and uncluttered, figures seen from behind or far away, no text, no signage letters, no logo, no watermark, 16:10

## 10枚の一覧

| # | ファイル名 | 何の絵か | 使う場所 |
|---|---|---|---|
| 1 | `tokyo.jpg` | 雨上がりの夕暮れ、大都市の交差点と高層ビル | 「令和の東京」の表紙、ガチャの型「異世界から現代へ」 |
| 2 | `shopping_street.jpg` | 地方の町の古い商店街、夕日と長い影 | 地方の町の場面 |
| 3 | `school.jpg` | 放課後の学校の廊下と教室、窓からの西日 | 学園の場面 |
| 4 | `platform.jpg` | 終電間際の駅のホーム、線路の先に不思議な光 | 転生のきっかけの場面、転生の型「転移」 |
| 5 | `dungeon_gate.jpg` | 街の広場の地面が裂けて現れた、巨大な迷宮の入口 | ガチャの型「現代にダンジョンが出現」、迷宮の前の場面 |
| 6 | `explorer_hall.jpg` | 探索者が集まる受付の大広間、駅の改札のような門 | 探索の拠点の場面 |
| 7 | `awakening.jpg` | 暗い迷宮の底で、力に目覚めて光をまとう人の後ろ姿 | 転生の型「覚醒者」 |
| 8 | `closet_door.jpg` | 普通の部屋の押し入れの奥に広がる、異世界の草原 | ガチャの型「現代と異世界を行き来する」 |
| 9 | `ballroom.jpg` | 開いた本の中から立ち上がる、舞踏会の大広間 | ガチャの型「ゲームや物語の中の世界」 |
| 10 | `steam_city.jpg` | 歯車と蒸気の都市、煤けた空を飛ぶ飛行船 | 蒸気機関時代の場面 |

## 1枚ごとの指示文

1. `a vast modern Japanese-style metropolis crossing just after rain at dusk, towering glass buildings, wet asphalt reflecting lights, a crowd with umbrellas seen from behind, one faint magical light high between the towers`
2. `an old small-town covered shopping street in the Japanese countryside at sunset, shuttered shops, long warm shadows, a bicycle, mountains at the end of the street, blank shop signs`
3. `an empty Japanese high school corridor and open classroom after school, golden western sunlight through tall windows, floating dust, one student silhouette far away at the end of the corridor`
4. `a deserted train station platform late at night, the last train gone, one tired office worker seen from behind, a mysterious blue-white light opening far down the tracks`
5. `the entrance of a colossal ancient dungeon torn open in the middle of a modern city plaza, broken asphalt, stone stairs descending into blue darkness, barricades and rescue lights around it, tiny people for scale`
6. `a grand modern hall where dungeon explorers gather, high ceiling, gates like station ticket barriers leading to a glowing stone arch, people carrying packs and mixed modern and medieval gear, seen from behind`
7. `deep in a dark modern dungeon, a person in everyday modern clothes seen from behind, awakening to power, swirling luminous blue and gold energy around raised hands, rubble floating`
8. `an ordinary small Japanese bedroom at night, the sliding closet doors open onto a bright grassland of another world with a distant castle, wind blowing petals into the room`
9. `an enormous open book on a desk, a glittering royal ballroom with chandeliers and dancing nobles rising out of its pages, magical paper fragments drifting, seen from a slight distance`
10. `a sprawling steam-powered city of brass gears, chimneys and iron bridges under a sooty amber sky, airships drifting between towers, gas lamps, crowds far below`

## 届いた後にすること

1. 画像をリポジトリの直下に置く。
2. `data/backgrounds.json` に `{ "id": "tokyo", "file": "tokyo.jpg", "label": "現代の大都市" }` のように足す。
3. `python3 tools/make-images.py` で、画面用と札用を作る。
4. `app/art.mjs` の割り当て（転生の型、ガチャの型）と切り抜き位置（`FOCUS`）、`worlds/index.json` の `cover` を差し替える。

## 第2便の候補

雪に閉ざされた町、港と船、水没した都市、地下水路、大図書館、酒場の中、牢獄、空に浮かぶ島、霧の墓地、夜明けの山道。世界ガチャの「主要脅威」（終わらない冬、大洪水など）と、シナリオでよく使う室内の場面を補う。
