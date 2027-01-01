# データ形式（v0.1.0）

データは5つの層に分かれる。上の層ほど変更が少なく、下の層は上の層を参照するだけで、上の層を書き換えない。

| 層 | 置き場所 | 変更の頻度 |
|---|---|---|
| エンジン | `engine/*.mjs` | まれ |
| ルールデータ | `data/rules/*.json` | ときどき（技能の追加、コストの調整） |
| ワールド | `worlds/<id>/world.json`（組み込み）、保存先の保管庫（自作） | 世界を足すたび |
| シナリオ | `scenarios/<id>/scenario.json`（組み込み）、保存先の保管庫（自作） | シナリオを足すたび |
| セッション | Artifactのデータベース（1人用は本人専用、複数人の卓は共有） | プレイ中ずっと |

すべてのデータは `node tools/validate.mjs` で点検できる。点検に通らないものは公開しない。

## 1. ルールデータ

### core.json

判定、作成の上限、派生値、技能のコスト、戦闘、魔法、回復、PVPの定数を持つ。各項目の意味は `rules.md` を参照。`rulesVersion` を上げたら、セッションは開始時の版に固定されるので、進行中の卓には影響しない。

### skills.json

```json
{ "id": "observation", "name": "観察", "attr": "per", "difficulty": "average",
  "default": true, "tags": ["survival", "covert"], "description": "..." }
```

| 項目 | 内容 |
|---|---|
| `id` | 英小文字と `_`。変えると参照が壊れるので変えない |
| `attr` | `st` `dx` `iq` `ht` `will` `per` |
| `difficulty` | `easy` `average` `hard` |
| `default` | 未修得で使えるか。難技能は必ず `false` |
| `requires` | 習得に必要な特徴のid（魔法技能は `magery`） |
| `charm` | NPCを相手にした判定に、反応の修正が付く技能（交渉、弁舌など）なら `true` |
| `tags` | 分類。`tags` に定義したものだけ使える。特徴の「分類まとめて+1」や天賦の才が参照する |

### traits.json と reincarnation.json

```json
{ "id": "charisma", "name": "カリスマ", "kind": "advantage",
  "costPerLevel": 5, "minLevel": 1, "maxLevel": 4,
  "effects": [{ "type": "skill", "target": "leadership", "value": 1, "perLevel": true }],
  "description": "..." }
```

`kind` は `advantage`（有利）、`disadvantage`（欠点）、`reincarnation`（転生技能）のいずれか。コストは次の2形のどちらか一方で書く。

- **固定またはレベル制**：コストは `cost + costPerLevel × レベル`。固定なら `cost` だけを書く。魔法適性のように「基本5pt＋1レベル10pt、レベル0から」というものは、`cost` と `costPerLevel` の両方を書き、`minLevel: 0` にする。
- **選択式**：`options: [{ id, label, cost }]`。付けたばかりで選んでいない間は、キャラクターの側の `option` を空文字にする。選ぶまで0ポイントで効き目もなく、点検でエラーになる。

`chosenSkill` と `skillCostTier` は、対象を選ぶまで効かない。`detail` には技能や分類の **id** を入れ、選んでいなければ点検でエラーになる（選択肢は `engine/points.mjs` の `targetsOf`、名前で書かれたものを id に直すのは `targetId`）。

欠点のコストは負の数で書く。内容を自分で書く必要があるもの（誓い、宿敵など）には `requiresDetail: true` をつける。他の特徴が前提のもの（魔力過多には魔法適性が要る）には `requiresTrait`、一緒に取れないものには `excludes`（idの配列）を書く。

特徴と欠点の `group` は、登録票で絞り込むための分類（ファイル先頭の `groups` のid）。数値には関わらない。`era` に `old`（昔の世界）か `modern`（現代の世界）を書くと、その時代の世界でだけ取れる。どちらの世界かは、ワールドの設定の言葉から決まる（`engine/fate.mjs` の `looksModern`）。

転生技能は、このほかに分類 `group`（ファイル先頭の `groups` のid）、元になった記事のチート `cheat: { name, note }`、PVPでの扱い `pvp` を持つ。相手のPCに効くものは `pvp` が必須。代償は説明文に「代償：…」と書く（画面はここで区切って色を変える）。装備で `summonOnly: true` のものは、技能で呼び出したときだけ手に入り、作成時には買えない。

#### 効果の種類

効果はエンジンが知っている種類だけ使える。新しい種類が必要になったら、まずエンジンと点検スクリプトに追加する。

| type | 働き | 処理する側 |
|---|---|---|
| `skill` | 特定の技能に常に±値 | コード |
| `tag` | 分類の技能すべてに常に±値 | コード |
| `derived` | 派生値（回避・受け・反応・防護点 `dr` など）に±値 | コード |
| `derivedMultiplier` | 派生値を倍にする（魔力過多） | コード |
| `chosenSkill` | 本人が選んだ技能1つに±値（`detail` に技能id）。`parry` を書くと、その武器での受けにも足す | コード |
| `skillCostTier` | 選んだ分類の技能の難度を軽くする（天賦の才） | コード |
| `customSkill` | 独自の技能を持ち込む（前世の知識） | コード |
| `resource` | 所持金などの倍率 | コード |
| `power` | 回数や支払いのある力。`mode: boost` は別の行動に添えて有利にし、`mode: act` はそれ自体が1つの行動になる | **AIが使う場面を読み取り**、回数・支払い・判定・結果はコード |
| `reroll` | 失敗の振り直し（`force` なら成功に変える、`scope: defense` なら防御で自動） | コード（使うかはプレイヤーが選ぶ） |
| `evade` / `rewind` | 攻撃を自動でかわす（絶対回避）／倒れたら行動の前に戻る（死に戻り） | コード |
| `regen` / `income` | 休んだときの回復の倍率や自動回復／冒険の始めと一晩ごとの収入 | コード |
| `skillFloor` | 分類の技能すべてを、最低でも決まった値で使える（武器マスター） | コード |
| `growthBonus` | 成長ポイントの増加 | コード |
| `unlock` | 分類（`magic`）か技能（`flight`）を習得可能にする。技能の側にも `requires` を書く | コード |
| `check` | コードが振る判定に±値。`target` は `stun`（大けがの朦朧）・`pain`（傷の痛みを軽くする）・`awake`（意識）・`survive`（死亡）・`hazard`（場所の危険）・`urge`（欠点の衝動） | コード |
| `restless` | 一晩休むたびに `check` で判定し、失敗すると `lose`（hp / mp）が半分しか戻らない | コード |
| `situational` | 条件（`applies`）に当てはまる判定で±値。`against` に耐える相手（下の言葉）を書いておくと、場所の危険や魔法・対決に抵抗するときは、AIに頼らずコードが足す | **AIが該当を判断**し、数値はコードが足す |
| `gear` | 店で買えない品を1つ持つ（`item`、選択式なら `itemByOption`）。有利な特徴なら `signature` の品、欠点なら `cursed` の品を指す | コード |
| `twin` | 片手の近接武器を2つ手にしている間、受けに `parry` を足す | コード |
| `urge` | 決まった場面（`when`）で衝動判定を求める。`onFail` は、負けたときに代わりにしてしまうこと | **AIが場面を判断**し、判定はコードが振る |
| `companion` | 同行するNPC（契約精霊） | AIがNPCとして動かす |
| `gmUse` | GMだけが使える、回数の決まったこと（直感・神の恩寵・不運）。`uses`・`per`（`scene` / `day` / `session`）・`what`（GMがすること） | **AIが使う場面を決めて `used` で返し**、残り回数はコードが数える |
| `craving` | 断って一晩たつごとに、判定に `value` ずつ不利が溜まる（`max` 段まで）。口にすると消える | 口にしたかをAIが読み取り（`satisfies`）、不利はコード |
| `soften` | `against` に当たる危険で受けるダメージが半分になる（身軽） | コード |
| `sense` | 行ける場所の先の危険を、足を踏み入れる前に知覚判定で知らせる（危険感知） | コード |
| `narrative` | 数値を持たない効果 | AIが描写で扱う（説明文をそのままGMに渡すので、回数や条件は説明文に書く） |

