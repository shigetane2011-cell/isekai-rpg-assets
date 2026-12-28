// 1回の行動の流れ：①裁定（AI）→ 検証 → ②解決（engine/resolve.mjs）→ ③描写（AI）→ 効果の検証と適用。
// 1人用と複数人の卓が同じものを使う。画面にも保存先にも触れないので、将来サーバーへ移すときもそのまま使える。
import {
  sanitizeAdjudication, resolveAction, runEvents, applyNarrationEffects, rerollFrom, isParty,
} from '../../engine/resolve.mjs';
import { rerollChoices } from '../../engine/powers.mjs';
import { buildAdjudicationPrompt, buildNarrationPrompt, splitNarration, parseEffects, resultLines, buildSummaryPrompt } from './prompts.mjs';

export const SUMMARY_EVERY = 12;

/** とれない行動の訳。内部のidや、まだ見つけていない道の名前が入ったものは、参加者には見せない。 */
export function refusal(problems) {
  const open = problems.filter((p) => !/"|[a-z_]{4,}/.test(p) && !p.startsWith('出口'));
  return open.length ? `今はその行動はとれません（${open.join('、')}）` : '今はその行動はとれません。相手や行き先、やり方を変えて試してください。';
}

/**
 * 行動を1つ解決する。渡した s は書き換えず、新しい状態と、記録に足すものを返す。
 *   askReroll(options, rolls) → 選んだもの | null   失敗を変えられる力が残っているときに呼ぶ。省くとそのまま受け入れる
 *   onProgress({ phase, adj, rolls, narration, state })   途中経過
 * 裁定までに失敗したら投げる（状態は何も変わっていない）。描写に失敗したら、結果だけを文章にして続ける。
 */
export async function playTurn({ rules, data, gm, s, log, text, signal, askReroll = null, onProgress = () => {} }) {
  const who = isParty(s) ? { pid: s.actor, who: s.pc.name || '名前なし' } : {};
  const ask = (problems) => gm.json(buildAdjudicationPrompt(rules, data, s, log, text, problems), { tier: 'default', effort: 'low', fresh: true, signal });

  // ① 裁定（差し戻しは1回まで）
  onProgress({ phase: 'GMが裁定しています…' });
  let san = sanitizeAdjudication(rules, s, await ask());
  if (san.problems.length) {
    onProgress({ phase: 'GMが裁定を見直しています…' });
    const again = sanitizeAdjudication(rules, s, await ask(san.problems));
    san = again.problems.length ? { adj: { kind: 'refuse', reason: refusal(again.problems) } } : again;
  }
  const { adj } = san;
  if (adj.kind === 'ooc' || adj.kind === 'refuse') {
    return { s: structuredClone(s), acted: false, entries: [{ type: adj.kind, action: text, question: adj.question, reason: adj.reason, ...who }] };
  }

  // ② 解決（ここから先は状態が変わる。中止しても結果は残す）
  // 失敗を変えられる力が残っていれば選んでもらうため、写しの上で解決し、決まってから採用する
  let trial = structuredClone(s);
  let res = resolveAction(rules, trial, adj);
  while (askReroll && !signal?.aborted) {
    const used = res.reroll?.ids ?? [];
    const options = rerollChoices(rules, s.pc, res)
      .map((o) => ({ ...o, left: o.left - used.filter((id) => id === o.id).length })).filter((o) => o.left > 0);
    if (!options.length) break;
    onProgress({ phase: '', adj });
    const choice = await askReroll(options, [res.mainRoll, res.opposedRoll].filter(Boolean));
    if (!choice) break;
    trial = structuredClone(s);
    res = resolveAction(rules, trial, adj, undefined, rerollFrom(res, choice));
  }
  s = trial;
  const gmTexts = [...(s.pendingGmTexts ?? []), ...runEvents(rules, s, res)];
  s.pendingGmTexts = [];
  // 敵の手番や移動など、一行の全員に関わることが起きたら、ひそかな行動のままにはできない
  if (isParty(s) && (res.npcActions.length || res.moved || res.hazards.length || res.rewound || gmTexts.length || s.ending)) adj.visibility = 'all';
  onProgress({ phase: 'GMが結果を描写しています…', adj, rolls: res.rolls, narration: '', state: s });

  // ③ 描写
  let narration = '';
  let effects = [];
  try {
    const full = await gm.text(buildNarrationPrompt(rules, data, s, log, text, adj, res, gmTexts), {
      tier: 'default', fresh: true, signal,
      onText: ({ text: t }) => onProgress({ narration: splitNarration(t).narration }),
    });
    const sp = splitNarration(full);
    narration = sp.narration;
    effects = parseEffects(sp.effectsText);
  } catch (e) {
    // 出来事の文はGMへの説明なので、そのまま見せずに次の描写へ回す
    narration = `（描写を用意できませんでした：${e.message}）\n${resultLines(rules, s, adj, res).join('\n')}${gmTexts.length ? '\nまわりで何かが動いた。くわしくは、次の描写で語られる。' : ''}`;
    s.pendingGmTexts = gmTexts;
  }

  const eff = s.status === 'active' && !res.rewound ? applyNarrationEffects(rules, s, effects)
    : { applied: [], dropped: effects.map((x) => ({ effect: x, why: res.rewound ? '時が巻き戻った' : 'PCが倒れている' })) };
  const after = { ...res, moved: null, defeated: [], tamed: [], ending: null };
  const later = runEvents(rules, s, after);
  if (after.rewound && !res.rewound) later.push(`PCは倒れたが「${after.rewound}」が起き、この行動の前まで時が巻き戻った。覚えているのはPCだけ`);
  if (later.length) s.pendingGmTexts = [...s.pendingGmTexts, ...later];

  const resultText = resultLines(rules, s, adj, res).join(' ／ ');
  const entries = [{ type: 'action', action: text, adj, rolls: res.rolls, resultText, narration, effects: eff, location: s.location, ...who }];
  if (isParty(s) && adj.visibility === 'actor') {
    entries[0].visibility = 'actor';
    s.secretNotes = [...(s.secretNotes ?? []), { pid: who.pid, text: `${adj.summary}（${resultText.split(' ／ ')[0]}）` }].slice(-20);
    const found = [...res.revealed, ...eff.applied.map((x) => x.revealClue).filter(Boolean)];
    if (found.length) s.clueOwner = { ...(s.clueOwner ?? {}), ...Object.fromEntries(found.map((id) => [id, who.pid])) };
  }
  if (s.ending && !log.some((e) => e.type === 'ending')) entries.push({ type: 'ending', title: s.ending.title, narration: s.ending.text });
  return { s, acted: true, entries };
}

/** 行動がたまっていれば、あらすじをまとめ直す。まとめたら true。失敗しても次の機会にやり直せる。 */
export async function summarize(gm, s, log) {
  const actions = log.filter((e) => e.type === 'action');
  if (actions.length - (s.summaryUpTo ?? 0) < SUMMARY_EVERY) return false;
  try {
    const text = await gm.text(buildSummaryPrompt(s, actions.slice(s.summaryUpTo ?? 0)), { tier: 'quick', fresh: true });
    s.summary = text.trim().slice(0, 1200);
    s.summaryUpTo = actions.length;
    return true;
  } catch { return false; }
}
