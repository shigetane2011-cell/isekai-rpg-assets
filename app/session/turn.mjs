// 1回の行動の流れ：①裁定（AI）→ 検証 → ②解決（engine/resolve.mjs）→ ③描写（AI）→ 効果の検証と適用。
// 1人用と複数人の卓が同じものを使う。画面にも保存先にも触れないので、将来サーバーへ移すときもそのまま使える。
import { sanitizeAdjudication, resolveAction, runEvents, endTurn, applyNarrationEffects, rerollFrom, isParty, hasHostile, setActor, release, meet, aimedAt } from '../../engine/resolve.mjs';
import { sanitizeSteps, whyStop, paidFor, squeeze, resolveNext, joinResults, addResult, stepsOf, stepName } from '../../engine/steps.mjs';
import { rerollChoices } from '../../engine/powers.mjs';
import { passOffer, keepStory, ROLLED } from '../../engine/improv.mjs';
import { tidyCast } from '../../engine/cast.mjs';
import { buildAdjudicationPrompt, buildNarrationPrompt, buildOpeningPrompt, buildEndingPrompt, splitNarration, splitOpening, splitEnding, parseEffects, resultLines, buildSummaryPrompt, OUTCOME } from './prompts.mjs';
import { outcomeOf, changesAfter, firstMet, veil } from './outcome.mjs';

export const SUMMARY_EVERY = 12;
/** 判定のある段で、うまくいったか。 */
const won = (x) => ROLLED.includes(x.adj.kind) && ['success', 'hit'].includes(x.res.outcome);

/** 場所を作り足すときの断りは、GMに向けた書き方なので、遊ぶ人に向けて言い直す（まだ知らない場所の名前は出さない）。 */
const PLAIN = [
  [/ので、動けない。先に/, (p) => `${p.split('ので、動けない')[0]}ので、動けない。まず、${p.includes('助け出す') ? '助け出す' : 'そこから抜け出す'}行動を書いてほしい`],
  [/へは、まだ通れない/, () => 'そこへは、まだ行けない'],
  [/^いまいる場所が/, () => 'もう、その場所にいる'],
  [/作り足せる場所は、もういっぱい/, () => 'いまは、新しい場所へは足をのばせない。行ったことのある所か、話に出てきた所で続けてほしい'],
];