`power` の主な項目：`uses`（1つの冒険での回数）、`mp` / `hp` / `money`（支払い）、`bonus`（添えた行動への修正）、`skill`（力の判定に使う技能か能力値）、`target`（any／monster／defeated）、`resist`（相手の抵抗）、`onSuccess`（成功したときに起きることの列）、`backlash`（反動）、`versus`（PC相手のときの置き換え）、`when`（AIに渡す使いどころ）、`note`（`when` に指定の書き方が混じるとき、代わりに画面へ出す使いどころ）。帳簿（残り回数・支払い・印）は `engine/powers.mjs`、解決は `engine/resolve.mjs` が受け持つ。

`against` に書ける言葉は `poison`（毒）・`disease`（病気）・`mind`（心を操る）・`fear`（恐怖）・`food`（傷んだ食べ物）・`weather`（悪天候）・`cold`（寒さ）・`magic`（魔法）・`dark`（暗がり）・`footing`（足場の悪さ）・`fall`（高い所から落ちる）・`numb`（体が痺れて動けなくなる）。`applies` に「抵抗」「耐える」「恐怖」と書いて `against` がないと、コードが振る判定に届かないので、点検でエラーになる。

`perLevel: true` なら値にレベルを掛ける。選択式の特徴は `valueByOption` で選択肢ごとに値を書ける。

### equipment.json

品物は `era` の合わない世界にも残る。`buildRules` が `foreign: true` を付け、店・初期セット・AIの候補から外すだけなので、持っていればそのまま使える。

`groups`（店の分類）、`tools`（ないと不利になる道具）、`equipment`（品物）、`kits`（初期セット）の4つを持つ。効き目の計算は `engine/gear.mjs` が受け持つ。

品物の種類 `kind` は、武器 `weapon`、鎧 `armor`、盾 `shield`、道具 `gear`、消耗品 `consumable` の5つ。書ける項目は次のとおりで、ここにない項目は点検でエラーになる。書き間違えた項目は、効き目がないまま誰も気づかないからである。

| 項目 | 内容 |
|---|---|
| `group` / `era` | 店の分類と、並ぶ時代（`old` / `modern`。省略すると両方） |
| `price` / `notes` | 値段（銀貨）と、どんな品かの一言。数値の効き目は `notes` に書かず、下の項目で書く |
| `skill` / `damage` / `hands` / `minSt` | 武器の技能、ダメージ式、片手か両手か、必要な筋力 |
| `reach` / `ranged` / `throwSkill` / `reload` | 届く距離（説明用）、射撃武器か、投げるときの技能、撃った後の装填にかかる行動の数 |
| `parry` / `pierce` | 受けの修正、相手の防護点を無視する量 |
| `dr` / `location` / `dodgePenalty` / `stealthPenalty` | 鎧の防護点、`head` なら兜、回避と隠密の不利 |
| `ride` | 乗って使う鎧（ロボットなど）なら `true`。画面の言い方が「身に着けた」でなく「乗りこんだ」になる |
| `blockBonus` / `dodgeBonus` | 盾の修正 |
| `bonus` | 判定への修正の列。`{ skill, value }` はいつも付く（+2まで）。`{ when, value }` は場面に合えば付く（+3まで。合うかどうかはAIが判断する）。`against` は特徴と同じ。`when` のほうに `"carried": true` を足すと、武器や防具でも、身に着けずに持っているだけで付く |
| `worn` | 手にはめる武器（籠手）。片手をふさがない |
| `modern` | 現代の世界での言い方。`{ name, notes, shop }` のうち、変えるものだけを書く。`shop: false` なら店に並ばない |
| `mods` | 身に着けている間の派生値の修正（`hp` `mp` `will` `per` `dodge` `parry` `dr` `reaction` など） |
| `tool` | `tools` のどれとして使えるか（錠前道具、治療道具） |
| `effect` / `uses` | 使ったときの効果（`heal` `mp` `cure` `buff`）と、1つの冒険で使える回数 |
| `expend` | 消耗品でなくても、使うと1つ減る |
| `summonOnly` | 技能で呼び出したときだけ手に入る |
| `signature` | 特徴で持つ品。売り買いも、人に渡すこともできない |
| `cursed` / `curse` | 呪われた品。`curse` は `{ lift: 解けそうな手がかり, after?: 解けたあとに残る品のid }` |

初期セットは `{ id, name, era, note, items: [{ id, qty }], skills }`。`skills` は、おすすめの順に並べるときに、習得した技能と比べるために使う。代金の合計が、最初の所持金（`core.json` の `startingMoney`）に収まっていなければならない。どの境遇がどのセットを持って始まるかは、転生ガチャの抽選表の `kit`（現代は `modern.kit`）に書く。

### backgrounds.json

絵の一覧。シナリオや世界は画像ファイル名ではなく `id` で指定する。画像の置き場所が変わっても、ここを直すだけで済む。

| 項目 | 中身 |
|---|---|
| `backgrounds` | 場所の絵。`scene: false` のものは札や画面の飾り用で、場所や世界の背景の選択肢には出さず、指定すると点検でエラーになる |
| `heroes` | 主人公の後ろ姿（縦長）。キャラクターの札、転生のしかたの札、入口の「すぐ遊ぶ」の札、卓の席、冒険の始まりに使う。どれを使うかは `app/art.mjs` が決める（見本の主人公は `NAMED_HERO`、転生方法に専用の絵があれば `METHOD_HERO`、どちらもなければ `HERO_ART`） |
| `faces` | 脇役の顔（正方形）。シナリオの人物の `face` に `id`（`elder` など）を書いて使う。`label` は、AIがシナリオを下書きするときに合う顔を選ぶ手がかりにもなる |

