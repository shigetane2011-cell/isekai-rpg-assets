# 絵の発注書 第7便（10枚）残りの後ろ姿と、使い回せる顔

第6便で主人公の後ろ姿がそろったが、いまの街で育った人、「その他」、動物や屍に生まれ変わった人などは、まだ景色の絵のままになっている。並べると、そこだけ人がいない。顔のほうも、2本のシナリオの人物でほぼ使い切ったので、AIの下書きで選べる役どころを増やす。

急ぎではない。届くまでは、いまの景色の絵と頭文字の丸で動く。

## 共通の条件

第5便・第6便と同じ。主人公は後ろ姿か影で、顔は見せない。脇役は普通の人の顔。漫画やゲームの登場人物、実在の人に似せない。文字・ロゴ・透かし・枠を入れない。

- **縦長（2:3、できれば1024×1536）**：1〜6。中央に1人（3は1匹）。下の3分の1は暗く落とす。
- **正方形（1:1、できれば1024×1024）**：7〜10。胸から上。顔は真ん中より少し上で、高さの半分くらい。

## 10枚の一覧

| # | ファイル名 | 形 | 何の絵か | 使う場所 |
|---|---|---|---|---|
| 1 | `hero_native_modern.jpg` | 縦長 | 朝の商店街を、鞄を肩にかけて歩いていく人 | 札（現代の世界の現地人） |
| 2 | `hero_other.jpg` | 縦長 | 霧の中の古い石の輪の前に立つ影。どこから来たか分からない | 札（その他） |
| 3 | `hero_animal.jpg` | 縦長 | 夜明けの岩場に立つ、大きな獣の後ろ姿 | 札（動物に生まれ変わった人） |
| 4 | `hero_corpse.jpg` | 縦長 | 地下の墓所で、石の棺から起き上がった影 | 札（屍として目覚めた人） |
| 5 | `hero_laboratory.jpg` | 縦長 | 割れたガラス槽の前に立つ、ぬれた白い服の影 | 札（研究所で呼ばれた・作られた人） |
| 6 | `hero_pact.jpg` | 縦長 | ろうそくの輪の中で、大きな影と向かい合う人 | 札（契約や相続で力を得た人） |
| 7 | `face_scholar.jpg` | 正方形 | 眼鏡をかけた、やせた老学者 | 魔術師、書記、教授 |
| 8 | `face_healer.jpg` | 正方形 | 質素な服の、三十代の女の治療師 | 神官、修道女、医者 |
| 9 | `face_noble.jpg` | 正方形 | 身なりのいい、五十代の貴族の女 | 領主、依頼人、館の主 |
| 10 | `face_student.jpg` | 正方形 | 制服の上にパーカーを着た、女の高校生 | 後輩、目撃者（現代） |

## 指示文

1〜6の後ろに付けるもの（3は人ではないので、`single figure` を `single animal` に、`age and gender ambiguous` を外す）。

> single figure seen from behind, face not visible, ordinary build, age and gender ambiguous, head to knees in frame and centered, dark lower third fading into shadow, highly detailed painterly fantasy illustration, cinematic rim light, overall dark and moody, original design not resembling any existing character or real person, no text, no logo, no watermark, vertical 2:3

7〜10の後ろに付けるもの。

> head and shoulders portrait, ordinary unremarkable everyday person, face centered slightly above the middle and filling about half of the frame height, body turned slightly, looking toward the viewer, warm light from one side, dark softly blurred background, highly detailed painterly fantasy illustration, natural proportions, original design not resembling any existing character or real person, no text, no logo, no emblem, no watermark, no frame, single person, square 1:1

1. `a person in everyday modern clothes with a shoulder bag walking away down a covered Japanese shopping street in early morning light, half-open shutters on both sides, long shadow on the tiles`
2. `a silhouette in a plain hooded cloak standing before an ancient ring of standing stones in thick mist, faint cold light behind the stones, no path leading in or out`
3. `a large wolf-like beast seen from behind standing on a rocky ledge at dawn, looking over a misty forest valley, breath visible in the cold air`
4. `a silhouette in tattered burial cloth standing up from an open stone coffin in an underground crypt, dust in a single shaft of pale light from above`
5. `a silhouette in a wet plain white gown standing before a broken glass tank in a dark laboratory, water on the floor reflecting a faint green light, cables hanging`
6. `a person in a long coat standing inside a ring of candles, facing an enormous shapeless shadow that fills the far wall of an old study`
7. `a thin old scholar in his seventies, round spectacles, ink-stained fingers near the chin, plain dark robe, shelves of books in soft lamp light`
8. `a woman in her thirties, a village healer, plain linen headscarf and apron, tired gentle eyes, bundles of dried herbs behind her`
9. `a noble lady in her fifties, greying hair neatly pinned up, restrained dark dress with a simple high collar, composed and hard to read expression, dim panelled hall`
10. `a Japanese high school girl of about seventeen, short black hair, plain grey hoodie over a simple school uniform without any emblem, wary eyes, evening street`