/** とれない行動の訳。内部のidや、まだ見つけていない道の名前が入ったものは、参加者には見せない。 */
export function refusal(problems) {
  const open = problems.map((p) => PLAIN.find(([re]) => re.test(p))?.[1](p) ?? p).filter((p) => !/"|[a-z_]{4,}/.test(p) && !p.startsWith('出口'));
  return open.length ? `今はその行動はとれない。${open.join('。')}。` : '今はその行動はとれない。相手や行き先、やり方を変えて試してほしい。';
}

/**
 * ①裁定：AIに裁定させ、検証する。形やルールに合わなければ、1回だけ差し戻す。それでも合わなければ「できない」にする。
 * 続きの段（then）だけが合わないときも1回差し戻し、それでも合わなければ、成り立つ段までを採る。
 * clash は対決のとき、同時に出された全員の行動 { PCのid: 文 }。対決では、1回に1つの行動しかとれない。
 */
export async function adjudicate({ rules, data, gm, s, log, text, signal, clash = null, onRetry = () => {} }) {
  const ask = (problems) => gm.json(buildAdjudicationPrompt(rules, data, s, log, text, problems, clash), { tier: 'default', effort: 'low', signal });
  const check = (raw, lenient) => (clash ? { ...sanitizeAdjudication(rules, s, raw), later: [] } : sanitizeSteps(rules, s, raw, { lenient }));
  const san = check(await ask());
  const wrong = [...san.problems, ...san.later];
  if (!wrong.length) return san.adj;
  onRetry();
  const again = check(await ask(wrong), true);
  if (!again.problems.length) return again.adj;
  return san.problems.length ? { kind: 'refuse', reason: refusal(again.problems) } : san.adj;
}

/**
 * 行動を1つ解決する。渡した s は書き換えず、新しい状態と、記録に足すものを返す。
 *   askReroll(options, rolls) → 選んだもの | null   失敗を変えられる力が残っているときに呼ぶ。省くとそのまま受け入れる
 *   onProgress({ phase, adj, rolls, outcome, narration, state })   途中経過
 * 裁定までに失敗したら投げる（状態は何も変わっていない）。描写に失敗したら、結果はそのままにして、描写だけを頼み直せるように控える（tellAgain）。
 */
export async function playTurn({ rules, data, gm, s, log, text, signal, askReroll = null, onProgress = () => {} }) {
  const who = isParty(s) ? { pid: s.actor, who: s.pc.name || '名前なし' } : {};
  const was = s; // 行動の前の状態。変わったことを調べるのに使う
  const spoken = (narration = '') => veil(s, [...log, { action: text, narration, ...who }], who.pid); // まだ名前の出ていない人は、名乗る前の呼び方で書く

  // ① 裁定
  onProgress({ phase: 'GMが裁定しています…' });
  const adj = await adjudicate({ rules, data, gm, s, log, text, signal, onRetry: () => onProgress({ phase: 'GMが裁定を見直しています…' }) });
  // 争ってよい場所で、ほかのPCに手を出そうとした。対決を始めてもらうため、本人にだけ知らせて差し戻す
  const duel = stepsOf(adj).find((x) => x.kind === 'clash');
  if (duel) {
    return { s: structuredClone(s), acted: false, entries: [{ type: 'duel-ask', action: text, target: duel.target, visibility: 'actor', ...who }] };
  }
  if (adj.kind === 'ooc' || adj.kind === 'refuse') {
    return { s: structuredClone(s), acted: false, entries: [{ type: adj.kind, action: text, question: adj.question, reason: adj.reason, ...who }] };
  }

  // 続きの段のどれかがひそかな行動なら、全体をひそかな行動として扱う。先にみんなで移るものは隠しきれないので、本人にだけ知らせて分けてもらう
  const steps = stepsOf(adj);
  const secret = isParty(s) && steps.some((x) => x.visibility === 'actor');
  if (secret) {
    if (steps.slice(0, steps.findIndex((x) => x.visibility === 'actor')).some((x) => x.kind === 'move')) {
      return { s: structuredClone(s), acted: false, entries: [{ type: 'refuse', action: text, reason: '仲間に気づかれずにすることは、みんなで移るのと一緒には書けない。先に移ってから、次の行動で書いてください。', visibility: 'actor', ...who }] };
    }
    adj.visibility = 'actor';
  }

  // ② 解決（ここから先は状態が変わる。中止しても結果は残す）。続きの段があれば、選び直しになる所まで順に解決する
  const gmTexts = [...(s.pendingGmTexts ?? [])];
  const old = gmTexts.length; // ここまでは、前の描写のあとに起きて、まだ書いていない出来事
  const seen = new Set([s.location, ...log.flatMap((e) => [...(e.via ?? []), e.location]).filter(Boolean)]);
  const [first, ...more] = steps;
  const hold = more.length > 0; // 卓の巡の終わりは、全部の段が済んでから
  const done = [];
  const turns = (was.turns ?? log.filter((e) => e.type === 'action').length) + 1; // 何回目の行動か
  const states = [was]; // 段ごとの、前の状態
  let here = was; // いまの場所に着いたときの状態。そこにいる人や道の変化を調べるのに使う
  let stopped = null;
  let owed = false; // 失うものを払って先へ進んでいるので、この先に閉じた道があれば、よけて通れるか
  for (let step = first; step; step = more.shift()) {
    const tried = done.findLast((x) => ROLLED.includes(x.adj.kind));
    if (step.ways && !ROLLED.includes(step.kind) && tried && !won(tried)) { // 用意と別のやり方で同じことをするのは、その手前の判定がうまくいったときだけ
      step.sets = step.sets.filter((id) => !(id in step.ways));
      delete step.ways;
    }
    const from = s;
    const run = (on, re) => (done.length ? resolveNext(rules, on, step, undefined, re, done[0].res.before) : resolveAction(rules, on, step, undefined, re, null, hold));
    // 失敗を変えられる力が残っていれば選んでもらうため、写しの上で解決し、決まってから採用する
    const copy = () => Object.assign(structuredClone(from), { turns });
    let trial = copy();
    let res = run(trial, null);
    while (askReroll && !signal?.aborted) {
      const used = res.reroll?.ids ?? [];
      const options = rerollChoices(rules, from.pc, res)
        .map((o) => ({ ...o, left: o.left - used.filter((id) => id === o.id).length })).filter((o) => o.left > 0);
      if (!options.length) break;
      onProgress({ phase: '', adj });
      const choice = await askReroll(options, spoken()([res.mainRoll, res.opposedRoll].filter(Boolean)));
      if (!choice) break;
      trial = copy();
      res = run(trial, rerollFrom(res, choice));
    }
    s = trial;
    if (res.urgeFailed) delete step.onPc; // 手を出せずに終わったので、相手が決めることは残らない
    const texts = runEvents(rules, s, res);
    gmTexts.push(...texts);
    done.push({ adj: step, res });
    if (res.moved) here = structuredClone(s);
    if (more.length) {
      const paid = paidFor(step, res); // 失うものと引きかえに、先へ進む
      const bound = paid && step.frees ? structuredClone(s) : null;
      owed ||= paid;
      const next = owed ? squeeze(s, more[0]) : more[0];
      if (bound) release(s, step.frees);
      const why = signal?.aborted ? 'over' : whyStop(rules, from, s, step, res, next, { told: texts.length, seen, secret, rolled: owed || done.some(won) });
      if (why && bound) s = bound; // 進めないなら、捕まったまま
      if (!why && paid) res.paid = step.anyway;
      if (!why && next !== more[0]) { more[0] = next; owed = false; }
      if (why) { stopped = { why, left: more.filter((x) => !x.hop).map((x) => stepName(s, x)).filter(Boolean) }; break; }
    }
    seen.add(s.location);
    states.push(s);
  }
  const round = hold && isParty(s) ? endTurn(rules, s, done[0].res.before, hasHostile(was)) : null;
  if (round) {
    gmTexts.push(...runEvents(rules, s, round));
    addResult(done.at(-1).res, round);
  }
  if (adj.then) { // 記録に残すのは、実際にした段だけ
    adj.then = done.slice(1).map((x) => x.adj);
    if (!adj.then.length) delete adj.then;
  }
  for (const x of done) delete x.adj.made; // 作り足した物は、もう状態に入っている
  const res = joinResults(done);
  s.turns = turns;
  delete s.before; // 始まりの場面は、もう書き直さない
  passOffer(s); // 終わりの申し出を受けずに続けた
  if (stopped && stopped.why !== 'over') res.stopped = stopped;
  if (res.moved) res.from = was.location; // 出発した場所で見つけた手がかりも、描写の効果で受け付けるため
  delete s.untold; // 届かなかった前の描写は、もう頼み直せない（場面が先へ進むため）
  s.pendingGmTexts = [];
  // 敵の手番や移動など、一行の全員に関わることが起きたら、ひそかな行動のままにはできない
  if (isParty(s) && (res.npcActions.length || res.moved || res.hazards.length || res.rewound || gmTexts.length)) adj.visibility = 'all';
  onProgress({ phase: 'GMが結果を描写しています…', adj, ...spoken()({ rolls: res.rolls, outcome: outcomeOf(rules, was, s, adj, res, here) }), narration: '', state: s });

  // ③ 描写
  const shown = new Set((s.offstage ?? []).filter((x) => x.at === s.location)); // この場所で、PCのいない間に起きていたこと。今回の描写に渡す
  const told = await tell({ rules, data, gm, s, log, text, adj, res, gmTexts, old, signal, onProgress });
  const before = structuredClone(s); // 描写の前。描写で変わった分は、本文を読んだあとに出すので、分けて調べる
  let eff = { applied: [], dropped: [] };
  if (told.error) {
    // 出来事の文はGMへの説明なので、そのまま見せない。頼み直すか、次の行動の描写へ回す
    s.pendingGmTexts = gmTexts;
    s.untold = { i: log.length, text, adj, gmTexts, ...(old ? { old } : {}), res: brief(res), ...who };
  } else eff = settle(rules, s, res, told, adj);

  if (!told.error && s.offstage) s.offstage = s.offstage.filter((x) => !shown.has(x)); // 描写に出したので、もう控えておかなくてよい

  const after = changesAfter(rules, before, s, eff);
  const { rolls, outcome, resultText } = spoken(told.narration)({ rolls: res.rolls, outcome: { ...outcomeOf(rules, was, before, adj, res, here), ...(after.length ? { after } : {}) }, resultText: resultLines(rules, s, adj, res).join(' ／ ') });
  const via = done.map((x) => x.res.moved).filter(Boolean).slice(0, -1); // 通り抜けた場所
  const entries = [{
    type: 'action', action: text, adj, rolls, resultText, outcome, narration: told.narration, effects: eff, location: s.location, ...(via.length ? { via } : {}), ...who, ...(told.error ? { untold: told.error } : {}),
  }];
  if (isParty(s) && adj.visibility === 'actor') {
    entries[0].visibility = 'actor';
    s.secretNotes = [...(s.secretNotes ?? []), { pid: who.pid, text: stepsOf(adj).map((x, i) => `${x.summary}（${OUTCOME[(res.steps?.[i]?.res ?? res).outcome] ?? '—'}）`).join('、') }].slice(-20);
  }
  ownClues(s, was, [...res.revealed, ...eff.applied.map((x) => x.revealClue).filter(Boolean)], entries[0].visibility === 'actor' ? who.pid : null);
  addMeets(entries[0], log, [...states, s]);
  return { s, acted: true, entries };
}

/** ひそかな行動で初めて分かったことは、その人だけのもの。みんなの前で分かったことは、もうだれのものでもない。was は行動の前の状態、pid はひそかに動いた人（みんなの前なら null）。 */
function ownClues(s, was, found, pid) {
  if (!isParty(s) || !found.length) return;
  const own = { ...(s.clueOwner ?? {}) };
  for (const id of found) if (!pid) delete own[id]; else if (!was.revealedClues.includes(id)) own[id] = [pid]; else if (own[id]) own[id] = [...new Set([own[id], pid].flat())]; // 別のPCも、ひそかに知った
  s.clueOwner = own;
}

/** 結果のうち、描写に要るものだけ。行動の前の状態などは大きいので落とす。 */
function brief({ before: _b, boost: _p, first: _f, reroll, steps, ...rest }) {
  return { ...rest, reroll: reroll && { force: reroll.force, names: reroll.names }, ...(steps ? { steps: steps.map((x) => ({ adj: x.adj, res: brief(x.res) })) } : {}) };
}

/** 描写で初めて名前の出た人を、記録に控える。 */
function addMeets(entry, log, states) {
  const meets = firstMet(log, entry.narration ?? '', states, entry.visibility === 'actor' ? entry.pid : null);
  if (meets.length) entry.meets = meets;
}

/** 描写を頼み、本文と、描写が提案した効果に分ける。届かなければ error に訳を入れ、本文はそこまでに届いた分にする。 */
async function tell({ rules, data, gm, s, log, text, adj, res, gmTexts, old = 0, signal, onProgress }) {
  let heard = '';
  try {
    const full = await gm.text(buildNarrationPrompt(rules, data, s, log, text, adj, res, gmTexts, old), {
      tier: 'default', signal,
      onText: ({ text: t }) => { heard = splitNarration(t).narration; onProgress({ narration: heard }); },
    });
    const { narration, effectsText, story } = splitNarration(full);
    return { narration, effects: parseEffects(effectsText), story };
  } catch (e) {
    return { narration: heard, effects: [], error: e.message };
  }
}

/** 描写の効果を検証して適用し、それで起きた出来事を次の描写へ回す。 */
function settle(rules, s, res, { effects, story }, adj) {
  const hidden = isParty(s) && adj.visibility === 'actor';
  if (!hidden) keepStory(s, story); // ひそかな行動のことは、みんなの最後の場面に出るので、残さない
  const steps = res.steps ?? [{ adj, res }];
  const earned = steps.some(won);
  const passed = res.moved ? [res.from, ...steps.map((x) => x.res.moved)] : [];
  // 途中で夜を明かしたら、通った場所のいまの様子は分からない。朝になってから通った所（寝た場所も）だけを、見てきた所とする
  const night = steps.findLastIndex((x) => x.adj.rest?.kind === 'night' && x.res.outcome === 'success');
  const since = steps.slice(night + 1).map((x) => x.res.moved).filter(Boolean);
  const saw = night < 0 ? passed : since.length ? [passed.slice(0, night + 2).findLast(Boolean), ...since] : [];
  const eff = s.status === 'active' && !res.rewound ? applyNarrationEffects(rules, s, effects, passed, { secret: hidden, earned, saw, beaten: steps.filter(won).flatMap((x) => aimedAt(x.adj)) })
    : { applied: [], dropped: effects.map((x) => ({ effect: x, why: res.rewound ? '時が巻き戻った' : 'PCが倒れている' })) };
  const last = res.steps?.at(-1).res ?? res; // 結論と判定の記録は、段ごとの結果から作る
  const after = { ...last, moved: null, defeated: eff.applied.filter((x) => x.dead).map((x) => x.npcLeaves), tamed: [] };
  const later = runEvents(rules, s, after);
  if (after.rewound && !res.rewound) later.push(`PCは倒れたが「${after.rewound}」が起き、この行動の前まで時が巻き戻った。覚えているのはPCだけ`);
  if (later.length) s.pendingGmTexts = [...s.pendingGmTexts, ...later];
  meet(s); // 描写で初めて出てきた人にも、もう会っている（この番で冒険が終わっても、最後の場面と記録に入るように）
  return eff;
}

/**
 * 届かなかった最後の描写だけを、もう一度頼む。裁定と結果は変えない。渡した s は書き換えず、新しい状態と、その行動から後ろを書き直した記録を返す。
 * また届かなければ投げる（何も変わらない）。
 */
export async function tellAgain({ rules, data, gm, s, log, signal, onProgress = () => {} }) {
  s = structuredClone(s);
  const { i, text, adj, res, gmTexts, old, pid } = s.untold;
  if (pid) setActor(s, pid);
  const was = structuredClone(s);
  const told = await tell({ rules, data, gm, s, log: log.slice(0, i), text, adj, res, gmTexts, old, signal, onProgress });
  if (told.error) throw { message: told.error };
  delete s.untold;
  s.pendingGmTexts = (s.pendingGmTexts ?? []).slice(gmTexts.length); // 渡した出来事だけを片づける。届かなかったあとに起きた分は、次の描写へ残す
  const eff = settle(rules, s, res, told, adj);
  const { untold: _u, meets: _m, ...entry } = log[i];
  ownClues(s, was, eff.applied.map((x) => x.revealClue).filter(Boolean), entry.visibility === 'actor' ? pid : null);
  const more = veil(s, [...log.slice(0, i + 1), { narration: told.narration }], pid)(changesAfter(rules, was, s, eff));
  const entries = [{ ...entry, narration: told.narration, effects: eff, outcome: { ...entry.outcome, ...(more.length ? { after: more } : {}) } }, ...log.slice(i + 1)];
  addMeets(entries[0], log.slice(0, i), [was, s]);
  return { s, log: log.slice(0, i), from: i, entries };
}

/** 用意の導入。GMが始まりの場面を書けなかったときは、これで始める。 */
export const plainOpening = (s) => [s.scenario.start?.introduction, s.scenario.locations.find((l) => l.id === s.location)?.public].filter(Boolean).join('\n\n');
/** まだ誰も行動しておらず、始まりの場面を書き直せるか。 */
export const canReopen = (s, log) => s.status === 'active' && !(s.turns > 0) && log.some((e) => e.type === 'intro') && !log.some((e) => e.action || e.type === 'clash');

/**
 * 始まりの場面を、遊ぶ主人公に合わせてGMに書いてもらう。シナリオの人物との因縁（s.bond）も、ここで決める。
 * 書き直しを頼んだときは、前に書いたときに変えた人の控えを、元に戻してから頼む。渡した s は書き換えない。届かなければ投げる（何も変わらない）。
 */
export async function tellOpening({ rules, data, gm, s, log, signal, onProgress = () => {} }) {
  s = structuredClone(s);
  if (isParty(s)) setActor(s, s.members[0]);
  const again = s.before ?? null;
  if (again) { Object.assign(s, { npcs: again.npcs, plan: again.plan ?? null }); Object.assign(s.scenario, { npcs: again.people, start: again.start }); }
  const before = structuredClone({ npcs: s.npcs, plan: s.plan ?? null, people: s.scenario.npcs, start: s.scenario.start });
  const i = log.findIndex((e) => e.type === 'intro');
  const told = s.bond ? log[i].narration : null; // 前に読んだ場面とは、違うものにする
  const full = await gm.text(buildOpeningPrompt(rules, data, s, told), { tier: 'complex', signal, onText: ({ text }) => onProgress({ narration: splitOpening(text).narration }) });
  const { narration, note, effects } = splitOpening(full);
  if (!narration) throw { message: '返ってきた文を読み取れませんでした。' };
  applyNarrationEffects(rules, s, effects);
  keepStory(s, note?.story);
  const line = (x, n) => (typeof x === 'string' && x.trim() ? x.replace(/\s+/g, ' ').trim().slice(0, n) : null);
  const ties = isParty(s) ? Object.entries(note?.tie ?? {}).filter(([id]) => s.pcs[id]).map(([id, x]) => [s.pcs[id].name || '名前なし', line(x, 300)]).filter(([, x]) => x).map(([who, x]) => `${who}：${x}`).join('　') : line(note?.tie, 400);
  const foe = note?.foe && typeof note.foe === 'object' ? Object.fromEntries(['name', 'did', 'wants', 'next'].map((k) => [k, line(note.foe[k], 200)]).filter(([, v]) => v)) : {};
  // 主人公のゆかりの人。まだ出てこなくても、だれなのか、どう話すかを、ここで決めておく
  const kin = (Array.isArray(note?.kin) ? note.kin : []).filter((k) => line(k?.name, 24)).map((k) => ({ name: line(k.name, 24), ...Object.fromEntries(Object.entries(tidyCast({ part: k.part, creed: k.creed, voice: k.voice })).filter(([, v]) => v !== undefined)) })).filter((k) => k.creed || k.voice).slice(0, isParty(s) ? 4 : 2);
  s.bond = { ...(ties ? { tie: ties } : {}), ...(Object.keys(foe).length ? { foe } : {}), ...(line(note?.stake, 200) ? { stake: line(note.stake, 200) } : {}), ...(kin.length ? { kin } : {}) };
  s.before = before;
  s.scenario.start = { ...s.scenario.start, introduction: narration }; // このあとGMに渡す「始まりの状況」は、本当に起きたほうにする
  const { waiting: _w, ...entry } = log[i];
  return { s, log: log.slice(0, i), from: i, entries: [{ ...entry, narration, meets: firstMet([], narration, [s]) }, ...log.slice(i + 1)] };
}

/** 冒険が終わったことの記録。最後の場面はまだなく、tellEnding が書き足す。 */
export const endEntry = (s) => ({ type: 'ending', title: s.ending.title, narration: '', waiting: true, location: s.location });

/**
 * 最後の場面を、起きたことから書いてもらう。頼み直しと、前の版で終わった冒険の結末の書き直しにも使う。渡した s は書き換えず、結末の記録から後ろを書き直して返す。
 * 届かなければ投げる（何も変わらない）。
 */
export async function tellEnding({ rules, data, gm, s, log, signal, onProgress = () => {} }) {
  s = structuredClone(s);
  if (isParty(s)) setActor(s, s.members.includes(s.actor) ? s.actor : s.members[0]);
  const i = log.findLastIndex((e) => e.type === 'ending');
  const own = s.ending.id !== 'made'; // 題も、起きたことから付ける
  const read = (text) => { const { title, narration } = splitEnding(text, !own); return { title: own ? title : s.ending.title, narration }; };
  const full = await gm.text(buildEndingPrompt(rules, data, s, log.slice(0, i)), { tier: 'complex', signal, onText: ({ text }) => onProgress(read(text)) });
  const { title, narration } = read(full);
  if (!narration) throw { message: '返ってきた文を読み取れませんでした。' };
  s.ending = { id: s.ending.id, title: title || s.ending.title || 'ここまでの話', text: narration, told: true, ...(s.ending.rewards ? { rewards: s.ending.rewards } : {}) };
  s.pendingGmTexts = [];
  delete s.untold;
  const { waiting: _w, untold: _u, ...entry } = log[i];
  return { s, log: log.slice(0, i), from: i, entries: [{ ...entry, title: s.ending.title, narration }, ...log.slice(i + 1)] };
}

/** 行動がたまっていれば、あらすじをまとめ直す。まとめたら true。失敗しても次の機会にやり直せる。 */
export async function summarize(gm, s, log) {
  const actions = log.filter((e) => ['action', 'clash'].includes(e.type));
  if (actions.length - (s.summaryUpTo ?? 0) < SUMMARY_EVERY) return false;
  try {
    const text = await gm.text(buildSummaryPrompt(s, actions.slice(s.summaryUpTo ?? 0)), { tier: 'quick' });
    s.summary = text.trim().slice(0, 1200);
    s.summaryUpTo = actions.length;
    return true;
  } catch { return false; }
}