## 2. キャラクター

見本は `worlds/three_digits/hero.json`（組み込みの世界には、すぐ遊べる主人公が1人ずつ付いている）。見本の主人公だけが持つ項目が2つある。`tale` は、その人に合わせて書いたシナリオのidで、この話で始めるときは、AIに始まりの場面を頼まず、用意の導入のまますぐ始まる。`bond` は、そのときに使う因縁（セッションの `bond` と同じ形）。登録票の「手放せない人」「許せない相手」のうち、シナリオの `npcs` にいない人は、`bond.kin` に、名前・役どころ・これまで・行動原理・口調を書いておく（欄は人物の4つの控えと同じ）。登録票へ写すときと卓に入るときは、どちらも外す。見本の主人公の絵は、世界のidと名前で `app/art.mjs` の `NAMED_HERO` から引く。`hero.json` の名前を変えるときは、その鍵も直す。

```json
{
  "id": "...", "name": "名前", "concept": "人物像", "rulesVersion": "0.2.0",
  "pointsTotal": 140,
  "attributes": { "st": 9, "dx": 11, "iq": 13, "ht": 11 },
  "derivedBought": { "hp": 0, "mp": 0, "will": 0, "per": 1 },
  "skills": { "herbalism": 8, "observation": 4 },
  "customSkills": [{ "id": "pk_pharmacology", "name": "薬学（前世）", "attr": "iq", "difficulty": "hard", "default": false, "tags": ["knowledge"], "source": "past_knowledge" }],
  "traits": [{ "id": "acute_smell", "level": 2 }, { "id": "outsider", "option": "stranger" }],
  "reincarnation": [{ "id": "past_knowledge", "detail": "薬学", "customSkillId": "pk_pharmacology" }],
  "equipment": [{ "id": "dagger", "qty": 1, "equipped": true }],
  "money": 200,
  "state": { "hp": null, "mp": null, "conditions": [] }
}
```

`origin` は転生の経緯（欄の一覧は `app/charcreator/suggest.mjs` の `ORIGIN_FIELDS`）。そのうち `rival`（許せない相手）、`dear`（手放せない人）、`regret`（心残り）、`goal`（目的）の4つは、この人を動かすものとして、始まりの場面と、シナリオの下書きの種になる。

`money` は、まだ冒険に出ていないうちは「最初の所持金 − 持ち物の代金」で、画面が計算して入れる（`engine/gear.mjs` の `ledger`）。

初期セットや冒険のあとの引き継ぎのために、次の項目を持つことがある。どれも、なければ付いていないものとして扱う。

| 項目 | 内容 |
|---|---|
| `kit` / `autoGear` | 選んだ初期セットのidと、入れたときの持ち物の並び。並びが同じうちは「手を加えていない」とみなし、AIの案や転生ガチャが入れ替えてよい |
| `purse` / `carried` | 冒険から持ち帰ったお金と持ち物。これがあれば、買い物はこのお金でする |
| `returned` | 持ち帰りが済んだ冒険のid。同じ冒険から2度は受け取らない。途中で抜けて戻った卓では、2度目の分に `+` を付けたidが入る |
| `before` | 初めて冒険から帰ったときの特徴と転生技能。「作成時だけ」の決まりは、これと比べて確かめる |
| `traits` の並び | ゆかりの品や呪われた品の武器を2つ以上持っているとき、先に並んでいるほうを手に持って冒険に出る（`engine/gear.mjs` の `outfit`） |
| `traits[].lost` | ゆかりの品を失くしている印。効き目が止まる |
| `gaveUp` | 失くして、あきらめた品の特徴。もう取れない |
| `freed` / `pointsDebt` | 解けた呪いの特徴と、成長ポイントで返す残り |
| `keepsakes` | その冒険にしかない品 `[{ name, scenarioId, title }]`（数値の効き目はない）。同じシナリオをもう一度遊ぶときは、GMに渡さない |
| `forgotten` | 本人が消した冒険の記録のid。その冒険を開き直しても、作り直さない |
| `history` | 成長ポイントを受け取った冒険 `{ sid, scenario, ending, points, reason, at }`（`reason` はもらった理由。前の版の分にはない） |
| `chronicle` | 冒険の記録（下） |

冒険の記録は、新しい順ではなく遊んだ順に並ぶ。作り方と読み方は `engine/chronicle.mjs` にまとめてある。

```json
{ "sid": "...", "at": "2026-12-29T00:00:00Z", "title": "シナリオの題", "scenarioId": "...", "worldId": "...", "world": "世界の題",
  "ending": "結末の題名", "summary": "何が起き、どう終わったか", "place": "終わりにいた場所", "route": ["村", "森", "遺跡"],
  "people": [{ "name": "グレタ", "relation": "命の恩人", "change": "この冒険で何があってそうなったか" }],
  "threads": ["残っている約束や謎"], "facts": ["このあと世界で変わったこと"], "closed": ["片づいた約束や謎"], "secrets": ["本人だけが知っていること"], "incidents": ["dungeon"],
  "gains": ["回復薬が1つ減った", "お金が銀貨30枚増えた"], "auto": true, "scene": true }
```

`auto` は、まだAIにまとめてもらっていない（機械が書ける分だけの）記録に付く。`edited` は最後に書き換えた時刻、`wrappedAt` はAIのまとめを入れた時刻で、2つが違えば本人が手直しした記録とみなし、まとめ直しても断りなく置き換えない。`scene` は、最後の場面がもう入っている印で、なければ、最後の場面が書けたときに結末とあらすじを書き直す。`gains` 以外は本人が書き直せる。`incidents` は、そのとき起きていた異変で、いま起きていない異変があれば別の世界の話とみなす。登録票に残すのは全部で約4万字まで、冒険に持っていくのは約2万4千字（複数人では人数で割る）までで、超えたら古いものから短くする。

`origin` は転生の経緯で、ポイントには影響しない。

```json
"origin": {
  "type": "transferred",
  "past": { "name": "佐藤 悠斗", "age": "29歳", "occupation": "製薬会社の研究員", "trigger": "徹夜明けの駅のホームで意識を失った" },
  "encounter": { "who": "none", "words": "誰にも会わなかった。気づくと森にいた" },
  "present": { "race": "人間", "appearance": "前世のまま", "age": "29歳", "standing": "身元不明の流れ者" },
  "regret": "実家の母に連絡できなかった",
  "goal": "誰かの役に立つ薬を作る"
}
```

