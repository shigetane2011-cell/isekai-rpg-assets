// 冒険の始まりに置く2行：自分が誰で何を目指しているかと、この話の入り口。AIには頼まず、登録票とシナリオの紹介から作る。

const bare = (x) => String(x ?? '').replace(/\s+/g, ' ').trim().replace(/[。．.\s]+$/, '');

/** 自分のこと。登録票の書いてある欄だけで文を作る（どの欄も、何と書いてあるかは分からないので、欄ごとに文を切る）。 */
export function aboutMe(rules, pc) {
  const og = pc.origin ?? {};
  const type = rules.origins.get(og.type);
  const race = bare(og.present?.race);
  const standing = bare(og.present?.standing);
  const past = type?.reincarnated === false ? '' : bare(og.past?.occupation);
  const now = [race && race !== '人間' ? race : '', standing].filter(Boolean);
  const who = past || now.length ? '' : bare(String(pc.concept ?? '').split(/[。\n]/)[0]);
  return [
    `あなたは${pc.name || '名前のない旅人'}`,
    past ? `前世は${past}` : '',
    now.length ? `いまは${now.join('、')}` : '',
    who,
    bare(og.goal) ? `目的：${bare(og.goal)}` : '',
  ].filter(Boolean).map((x) => `${x}。`).join('');
}

/** 始まりの2行。me は自分のPC（見ているだけの人は null）。GMがこの主人公に合わせて始まりを書いたなら、シナリオの紹介は重なるので出さない。 */
export const openingLines = (rules, s, me) => [me ? aboutMe(rules, me) : '', s.bond ? '' : String(s.scenario.summary ?? '').trim()].filter(Boolean);
