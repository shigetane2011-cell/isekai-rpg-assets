# 絵の発注書 第9便（10枚）見本の主人公6人と、湾岸・水の町

**納品済み（10枚とも使用中。2027-01-01。縦長は1024×1536、横長は1536×1024）。** 元の画像はリポジトリの直下、画面で使うものは `img/hero/`・`img/wide/`・`img/thumb/` にある。

主人公の6枚は、世界のidと名前で見分けて出す（`app/art.mjs` の `NAMED_HERO`）。入口の「すぐ遊ぶ」の札、キャラクターの札、卓の席、冒険の始まりの「あなたは…」の囲み（広い画面だけ）に出る。写しを作って自分の登録票にしても、名前を変えるまでは同じ絵が出る。

場面の4枚は、`bay_machine` が「湾岸特機係」の表紙と、岸壁・指揮車、`bay_hangar` がそのシナリオの表紙、`oni_bridge` が「鬼うつり」の表紙と、橋・茶屋・夜泣きそば、`oni_dojo` がそのシナリオの表紙と、道場・瓦版のたき屋で使っている。`bay_machine.jpg` は、ロボットの頭が画面の上のメニューに隠れるので、空を112ピクセル足して下げ、下の暗い地面を同じだけ切った。話の中では右手で車を握っているので、左右も反転した。

用意の世界6つに、すぐ遊べる主人公を1人ずつ付けたとき、転生のしかたごとの絵を使い回すと、だれの札も同じような後ろ姿になった。あとから足した「湾岸特機係」と「鬼うつり」にも合う絵がなく、現代の街や洋風の夜道で代わりにしていた。それを埋めた10枚である。

## 共通の条件

- **主人公（1〜6）**：縦長（2:3、できれば1024×1536）。1人だけ、真ん中に、頭から膝まで。**後ろ姿か、逆光の影で、顔は見せない**（横顔も頬の線まで）。下の3分の1は名前が載るので暗く落とす。
- **場面（7〜10）**：横長（3:2、できれば1536×1024）。下の3分の1は文字が乗るので暗く落とし、細かい物を置かない。人を入れるなら、後ろ姿か、遠くの影だけにする。
- 文字・ロゴ・旗の紋章・透かし・枠を入れない。看板や提灯の字は、読めない光のにじみにする。
- 実在の映画、漫画、ゲームに出てくる人、機械、衣装に似せない。とくに7のロボットは、警察の車らしい色分けや、角・回転灯の付いた頭を避け、工事の機械を立たせたような形にする。

## 10枚の一覧

| # | ファイル名 | 形 | 何の絵か | 使う世界 | 使う場所 |
|---|---|---|---|---|---|
| 1 | `hero_torde.jpg` | 縦長 | 自分の背丈ほどの荷を背負った、小柄で肩の広い若者。大広間の入口 | 三桁しか測れない国 | トルデの札 |
| 2 | `hero_yamamoto.jpg` | 縦長 | よれた上等の上着の男。宇宙船の通路で、積まれた箱の前に立つ | 借りものの艦隊 | ヤマモトの札 |
| 3 | `hero_fukudome.jpg` | 縦長 | 肩のぬれた灰色の背広の中年。たたんだ傘を持ったまま、雨に打たれている | 記憶質屋 | 福留 善次の札 |
| 4 | `hero_eskil.jpg` | 縦長 | やせて背の高い若者。袖の短い茶色の上着で、斧を下げ、雪の中の家を見ている | 冬の王の名 | エスキルの札 |
| 5 | `hero_otomaru.jpg` | 縦長 | 赤毛の大男。前のしまらない革の上着で、朝の埋立地の鉄骨を見上げる | 湾岸特機係 | オトマルの札 |
| 6 | `hero_kihachi.jpg` | 縦長 | 長いほうきをかついだ、やせた着物の男。霧の橋のたもと | 鬼うつり | 喜八の札 |
| 7 | `bay_machine.jpg` | 横長 | 朝の埋立地。クレーンの間に、古い工事用の大きなロボットが1台、片手に車を握って立つ | 湾岸特機係 | 世界の表紙、岸壁 |
| 8 | `bay_hangar.jpg` | 横長 | 夜の格納庫。座りこんだロボットの足元で、ラーメンの屋台だけが明るい | 湾岸特機係 | 格納庫、指揮車 |
| 9 | `oni_bridge.jpg` | 横長 | 夜明け前の水の町。霧の中の木の橋と、向こうから近づく提灯が五つ | 鬼うつり | 世界の表紙、橋 |
| 10 | `oni_dojo.jpg` | 横長 | 夜の剣術道場。板の間に刀掛け、開いた戸の外に白い砂の庭 | 鬼うつり | 道場、屋敷 |

## 指示文

縦長の1〜6の後ろに付けるもの。

> single figure seen from behind, face not visible, head to knees in frame and centered, dark lower third fading into shadow, highly detailed painterly illustration, cinematic rim light, overall dark and moody, original design not resembling any existing character or real person, no text, no letters, no logo, no watermark, no frame, vertical 2:3

横長の7〜10の後ろに付けるもの。

> wide establishing view, highly detailed painterly illustration, cinematic light, overall dark and moody, dark uncluttered lower third, original design not resembling any existing film, game or comic, no text, no letters, no logo, no emblem, no watermark, no frame, horizontal 3:2

1. `a short, broad-shouldered young porter in plain worn clothes and thick mittens, carrying a towering pack frame as tall as himself loaded with pots, ropes and bundles, standing in the doorway of a bright banquet hall`
2. `a slender man in a rumpled but once expensive long coat standing in a dim spaceship corridor in front of stacked dented metal crates, one hand held out behind him like a street salesman hiding something`
3. `a middle-aged man in a soaked gray business suit standing in heavy rain at night, holding a folded umbrella he does not open, blurred unreadable colored lights of a lower city ahead of him`
4. `a tall thin young man in a brown jacket with sleeves too short for his arms, a small wood axe hanging from one hand, standing in deep snow and looking at the single lit window of a poor farmhouse`
5. `a huge red-haired man in a leather jacket too small to close, a battered work helmet hanging from his belt, looking up at steel frames and cranes on a landfill at sunrise`
6. `a lean man in a plain faded kimono with the hem tucked up, a very long bamboo broom carried over one shoulder, standing at the foot of an old wooden bridge in thick fog, a faint paper lantern glow ahead`
7. `a landfill by the sea at early morning, harbor cranes in haze, one old bulky construction walking machine about ten meters tall, rust-stained yellow, no head lights, no antennae, holding a black sedan in one hand, tiny human silhouettes far below`
8. `a large shabby hangar at night, a huge worn construction walking machine sitting slumped against the wall with its legs stretched out, a small ramen cart glowing warmly at its feet, steam rising, one empty stool, no people`
9. `an old Japanese-style canal town before dawn, a long wooden arched bridge disappearing into thick fog, five small paper lanterns approaching from the far end, dark water below, tiled roofs in the distance`
10. `a traditional wooden sword training hall at night, polished floorboards, a rack of swords along the wall, sliding doors open to a raked white sand garden in moonlight, a single tea bowl on the floor, no people`