転生ガチャで作ったキャラクターは `origin.fate` に引いた結果 `{ seed, method, race, job, traits, skills, cheats }` を持つ。`method`・`race`・`job` は `{ name, note }`（`method` は札の絵を選ぶための `id` と `origin` も持つ）、`traits`・`skills` は勧めるもののid、`cheats` はガチャで選んだ転生技能のid（AIの配分案でも外さない）。`present.race`（種族）は描写のための文字で、数値には影響しない。

冒険の間だけの記録は `state` に入る：`used`（力ごとの使った回数）、`marks`（反動や変身などの一時的な印。`{ name, until, left, mods }`）、`borrowed`（奪った・真似た技能）、`brought`（始まったときの持ち物とお金。持ち帰るときの差し引きに使う）、`taken`（取り上げられた品）、`sold`（売った品の数。同じ品が、並んで進めた2つの冒険で売れてしまうのを防ぐ）、`lifted`（解けた呪い）、`trip`（この持ち帰りのid）。

`worldId` はキャラクターの世界で、技能・特徴・装備はその世界のルール（ワールドの追加・制限を反映したもの）で計算する。`type` は `data/rules/origins.json` の転生の型（現地人 `native`、覚醒者 `awakened`、生まれ直し `reborn`、転移 `transferred`、召喚 `summoned`、憑依 `possessed`、その他 `other`）で、世界の `allowedOrigins` にあるものだけ選べる。`past.world` は前世の世界で、転生の向きは問わない。現地人は前世の欄を持たず、転生技能を取れず、特徴「土地の者」（`grantedBy: native`）が自動で付く。覚醒者は前世の欄の代わりに `awakening`（覚醒のきっかけ）を持ち、転生技能を「覚醒スキル」として取れる（`requiresPastLife` の付いた「前世の知識」は取れない）。型の定義の `reincarnated` は前世があるか、`specialSkills` は転生技能を取れるかを表す、`encounter.who` は同じファイルの `encounters` のid。型ごとに「よくある特徴」（`suggestedTraits`）と、GMが物語に使う観点（`gmHooks`）が定義されている。`concept` は人物像（性格や振る舞い）を書く欄で、前世や転生の事情は `origin` に書く。

`skills` には技能値ではなく**使ったポイント**を書く。技能値は毎回コードが計算する（`engine/points.mjs` の `skillValue`）。こうしておけば、ルールデータのコストを調整したときにキャラクターを書き直さずに済む。`state` のHP・MPが `null` なら最大値として扱う。

冒険に出たあとのキャラクターを点検するときは、`checkAs(ch)` が返すもの（`before` を `previous` にしたもの）を `validateCharacter` に渡す。転生技能や欠点が新しく増えていたらエラーになる。

## 3. ワールド

ワールドは、シナリオより上の層にある「世界の設定」である。同じワールドの上に何本でもシナリオを作れ、キャラクターはどのワールドの住人（またはどのワールドへの転生者）かを持つ。ジャンルは自由で、剣と魔法の世界でも、異世界から転生してくる現代日本でもよい。組み込みのワールドは `worlds/index.json` に並べ、自作のワールドはワールド工房で作って保存先の保管庫に置く。`worlds/index.json` の行には、一覧に出す題・紹介・重さ（`weight`）・表紙（`cover`）と、すぐ遊べる主人公のファイル（`hero`）を書く。世界を選ぶ前に使う世界は `app/catalog.mjs` の `DEFAULT_WORLD`。見本は `worlds/three_digits/world.json`（作成の上限を変え、境遇・初期セットを足している）。

| 項目 | 必須 | 内容 |
|---|---|---|
| `formatVersion` / `id` / `version` / `title` | ○ | `id` は英小文字・数字・_ |
| `summary` / `genre` | ○ | 紹介とジャンル（プレイヤーに見せる） |
| `era` | | `old`（剣と馬の時代）か `modern`（現代・未来）。境遇の言い方、初期セット、飾りの絵をどちらに寄せるか。なければ、ジャンルと技術の文から読みとる |
| `weight` | | 話の重さ。`light`（気楽）・`medium`（ほどほど）・`heavy`（重い）。世界を選ぶ所に出す |
| `jobs` | | この世界にいそうな境遇 `{ id, name, note, traits?, skills? }`。書くと、転生ガチャの境遇はこれだけから引く。人物の案を頼むときにも渡す |
| `limits` | | 作成の上限を世界ごとに変える。`attributeMax`（12〜40）、`skillValueCap`（12〜40）、`reincarnationLimit`（0〜200）、`disadvantageLimit`（−100〜0）、`startingMoney`（0〜100000） |
| `tone` / `technology` / `magic` | | 雰囲気、技術の水準、魔法や超常の扱い |
| `reincarnation` | ○ | `{ arrivals, allowedOrigins, fromWorlds, commonKnowledge }`。別の世界から人が来るか、選べる転生の型、どこから来るか、どう見られているか。`arrivals: false` なら選べる型は `native` と `awakened` だけ |
| `currency` | | 通貨。1つの文で書く。世界の画面で「お金の名前」と「銀貨1枚はいくつ分か」の2つの欄に書くと、`円（銀貨1枚＝1000円）`、銀貨と同じ値打ちなら `灯貨（銀貨1枚と同じ）` の形になる。値段はこの文から換算して出す（`engine/gear.mjs` の `moneyOf` と `coins`）。換算が読めなければ、銀貨の枚数で出す |
| `regions` / `factions` / `peoples` | | `{ id, name, description }` の配列。勢力には `stance`（転生者への態度） |
| `religion` / `history` / `glossary` | | 信仰、歴史、用語集 `{ term, meaning }` |
| `gmGuide` / `secrets` | | GMだけが知ること（プレイヤーには見せない） |
| `backgrounds` | | この世界で使う背景画像のid |
| `startingPoints` | | キャラクターの初期ポイント（省略時140。50〜500） |
| `ruleExtensions` | | この世界だけの技能・特徴・転生技能・装備と、初期セット（`kits`）。idは `x_` で始める |
| `ruleRestrictions` | | この世界で使えなくする技能・特徴・装備・初期セットのid（例：宇宙の世界では魔法の技能を使えない） |
| `incidents` / `defaultIncident` | | 起こりうる異変の一覧（下の「異変」）と、シナリオに指定がないときの異変のid |
| `gacha` | | 世界ガチャから作った世界だけが持つ記録 `{ seed, type, items, hidden }`。`hidden` なら、世界の画面で秘密とシナリオの中身を伏せて表示する |

### 異変

見慣れた日常に非日常が入り込む世界は、本体に「ふだんの世界」だけを書き、起こりうる出来事を `incidents` に分けて書く。どれが起きているかは、シナリオの `incidents` が1つか2つ選ぶ。もとから魔法や魔物のある世界には要らない。

