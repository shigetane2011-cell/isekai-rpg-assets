// 冒険が終わったあと。持ち物・お金・失くした品・解けた呪いを登録票に戻し、冒険の記録と成長ポイントを残す。
// 持ち物と、機械が書ける分の記録は、終わった時点で自動で登録票に入れる。AIにまとめてもらうのは、押されたときだけ。
import { h, waitLine } from '../dom.mjs';
import { rulesFor, isParty } from '../../engine/resolve.mjs';
import { bringHome, receiveGrowth } from '../../engine/gear.mjs';
import { validateCharacter, checkAs } from '../../engine/points.mjs';
import { draftRecord, cleanRecord, keepRecord, closeThreads, lineOf } from '../../engine/chronicle.mjs';
import { recordView, recordEditor, draftOf, applyDraft } from '../chronicle.mjs';
import { buildWrapPrompt, growthBonus, oldThreads } from './prompts.mjs';

/**
 * 終わった冒険1つ分の後始末。env は画面側の値と操作：
 *   store, gm(), data, sid, s(), rules(), log(), growth()（反映済みの成長ポイント。まだなら undefined）, markGrowth(points), markHome(), render()
 */
export function createHome(env) {
  const H = { phase: 'idle', ch: null, error: '', wrap: null };
  const record = () => H.ch?.chronicle?.find((r) => r.sid === env.sid) ?? null;
  const itemName = (id) => env.rules().equipment.get(id)?.name ?? env.s().scenario.items?.find((x) => x.id === id)?.name ?? id;
  const gone = () => !!H.ch?.forgotten?.includes(env.sid);
  /** いまの冒険の中身。卓では待っているあいだに入れ替わるので、始めに1度だけ取って使う。 */
  const now = () => { const s = env.s(); const log = env.log(); return { s, log, me: isParty(s) ? s.actor : null }; };
  /** 機械が書ける分の記録。 */
  const draft = ({ s, log, me }, ch) => draftRecord(s, log, { sid: env.sid, me, ch, at: log.at(-1)?.at ?? new Date().toISOString() });
  const findCh = async (id) => (await env.store.characters.list()).find((c) => c.id === id) ?? null;

  /** 登録票に戻す。何度呼んでも、同じ冒険からは1回しか入らない。 */
  async function settle() {
    if (!['idle', 'error'].includes(H.phase)) return;
    const at = now();
    const { s } = at;
    if (!s.pc.id) { H.phase = 'sample'; env.render(); return; }
    H.phase = 'busy';
    H.error = '';
    env.render();
    try {
      let ch = await findCh(s.pc.id);
      if (!ch) { H.phase = 'gone'; env.render(); env.markHome?.(); return; } // 戻す先がもうないので、卓を立てた人を待たせない
      const back = bringHome(rulesFor(env.data, s.world, null), ch, s.pc, s.pc.state.trip ?? env.sid, { nameOf: itemName, world: s.world, scenarioId: lineOf(s).scenarioId, title: s.scenario.title });
      const had = ch.chronicle?.find((r) => r.sid === env.sid);
      if (back) ch = back.ch;
      // 途中で抜けて戻った人は、2度目に帰ったときに、記録も書き足す
      const again = back && had;
      if (!had || (again && had.auto)) ch = keepRecord(ch, { ...draft(at, ch), gains: [...(had?.gains ?? []), ...(back?.changes ?? [])] });
      else if (again) { // 抜けたときにまとめてもらってある。続きの分は、もう一度まとめてもらうまで more を付けておく
        const { ending, place, route } = draft(at, ch);
        ch = keepRecord(ch, { ...had, ending, place, route, more: true, gains: [...(had.gains ?? []), ...back.changes] });
      }
      if (back || (!had && !ch.forgotten?.includes(env.sid))) await env.store.characters.save(ch);
      H.ch = ch;
      await env.markHome?.();
      H.phase = 'done';
    } catch (e) {
      Object.assign(H, { phase: 'error', error: e.message ?? e.code ?? String(e) });
    }
    env.render();
  }

  /** AIに、成長ポイントと記録をまとめてもらう。 */
  async function wrapUp() {
    const at = now();
    const { s, log } = at;
    const before = H.wrap?.record ? H.wrap : null;
    H.wrap = { busy: true, since: Date.now() };
    env.render();
    try {
      H.ch = (await findCh(s.pc.id)) ?? H.ch; // 登録票のほうで手直しされているかもしれない
      const had = record();
      const base = { ...draft(at, H.ch), ...(had ? { gains: had.gains } : {}) };
      const old = oldThreads(s, H.ch);
      const raw = await env.gm().json(buildWrapPrompt(env.rules(), s, log, base, H.ch), { tier: 'default' });
      if (!raw || typeof raw !== 'object') throw new Error('返ってきた内容を読み取れませんでした。もう一度押してください。');
      const bonus = growthBonus(env.rules(), s.pc);
      const max = env.rules().core.growth.perSessionMax;
      H.wrap = {
        points: Math.max(0, Math.min(max, Math.round(Number(raw.points) || 0))) + bonus, bonus, reason: String(raw.reason ?? '').slice(0, 300),
        record: cleanRecord(raw, base), draft: null,
        closed: (Array.isArray(raw.closed) ? raw.closed : []).map((n) => old[Number(n) - 1]?.text).filter(Boolean),
      };
    } catch (e) {
      H.wrap = before ? { ...before, error: e.message ?? String(e) } : { error: e.message ?? String(e) };
    }
    env.render();
  }

  /** まとめた内容を登録票に残す。pointsOnly なら、手直しした記録はそのままにして、成長ポイントだけを受け取る。 */
  async function keep(pointsOnly = false) {
    const w = H.wrap;
    if (w.saving) return;
    Object.assign(w, { saving: true, error: '' });
    env.render();
    const s = env.s();
    try {
      let ch = await findCh(s.pc.id);
      if (!ch) throw new Error('登録票に元のキャラクターが見つかりません');
      const paid = env.growth() === undefined && !(ch.history ?? []).some((x) => x.sid === env.sid);
      if (paid) {
        w.repaid = receiveGrowth(ch, w.points);
        ch.history = [...(ch.history ?? []), { sid: env.sid, scenario: s.scenario.title, ending: s.ending?.title, points: w.points, at: new Date().toISOString() }];
      }
      ch = closeThreads(ch, w.closed);
      if (!pointsOnly) {
        const text = w.draft ? applyDraft(w.record, w.draft) : w.record;
        if (ch.forgotten) ch.forgotten = ch.forgotten.filter((x) => x !== env.sid);
        if (!ch.forgotten?.length) delete ch.forgotten;
        ch = keepRecord(ch, { ...text, edited: new Date().toISOString() });
      }
      await env.store.characters.save(ch);
      H.ch = ch;
      if (paid) await env.markGrowth(w.points);
      H.wrap = { kept: true, repaid: w.repaid };
    } catch (e) {
      Object.assign(w, { saving: false, error: `残せませんでした：${e.message ?? e.code}` });
    }
    env.render();
  }

  // ---------- 画面 ----------

  const btn = (text, onclick, attrs = {}) => h('button', { type: 'button', class: 'btn', onclick, ...attrs }, text);

  function luggage() {
    if (H.phase === 'busy' || H.phase === 'idle') return h('p', { class: 'hint' }, '持ち物とお金を登録票に戻しています…');
    if (H.phase === 'sample') return h('p', { class: 'hint' }, '見本のキャラクターで遊んだので、持ち物・成長ポイント・記録は残りません。登録票で自分のキャラクターを作ると、次の冒険へ引き継げます。');
    if (H.phase === 'gone') return h('p', { class: 'hint' }, '登録票からこのキャラクターが消されているので、持ち物や記録は残せません。');
    if (H.phase === 'error') return h('div', {}, h('p', { class: 'status error' }, `持ち物を登録票に戻せませんでした：${H.error}`), h('div', { class: 'row-actions' }, btn('もう一度試す', settle)));
    const gains = record()?.gains ?? [];
    return h('p', { id: 'brought-home' }, gains.length ? `持ち物とお金を登録票に入れました。${gains.join('。')}。` : gone() ? '持ち物とお金は、もう登録票に入れてあります。' : '持ち物とお金は、出発したときのままです。');
  }

  function wrapView() {
    if (H.phase !== 'done') return null;
    const w = H.wrap;
    const points = env.growth() ?? H.ch?.history?.find((x) => x.sid === env.sid)?.points;
    const r = record();
    if (w?.busy) return waitLine(w.since, '冒険をまとめています…');
    if (w?.record) {
      return h('div', { class: 'wrap-up' },
        points === undefined ? [h('p', {}, h('b', {}, `成長ポイント ${w.points}`), w.bonus ? `（経験加速の+${w.bonus}を含む）` : ''), h('p', { class: 'hint' }, w.reason)] : null,
        r?.edited && points === undefined ? h('p', { class: 'hint' }, 'この冒険の記録は、もう手直ししてあります。下の記録に置き換えるか、いまの記録を残してポイントだけを受け取るかを選んでください。') : null,
        h('h3', {}, '冒険の記録'),
        w.draft ? recordEditor(w.draft, 'wrap') : recordView(w.record),
        w.closed?.length ? h('p', {}, `片づいた約束や謎：${w.closed.join('、')}`) : null,
        h('p', { class: 'hint' }, '次の冒険では、GMがこの記録を読んで続きを進めます。'),
        w.error ? h('p', { class: 'status error' }, w.error) : null,
        h('div', { class: 'row-actions' },
          btn(w.saving ? '残しています…' : r?.edited && points === undefined ? 'この記録に置き換えて、ポイントを受け取る' : '登録票に残す', () => keep(), { class: 'btn primary', id: 'btn-keep', disabled: !!w.saving }),
          r?.edited && points === undefined ? btn('いまの記録を残して、ポイントだけ受け取る', () => keep(true), { id: 'btn-keep-points', disabled: !!w.saving }) : null,
          w.draft ? btn('手直しをやめる', () => { w.draft = null; env.render(); }, { id: 'btn-wrap-back' })
            : [btn('記録を手直しする', () => { w.draft = draftOf(w.record); env.render(); }, { id: 'btn-wrap-edit' }), btn('まとめ直してもらう', wrapUp, { disabled: !!w.saving })]));
    }
    const done = points !== undefined && !r?.auto && !r?.more;
    const left = H.ch?.pointsDebt;
    return h('div', { class: 'wrap-up' },
      points !== undefined ? h('p', { id: 'growth-done' }, `成長ポイントを${points}もらいました。${w?.repaid ? `呪いが解けて欠点がなくなったので、その欠点で受け取っていたポイントを、これからの成長ポイントで返していきます。今回は${w.repaid === points ? `${points}すべて` : w.repaid}がそこへ回りました${left ? `（あと${left}）` : '（これで返し終わりました）'}。` : ''}`) : null,
      done ? [h('p', {}, r ? '冒険の記録を登録票に残しました。' : 'この冒険の記録は、登録票から消してあります。'), r ? h('details', {}, h('summary', {}, '記録を読む'), recordView(r)) : null]
        : [h('p', { class: 'hint' }, r?.more ? 'いまの記録は、途中で別れたときのものです。もう一度まとめてもらうと、戻ってからの出来事と結末も入ります。' : points === undefined ? 'GMに冒険をまとめてもらうと、成長ポイントがもらえ、出来事・人との関係・残った約束が次の冒険へ引き継がれます。' : 'GMに冒険をまとめてもらうと、出来事・人との関係・残った約束が次の冒険へ引き継がれます。'),
          w?.error ? h('p', { class: 'status error' }, w.error) : null,
          env.gm()?.available ? h('div', { class: 'row-actions' }, btn('この冒険をまとめてもらう', wrapUp, { class: 'btn primary', id: 'btn-wrap' }))
            : h('p', { class: 'hint' }, `いまはGMのAIを使えないので、まとめてもらえません。${env.gm()?.reason ?? ''}あとでこの冒険を開き直しても、まとめてもらえます。`)]);
  }

  return { settle, view: () => [luggage(), wrapView()], get done() { return H.phase === 'done'; }, get phase() { return H.phase; }, get characterId() { return H.ch?.id ?? null; },
    /** 登録票に、まだ使っていないポイントが残っているか。 */
    get grew() { return !!H.ch && validateCharacter(rulesFor(env.data, env.s().world, null), H.ch, checkAs(H.ch)).breakdown.unspent > 0; } };
}
