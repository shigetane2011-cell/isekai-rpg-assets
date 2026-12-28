# 絵の発注書 第3便（10枚・納品済み）画面の背景

10枚とも受け取り、取り込んだ（2026-12-28。1586×992）。割り当ては `app/art.mjs` の `PAGE_ART`。

絵を画面の上の帯だけでなく、**画面全体の背景**として敷く作りに変えた。第3便は、画面そのものの雰囲気を作る背景である。場所の背景の選択肢には出ない（`data/backgrounds.json` の `"scene": false`）。

## 10枚に共通の条件

- **大きさ**：横長 16:10、できれば2560×1600（最低1920×1200）。JPEGかPNG。
- **構図**：見どころは**上から3〜4割の高さ、中央より右寄り**に置く。左上の3分の1は題字が載るので暗めに空ける。中央から下は記入欄の紙で隠れるので静かでよい。**左右の端は常に見える**ので、端まで描き込む。
- **明るさ**：全体に暗め。明るいのは見どころの光だけにする。
- **画風**：今までの絵にそろえる。写実寄りの厚塗りの幻想画、映画のような光、深い影。
- **入れないもの**：読める文字・ロゴ・透かし、実在の企業や商品、既存作品の人物や衣装。人物は入れないか、遠景の後ろ姿だけ。
- **ファイル名**：下の表のとおり。

## 10枚の一覧

| # | ファイル名 | 何の絵か | 使う場所 |
|---|---|---|---|
| 1 | `bg_world.jpg` | 地図職人の工房。机の上に、小さな大陸が浮かんでいる | ワールド工房 |
| 2 | `bg_create.jpg` | 世界と世界の間にある受付の広間。奥に星空の門 | 転生者登録票 |
| 3 | `bg_create_modern.jpg` | 夜の高層ビルの屋上。空に開いた光の門 | 現代の世界の登録票 |
| 4 | `bg_scenario.jpg` | 語り部の書斎。蝋燭、駒、賽、積まれた本 | シナリオ工房 |
| 5 | `bg_lobby.jpg` | 夕暮れの冒険者の酒場。暖炉と依頼の掲示板 | 冒険を選ぶ画面 |
| 6 | `bg_lobby_modern.jpg` | 雨の夜の古い喫茶店。窓の外に街の灯 | 現代の世界の、冒険を選ぶ画面 |
| 7 | `bg_fate.jpg` | 巨大な星の歯車と天球儀が回る、運命の間 | 世界ガチャ・転生ガチャ |
| 8 | `bg_ending.jpg` | 旅の終わりの丘。雲海から昇る朝日 | 結末 |
| 9 | `bg_down.jpg` | 暗い水の底から見上げる、遠い光 | 力尽きたとき |
| 10 | `bg_road.jpg` | 霧の中へ続く道と、低く光る星 | 合う絵がない場面すべて |

## 指示文

各文の後ろに、共通の指示文を付ける。

> highly detailed painterly fantasy illustration, wide environment background, cinematic lighting, deep shadows, overall dark and moody, focal point in the upper right third, upper left area dark and uncluttered, calm lower center, rich detail along the left and right edges, no text, no readable letters, no logo, no watermark, 16:10

1. `a cartographer's workshop at night, a miniature glowing continent with tiny mountains and seas floating above a huge desk, rolled maps, brass compasses and globes on shelves along both sides, warm lamp and cool blue glow`
2. `a grand reception hall between worlds, tall dark stone pillars on both sides, an enormous arched gate filled with stars in the distance, a lone empty lectern with a quill, soft blue starlight on the floor`
3. `a rooftop of a modern skyscraper at night, a circular gate of pale blue light opening in the clouds, city lights far below, antennas and railings along both edges, wet concrete reflecting the glow`
4. `a storyteller's candlelit study, tall bookshelves on both sides, carved wooden figurines and plain dice on a table, an open blank book with faint light rising from its pages, dust in the air`
5. `a cozy adventurers' tavern at dusk, a large stone fireplace burning, a wooden board with blank pinned papers, hanging lanterns, barrels and wooden beams on both sides, empty tables`
6. `an old Japanese coffee shop on a rainy night, dark wood counter and leather booths, amber pendant lamps, blurred city lights through rain-streaked windows, empty seats`
7. `a vast chamber of fate, colossal golden astrolabe rings and star gears turning in darkness, constellations drawn in light, small floating glowing cards far away`
8. `a high hill at the end of a journey at sunrise, sea of clouds below, golden light breaking over the horizon, a traveler's staff planted in the grass, wild flowers along the edges`
9. `looking up from the bottom of dark deep water toward a small distant light on the surface, drifting bubbles, faint rays, deep blue and black`
10. `an empty stone road leading into thick mist at night, one low bright star above the road, silhouettes of old trees and weathered milestones along both sides`