| 項目 | 必須 | 内容 |
|---|---|---|
| `id` / `name` / `summary` | ○ | 呼び名と、何が起きたか（プレイヤーに見せる） |
| `magic` / `fromWorlds` / `commonKnowledge` | | この異変での力の現れ方、別の世界から来る者、世間の受け止め方 |
| `origins` | | 主役になりやすい転生の型。転生ガチャの候補と、登録票の「よくある型」の印に使う。ほかの型でも遊べる |
| `regions` / `factions` / `peoples` / `glossary` / `backgrounds` | | この異変が起きているときだけ足すもの |
| `gmGuide` / `secrets` | | GMだけが知ること（プレイヤーには見せない） |

冒険を始めるときに `engine/incident.mjs` の `withIncidents` が、選ばれた異変を本体に重ねて1つの世界にする。文は足し合わせ、一覧はつなげる。重ねた世界からは `incidents` が外れ、代わりに `activeIncidents`（`{ id, name }`）と `reincarnation.likelyOrigins` が付く。異変どうしは互いに頼らない内容にし、どの2つを選んでも成り立つようにする。

キャラクターは `incident`（関わる異変のid。空なら決めない）を持てる。登録票でのAIの案と転生ガチャがそれに合わせた内容になるだけで、別の異変のシナリオでも使える。

### 世界ガチャの抽選表

`data/templates/world-gacha.json` は、シード値から世界の骨格を引くための表である。型1の選択肢と主要脅威の30種は、note記事「異世界転生ガチャ」のテンプレによる。

- `types`：世界の型（異世界へ／いつもの現代に異変が起きる／ゲームや物語の中の世界／現代と異世界を行き来する）。型ごとに、書き方の指針（`guide`）、転生者が来るか（`arrivals`）、選べる転生の型（`allowedOrigins`）、要素の呼び替え（`labels`）、選択肢（`options`）を持つ。
- `threats`：主要脅威30種。全部の型で共通。
- `axes`：要素の一覧。`secret: true` の要素（魔王の実態、神々の関与）は、真相をGMだけの欄に書かせる。
- 現代の型だけが、異変（`incident`、10種）と世間の反応（`society`、5種）を持つ。異変には、書き方の指針（`guide`）と主役になりやすい型（`origins`）を付ける。「もうひとつの異変」は同じ10種から引き、半分は「なし」、1つ目と同じになったときも「なし」にする。

組み合わせは、異変のない3型が 3 × 5×5×5×30×5 ＝ 56,250通り、現代の型が 異変10 × もうひとつの異変10（なしと、1つ目以外の9つ） × 世間の反応5 × 5×5×5×30×5 ＝ 9,375,000通りで、合わせて 9,431,250通り。抽選は `engine/gacha.mjs` がコードで行い、AIには引かせない。要素ごとに独立した乱数を使うので、同じシード値なら必ず同じ骨格になり、要素どうしは連動しない。選択肢を足したり直したりするときは、この表だけを変える（数が変わると、同じシード値の結果も変わる）。

### 転生ガチャの抽選表

`data/templates/character-gacha.json` は、キャラクターの運命を引くための表である。転生方法20・種族20・境遇30は同じ記事のテンプレによる。

- `methods`：転生の仕方。`origin` が転生の型のid。世界の `allowedOrigins` にない型のものは引かれない。記事の20に、覚醒者の8つと現地人の1つを足した。
- `races` / `animals`：種族。`match` の言葉がワールドの種族名と合えば、その世界の呼び名を使う。合うものがなければ「珍しい種族」の印が付く。現代の世界では人間だけになる。動物転生は `animals` から引く。
- `jobs`：境遇。`modern` は現代の世界での言い換え。
- `cheatCandidates`：チートの候補を何枚出すか。

抽選は `engine/fate.mjs` がコードで行う。世界ガチャと同じ仕組みで、同じ世界と同じシード値なら同じ結果になり、要素どうしは連動しない。1つだけ引き直したり、選んで決めたりもできる。

ルールは「本体 → ワールド → シナリオ」の順に重ねる（`engine/points.mjs` の `buildRules(data, ワールドの拡張, シナリオの拡張)`）。ワールドが使えなくしたものは、シナリオでも使えない。ワールドとシナリオの拡張のidは衝突してはならない。

## 4. シナリオ

見本は `docs/examples/scenario-minimal.json`（形式確認用で、遊ぶためのものではない）。シナリオに書くのは**テーマ**と**いまの事実**で、この先の筋書きは書かない。しっかり決めておくのは、テーマ（`theme`）と、背景で起きたこと（`background`）、始まりの状況（`start`）、人物と敵の関係・役どころ・これまで・行動原理・口調・関係・強さ（`npcs`）、人と場所と事件の位置関係（`locations`）の4つ。節目の案（`beats`）とラストの案（`finales`）は、GMの手札として用意しておくだけで、使わないことも、変えることもある。プレイヤーは用意した話のとおりには動かないので、そのあとに起きることは、AIがPCの行動に合わせてその場で作る（`docs/ai-gm.md` の「即興で作り足す」）。

### 全体

| 項目 | 必須 | 内容 |
|---|---|---|
| `formatVersion` | ○ | この形式の版（現在は1） |
| `id` / `version` / `title` | ○ | `id` は英小文字。`version` は修正のたびに上げる |
| `summary` / `authors` | | 紹介文、作者 |
| `worldId` | ○ | 舞台のワールドのid |
| `rulesVersion` | ○ | 前提とするルールの版 |
| `players` | ○ | `{ min, max }` |
| `pvp` | ○ | `{ mode: "off" \| "zones" \| "always", zones?: [場所id] }` |
| `background` | | 背景で起きたこと。だれが何をして、いまどうなっているか。事件の真相、しくみ、まだ誰も気づいていないこと。GMだけが読む |
| `theme` | | テーマ。この話が何についての話か、この話ではそれがどういう問いになるか（2〜3文）。GMだけが読む |
| `gmGuide` | | 話の調子と、この話ならではの描き方。進め方は書かない |
| `beats` | | 節目の案 `[{ name, text }]`（4〜6つ）。話の意味が変わる瞬間。順番も条件も付けない。GMだけが読む |
| `finales` | | ラストの案 `[{ name, text }]`（3〜5つ）。たがいに違う終わり方。GMだけが読む |
| `incidents` | | 起きている異変のid（1つか2つ。異変のある世界だけ）。省略すると、世界の `defaultIncident` |
| `ruleExtensions` | | このシナリオだけの技能・特徴・転生技能・装備。idは `x_` で始める |
| `flags` | | 事実の印 `{ id, type, initial, description, eventOnly? }`。錠のかかった扉のように、はじめは通れない道があるときだけ使う |
| `start` | ○ | `{ locationId, time, introduction, items? }`。`items` は、話の始まりで手にしている品の `[id]` か `[{ id, each: true }]`（`each` は全員が1つずつ、なければ先頭の1人だけ） |
| `locations` | ○ | 場所の一覧 |
| `npcs` | | NPC・魔物の一覧 |
| `items` | | シナリオ固有のアイテム（装備データと同じ形） |
| `events` | | 条件で起きる出来事（前の形。新しく作るときは書かない） |
| `endings` | | 結末（前の形。いまは読まない） |
| `sequel` | | 前の冒険の続きとして作ったときだけ持つ記録 `{ pcId, pcName, title }`。だれの続きか、前の話の題は何か。画面が入れるもので、AIには書かせない |

`eventOnly: true` のフラグは、用意した出来事で変わる。AIは描写の効果としては変更できない。封印が解けた、のような大きなことを、判定もなしに片づけさせないために使う。用意と違うやり方で同じことを果たしたときは、判定に成功すれば立つ（`docs/ai-gm.md` の「即興で作り足す」）。だから `description` は、やり方ではなく、果たされたことで書く。

### 場所

```json
{
  "id": "barn", "name": "物置小屋", "background": "dungeon",
  "public": "PCに見える描写",
  "secret": "GMだけが知ること",
  "npcs": ["giant_rat"],
  "clues": [{ "id": "...", "text": "...", "discover": { "skill": "observation", "modifier": 0 } }],
  "hazards": [{ "id": "...", "text": "...", "check": { "skill": "acrobatics", "modifier": 2 }, "onFail": [{ "damage": "1d3", "to": "actor", "armor": false }] }],
  "exits": [{ "to": "farmyard", "label": "庭に戻る", "condition": null, "hidden": false }]
}
```

手がかりの `discover` が `null` なら、その場所を調べれば判定なしで見つかる。手がかりに `setsFlag` を書くと、見つけたときにそのフラグが立つ（道標を見つけると遺跡への出口が開く、など）。人から聞く話なら `npc` にその人のidを書く。その人がよその場所へ移っても、いる所で聞けるようになる。危険（`hazards`）は、その場所に初めて入ったときに1回だけ判定される。`kinds` に、それが何に耐える判定か（`poison`、`fear`、`footing` など、特徴の `against` と同じ言葉）を書いておくと、それに強い特徴が自動で足される。`fall` と書いた危険のダメージは、身軽なら半分になる。条件（`condition`）を満たさない出口は、参加者の画面に出ない。隠し通路は、フラグを条件にした出口で表す。閉じた門のように、通れなくても在ることが見て分かる出口には `"hidden": false` を書く。すると「まだ通れない」と添えて表示する。

### NPC・魔物

能力は2通りで書ける。主要なNPCは、キャラクターと同じ形式の `sheet` で書く（点検スクリプトがポイントの整合性まで確かめる）。雑魚の魔物は、簡易な `statblock` で書く。

```json
"statblock": {
  "hp": 6, "dr": 0, "speed": 6, "dodge": 9, "will": 8, "per": 12,
  "attacks": [{ "name": "噛みつき", "skill": 11, "damage": "1d3", "reach": ["engaged"] }],
  "skills": { "stealth": 13 }, "tags": ["animal"]
}
```

主要な人物には、冒険の前に次の4つを決めておく。GMは、用意のない場面でも、この控えのとおりに動かし、話させる（`engine/cast.mjs`）。どれも参加者には見せない。

| 項目 | 内容 |
|---|---|
| `part` | 役どころ。この話で何をする人か、PCにとって何になりうるか |
| `past` | これまで。いまのその人を作った出来事を、一つか二つ |
| `creed` | 行動原理 `{ rule, never, crack }`。迷ったときの決め方、損をしてもしないこと、いつもの自分でいられなくなるとき |
| `voice` | 口調 `{ me, you, how, lines }`。一人称、相手の呼び方、話し方、言い方の見本（4つまで） |

同じ話に出る人どうしは、一人称・丁寧さ・一文の長さ・話の運びの組み合わせを変え、名前を隠してもだれの台詞か分かるようにする。口ぐせで見分けさせない。獣や魔物には `creed` だけでよい。欄がなくても点検は通り、GMがその場で考える。

どちらの場合も、`public`（見た目）、`ties`（このシナリオのほかの人との関係）、`motivation`（何がしたいか）、`secret`（隠していること、どうされたら動くか）、`knows`（知っていること）、`attitude`（初期態度）を持たせる。AIがNPCを演じるときの拠り所になる。門番や祭壇の主のように、その場所を離れない相手には `"stays": true` を書く。倒すには必ず判定に勝つ必要があり、PCが倒れて目を覚ましたあとも、ほかの敵と違ってそこに残る。GMには「この場所を離れない」と伝わる。初めて会う場面で名前を伏せたい相手には、`stranger` に名乗る前の呼び方（「剣を背負った若い男」。30字まで）を書く。物語に名前が出るまで、画面の候補や一覧はその呼び方を使い、GMも名前を書かない（1人用で、遊ぶ人の登録票にその名前が書いてあれば、はじめから名前で出す）。人物には `face` に顔の絵の `id`（`data/backgrounds.json` の `faces`）も書ける。書いておくと、「この場にいる者」と「会った人」の名前の横と、その人の名前が初めて物語に出た所に顔が出る。合う顔がなければ書かない（一覧では頭文字の丸になる）。

助けた子どもや道案内のように、途中から一行について歩くNPCには、`follow` に条件（下の「条件」と同じ形）を書く。条件を満たしている間は、一行が場所を移るときに一緒に移り、画面には「同行中」と出る。満たさなくなれば、その場所に残る。

```json
"follow": { "all": [{ "flag": "child_with_party", "eq": true }, { "flag": "reached_town", "eq": false }] }
```

### 条件と効果の書き方

条件は次の組み合わせで書く。

```json
{ "flag": "barn_unlocked", "eq": true }
{ "all": [ 条件, 条件 ] }
{ "any": [ 条件, 条件 ] }
{ "not": 条件 }
```

効果は配列で書く。`setFlag` / `value`、`moveParty`、`giveItem` / `to`、`takeItem`、`spawnNpc` / `at`、`npcAttitude` / `value`、`npcLeaves`（NPCがその場から去る。倒れているNPCには効かない）、`damage` / `to` / `armor`、`money` がある。`spawnNpc` は、すでにいるNPCを別の場所へ移すときにも使える（HPと態度は初めの値に戻る。PCの連れなら、連れのまま動かす）。死んだNPCは出てこない。

### 出来事（前の形）

前の形のシナリオには、条件がそろうと起きる出来事が書いてある。いまも動くが、筋書きになりやすいので、新しく作るシナリオでは使わない。

```json
{ "id": "rat_flees", "trigger": { "type": "npcDefeated", "npc": "giant_rat" }, "once": true,
  "gmText": "AIへの説明", "effects": [{ "setFlag": "rat_driven_off", "value": true }] }
```

`trigger.type` は `enterLocation`（場所に入った）、`flag`（条件を満たした）、`npcDefeated`（NPCを倒した）、`time`（時刻）、`round`（行動の回数が `round` の数に達した。複数人の卓では、全員がひと通り行動して1回と数える）。出来事が、ある場所にPCがいてこそのもの（目の前で品を渡される、など）なら `at` にその場所のidを、だれかのそばにいてこそのもの（手を握られる、など）なら `with` にその人のidを書く。PCがそこにいなかったときは、品を渡さず、PCの見ていない所で起きたこととして控える（`offstage`）。1回だけの出来事には `once: true` を付ける。発火の判定はコードが行い、`gmText` をAIに渡して描写させる。

### 結末（前の形）

`{ id, title, condition, text, rewards }`。前の版では、条件がそろうとこの文が出て冒険が終わった。したことと食い違うことがあったので、いまは条件がそろっても終わらず、文も報酬も使わない。最後の場面は、遊ぶ人が終えると決めたときに、起きたことからGMが書く（`docs/ai-gm.md` の「終わり方と最後の場面」）。書いてあっても点検の問題にはならない。工房では中身を読める。消すときは、AIに頼むか、データを直接書き換える。

## 5. セッション

### 1人用（実装済み）

1人用のセッションは、本人専用の領域に置く（他の参加者からは読めない）。

| パス | 中身 |
|---|---|
| `data/users/{uid}/sessions/items/{sid}` | セッションの状態（下記） |
| `data/users/{uid}/sessions/items/{sid}/log/{0000〜}` | ログを20件ずつまとめた文書 `{ entries: [...] }` |

セッションの状態は `engine/resolve.mjs` の `initSession` が作る。主な項目は、写したワールド（`world`）とシナリオ（`scenario`）とその版、写したキャラクター（`pc`、現在のHP・MP・持ち物を含む）、現在地、フラグ、NPCの状態（HP・態度・場所・倒れたか）、発見した手がかり、発火した出来事、判定済みの危険、行動回数、会った人（`met`）、触れた品と金（`touched`。描写の効果で二重に動かさないため）、日付と時刻（`day` / `time`）、最後の描写の終わりの1文（`lastLine`。冒険の一覧の「続きから」に出す）、ほかの冒険から伝わった変化（`news`）、始まりの場面を書いたときに決めた因縁（`bond`。`tie` は主人公とこの話の関わり、`foe` は憎まれ役の名前・したこと・ほしいもの・次にすること、`stake` は放っておくと失うもの。GMだけが知る）、始まりの場面を書き直すときに元へ戻すための控え（`before`。最初の行動で消える）、あらすじ、次の描写に回す出来事、結末である。

GMが即興で作り足した物は、写したシナリオ（`scenario`）に `made: true` を付けて書き加える（idは `made_place1` のような形）。「見張り」のように、呼び名だけで名前のない人には `role: true` も付く。ほかに、行動の数（`turns`）、PCの見ていない所で起きたこと（`offstage: [{ at, place, text, when }]`）、GMの手帳（`plan: { aims: { PCのid: 目当て }, next, open: [片づいていないこと], aimAt: { PCのid: 目当てを書いたときの場所 } }`。1人用のidは `pc`）、申し出ている結末の題（`closing: { title }`）と、断ったあと次に申し出てよくなる回（`closingAfter`）を持つ。

終わった冒険には `ending: { id, title, text, pending?, told? }` が付く。最後の場面をまだ書いていない間は `pending: true` で、書けたら `text` が入って `told: true` になる。`told` も `pending` もなければ、前の版で終わった冒険である。そのうち `id` が `made` のものにはGMの書いた結末が入っていて、ほかの `id` は用意の文で終わったものなので、書き直しを頼める。どれも、なければ無いものとして扱うので、前の版の冒険もそのまま続けられる。

ログの1件は、種類（`intro` / `action` / `ooc` / `refuse` / `system` / `ending`）、行動文、裁定、出目、結果の要約、描写、採用した効果と採用しなかった効果（理由つき）を持つ。画面に見せるために、次の項目が加わる（前の版で保存した記録にはない。なくても表示できる）。

| 項目 | 中身 |
|---|---|
| `outcome` | 行動の結論 `lines` と変わったこと `chips`（どちらも `{ t: 文, tone: good / bad / clue / 空 }`）。場所を移ったら、着いた場所 `place: { id, name, when }`。描写の効果で変わった分は `after` に分け、本文のあとに出す（読む前に中身が見えないように）。話の中で分かったことには `noted: true` が付き、「手がかりを書きとめた」に畳む |
| `meets` | この記録で初めて名前が出た、その場にいる人の `id` の列。描写の横に顔の絵を出すのに使う（顔の絵のある人だけ） |
| `adj` | GMの裁定。1回の行動で続けてしたことは `adj.then` に、実際にした分だけを順に持つ（中身は `adj` と同じ形）。`sets` は、うまくいったときに立てるフラグのid |
| `via` | 1回の行動で通り抜けた場所のidの列。足どりに数える |
| `rolls[].show` | 札に出す言い方。振った側 `side`（`pc` / `foe` / `npc` / `pet`）、名前 `by`、判定の種類 `tag`、名前 `what`、目標の内訳 `base` と `mods`（PCの分だけ） |
| `untold` | 描写が届かなかった訳。そのときの裁定と結果は、セッションの状態の `untold` に控え、描写だけを頼み直すのに使う（次の行動を始めると消える） |

書きかけの行動文は、保存先ではなく端末（localStorage の `isekai-trpg.draft.{sid}`）に置く。

保存していない世界とシナリオも端末に置く（`isekai-trpg.drafts.world` と `isekai-trpg.drafts.scenario`。idごとに1件）。入れるのは保存していないものだけで、保存するか捨てると消える。読み書きは `app/workshop/drafts.mjs` の `draftShelf(kind)` を通す。

| 項目 | 内容 |
|---|---|
| `key` / `data` | idと、いまの中身。一度も保存していないものの `key` は `draft_` で始まる |
| `source` / `base` | 一度も保存していなければ `draft` と `null`、保存してある自分の物を直している途中なら `mine` とそのid |
| `stamp` / `print` | 書き始めたときに保存されていた物の、保存した時刻と中身の指紋。別の端末で保存し直されたことに気づくのに使う |
| `dirty` | 保存していない変更があるか |
| `past` / `ahead` | AIの手直しの控え（5回分まで）と、元に戻したあとでやり直す分。頼む前とAIの答えを持ち、いまの中身と突き合わせて、AIが変えた所だけを戻す（`app/workshop/merge.mjs`） |

制作者の見え方で開いている自分の世界とシナリオのidは、`isekai-trpg.maker-view` に覚えておく。

`{uid}` がない参加者（組織外の編集者など）は、端末内に保存する。

### 複数人用（実装済み）

複数人の卓は、共有の領域に置く。`{席}` は参加するときに作る席のid。

| パス | 中身 | 書く人 |
|---|---|---|
| `sessions/{sid}` | 卓の札。一覧に出す要点だけ（題名、世界、状態、参加者の名前、いま番の席、いまいる場所、最後の描写の終わりの1文 `last`、結末）。ひそかな行動の描写は `last` に入れない | 卓を立てた人、手番ロックを持つ端末、席の本人（`people` の自分の分） |
| `sessions/{sid}/parts/state` | 冒険の状態（下記） | 手番ロックを持つ端末 |
| `sessions/{sid}/log/{0000〜}` | ログを20件ずつまとめた文書 `{ entries: [...] }` | 手番ロックを持つ端末 |
| `sessions/{sid}/seats/{席}` | `{ by: [識別子…], pc, joinedAt, left?, growth?, home?, news? }`（`left` は一行から抜けた印。抜けたあとも、本人が持ち物を登録票へ戻せるように席を残す。`home` は持ち帰りが済んだ印、`news` は自分のほかのキャラクターが世界に残した変化）。`by` に自分の識別子がある席が自分の席 | 本人 |
| `sessions/{sid}/moves/{席}` | 書いた行動 `{ id, text, at }`。`text` が空なら取り下げ | 本人 |
| `sessions/{sid}/sealed/{席}` | 対決で、その席が出した封（下記）。1席1文書で、巡ごとに上書きする | 本人 |
| `sessions/{sid}/talk/{席}` | 相談の発言 `{ items: [{ at, text }] }`（新しい50件） | 本人 |
| `sessions/{sid}/here/{席}` | その席の人の様子 `{ on, at, ai }`（`on` は open＝見ている・typing＝書いている・away＝離れている、`ai` はその端末でGMのAIを使えるか） | 本人 |
| `sessions/{sid}/lock/turn` | 手番ロック（`acquire` によるリース）と、解決中の表示に使う `{ by, label, until, pid, shown }`。`shown` は、待っている人に描写より先に見せる中身で、いつもの行動なら `{ action, adj, rolls, outcome }`、対決なら `{ clash: true, parts }`。見せるものがなければ `null` | ロックを取る端末 |
| `worlds/{wid}` | 卓で共有した自作の世界。`secrets`・`gmGuide`・`gacha` を除いた写し。`{wid}` は `元のid_作った人の印`。`originId` に元のidを残し、冒険の記録を同じ世界のものとして引けるようにする | 卓を立てた人 |

「書く人」は画面の側の決まりで、データベースの規則で強制してはいない。

冒険の状態は `initParty` が作る。1人用との違いは次のとおり。

| 項目 | 中身 |
|---|---|
| `kind` | `"party"` |
| `status` | `lobby`（控室）/ `active` / `down`（全員が倒れた）/ `ended` |
| `members` | PCのid（`pc1`、`pc2`…）を加わった順に並べたもの。抜けても番号は使い回さない |
| `pcs` | `{ pc1: キャラクターと現在の状態 }`。抜けたPCは `away: true` |
| `seatOf` | `{ pc1: 席のid }` |
| `actor` | いま行動している（最後に行動した）PC |
| `joined` / `left` | 途中から加わった・抜けた人の、そのときのログの件数。記録に入れる範囲を決める |
| `absent` / `leftWith` | いったん抜けて戻った人の、いなかった区間（`{ pc2: [[抜けた件数, 戻った件数]] }`）/ 抜けたときのあらすじと、会った人の様子。別れたあとのことを、本人の記録に入れないために使う |
| `met` | これまでに同じ場所で会ったNPC。記録に載せる人を決める |
| `acted` / `round` | この巡で行動を終えたPC / 終わった巡の数 |
| `done` | `{ pc1: 最後に解決した行動のid }`。`moves` のidと同じなら解決済み |
| `rev` | 書き込みごとに1つ増える通し番号。先を越されたかの確認に使う |
| `clueOwner` | ひそかに見つけた手がかりと、それを知るPCの列（`{ 手がかりのid: ["pc1", "pc2"] }`。前の版では1人のidだけが入っている。どちらも読める） |
| `secretNotes` | ひそかな行動の要約と、それを知るPC（新しい20件。GMのAIに渡す） |

エンジンの中では、`s.pc` が `s.pcs[s.actor]` と同じものを指す。保存するときは `packParty` で外し、読んだら `setActor` で戻す。ログの1件には、行動した人（`who`、`pid`）と公開範囲（`visibility`：`all` / `actor`）が加わり、種類に `pass`（様子を見た・飛ばした・別れた）が増える。

#### 対決

`sealed/{席}` の中身は、段階が進むごとに増える。`no` は回の通し番号で、いまの回と違うものは読まない。

| 段階 | 増える項目 |
|---|---|
| `seal` | `hash`（本文・振り直し・身を守るかのハッシュ）、`seedHash`（種のハッシュ） |
| `open` | `text`、`reroll`（失敗したら使う力のid）、`hold`（何もせず身を守る）、`salt` |
| `judge` | `objecting`（異議を出した裁定のPCのid。裁定し直しの間、ほかの人にも見せる）、`vote: { done, objections: { PCのid: 裁定し直した結果 または "ask" } }`。`"ask"` は、進める端末に裁定し直しを頼む |
| `choose` | `choice`（選んだ案の番号） |
| `roll` | `seed` |

開く前の中身は、本人だけが読める `data/users/{uid}/sealed/items/{sid}` に `{ no, list: [{ open, hashes }] }`（書き直した分を含む新しい8件）として控える。`{uid}` がない参加者は端末内に置く。

冒険の状態には、対決の間だけ `clash` が加わる：`{ by, no, turn, phase, out: [身を引いたPC], seals: { PCのid: ハッシュ }, acts: { PCのid: 行動と裁定 }, carried }`。このほか、PVPの設定 `pvp: { mode, zones, nonLethal }`、使った異議の数 `objections`、返事待ちの契約 `offers` を持つ。結んだ契約 `pacts` は、相手がPCなら `with` にそのidが入る。始まる前の状態には、`pvp` を変えた跡 `pvpWas: [{ mode, nonLethal, seats, by }]`（変わる前の内容、そのとき加わっていた席、変えた人。新しい20件）が入る。

ログの種類には、対決の1巡 `clash` と、本人にだけ見せる差し戻し `duel-ask` が加わる。`clash` は `{ no, turn, by, parts, narration, effects, seals, mixed, ended }`。`parts` は解決した順の行動（本文・裁定・異議の前後・出目・結果、画面の1行にする要点 `gist`）、`seals` は検算に使う封の中身、`mixed` は合わせた乱数の種、`ended` は対決が終わった理由（`over` / `moved` / `settled` / `calm`）である。

1文書の上限は256KiB、1つのArtifactのデータベースは25,000文書までである。
