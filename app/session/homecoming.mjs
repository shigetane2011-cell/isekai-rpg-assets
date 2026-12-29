// 冒険が終わったあと。持ち物・お金・失くした品・解けた呪いを登録票に戻し、冒険の記録と成長ポイントを残す。
// 持ち物と、機械が書ける分の記録は、終わった時点で自動で登録票に入れる。AIにまとめてもらうのは、押されたときだけ。
import { h } from '../dom.mjs';
import { rulesFor, isParty } from '../../engine/resolve.mjs';
import { bringHome, receiveGrowth } from '../../engine/gear.mjs';
import { draftRecord, cleanRecord, keepRecord } from '../../engine/chronicle.mjs';
import { recordView, recordEditor, draftOf, applyDraft } from '../chronicle.mjs';
import { buildWrapPrompt, growthBonus } from './prompts.mjs';
import { waitLine } from '../dom.mjs';

/**
 * 終わった冒険1つ分の後始末。env は画面側の値と操作：
 *   store, gm(), data, sid, s(), log(), growth()（反映済みの成長ポイント。まだなら undefined）, markGrowth(points), render()
 */
export function createHome(env) {
  const H = { phase: 'idle', ch: null, error: '', wrap: null };
  const me = () => (isParty(env.s()) ? env.s().actor : null);
  const record = () => H.ch?.chronicle?.find((r) => r.sid === env.sid) ?? null;
  const itemName = (id) => { const s = env.s(); return s.scenario.items?.find((x) => x.id === id)?.name ?? s.scenario.ruleset?.equipment?.find((x) => x.id === id)?.name ?? id; };
  const findCh = async () => (await env.store.characters.list()).find((c) => c.id === env.s().pc.id) ?? null;

  /** 登録票に戻す。何度呼んでも、同じ冒険からは1回しか入らない。 */
  async function settle() {
    if (H.phase === 'busy' || H.phase === 'done') return;
    const s = env.s();
    if (!s.pc.id) { H.phase = 'sample'; env.render(); return; }
    H.phase = 'busy';
    H.error = '';
    env.render();
    try {
      let ch = await findCh();
      if (!ch) { H.phase = 'gone'; env.render(); return; }
      const log = env.log();
      const back = bringHome(rulesFor(env.data, s.world, null), ch, s.pc, env.sid, itemName);
      const had = ch.chronicle?.find((r) => r.sid === env.sid);
      if (back) ch = back.ch;
      if (!had) ch = keepRecord(ch, { ...draftRecord(s, log, { sid: env.sid, me: me(), at: log.at(-1)?.at ?? new Date().toISOString() }), gains: back?.changes ?? [] });
      if (back || !had) await env.store.characters.save(ch);
      Object.assign(H, { ch, phase: 'done' });
    } catch (e) {
      Object.assign(H, { phase: 'error', error: e.message ?? e.code ?? String(e) });
    }
    env.render();
  }

  /** AIに、成長ポイントと記録をまとめてもらう。 */
  async function wrapUp() {
    const s = env.s();
    H.wrap = { busy: true, since: Date.now() };
    env.render();
    try {
      const base = record();
      const raw = await env.gm().json(buildWrapPrompt(env.rules(), s, env.log(), base), { tier: 'default' });
      if (!raw || typeof raw !== 'object') throw new Error('返ってきた内容を読み取れませんでした。もう一度押してください。');
      const bonus = growthBonus(env.rules(), s.pc);
      const max = env.rules().core.growth.perSessionMax;
      H.wrap = {
        points: Math.max(0, Math.min(max, Math.round(Number(raw.points) || 0))) + bonus, bonus, reason: String(raw.reason ?? '').slice(0, 300),
        record: cleanRecord(raw, base), draft: null,
      };
    } catch (e) {
      H.wrap = { error: e.message ?? String(e) };
    }
    env.render();
  }

  /** まとめた内容を登録票に残す。 */
  async function keep() {
    const w = H.wrap;
    if (w.saving) return;
    Object.assign(w, { saving: true, error: '' });
    env.render();
    const s = env.s();
    try {
      let ch = await findCh();
      if (!ch) throw new Error('登録票に元のキャラクターが見つかりません');
      const paid = env.growth() === undefined && !(ch.history ?? []).some((x) => x.sid === env.sid);
      if (paid) {
        w.repaid = receiveGrowth(ch, w.points);
        ch.history = [...(ch.history ?? []), { sid: env.sid, scenario: s.scenario.title, ending: s.ending?.title, points: w.points, at: new Date().toISOString() }];
      }
      const text = w.draft ? applyDraft(w.record, w.draft) : w.record;
      ch = keepRecord(ch, { ...text, edited: new Date().toISOString() });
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
    if (H.phase === 'busy' || H.phase === 'idle') return h('p', { class: 'hint' }, '持ち物を登録票に戻しています…');
    if (H.phase === 'sample') return h('p', { class: 'hint' }, '見本のキャラクターで遊んだので、持ち物・成長ポイント・記録は残りません。登録票で自分のキャラクターを作ると、次の冒険へ引き継げます。');
    if (H.phase === 'gone') return h('p', { class: 'hint' }, '登録票からこのキャラクターが消されているので、持ち物や記録は残せません。');
    if (H.phase === 'error') return h('div', {}, h('p', { class: 'status error' }, `持ち物を登録票に戻せませんでした：${H.error}`), h('div', { class: 'row-actions' }, btn('もう一度試す', settle)));
    const gains = record()?.gains ?? [];
    return h('p', { id: 'brought-home' }, gains.length ? `登録票の持ち物に反映しました：${gains.join('、')}` : '持ち物とお金は、出発したときのままです。');
  }

  function wrapView() {
    if (H.phase !== 'done') return null;
    const w = H.wrap;
    const points = env.growth();
    if (w?.busy) return waitLine(w.since, '冒険をまとめています…');
    if (w?.record) {
      return h('div', { class: 'wrap-up' },
        points === undefined ? [h('p', {}, h('b', {}, `成長ポイント ${w.points}`), w.bonus ? `（経験加速の+${w.bonus}を含む）` : ''), h('p', { class: 'hint' }, w.reason)] : null,
        h('h3', {}, '冒険の記録'),
        w.draft ? recordEditor(w.draft, 'wrap') : recordView(w.record),
        h('p', { class: 'hint' }, '次の冒険では、GMがこの記録を読んで続きを進めます。'),
        w.error ? h('p', { class: 'status error' }, w.error) : null,
        h('div', { class: 'row-actions' },
          btn(w.saving ? '残しています…' : '登録票に残す', keep, { class: 'btn primary', id: 'btn-keep', disabled: !!w.saving }),
          w.draft ? null : btn('記録を手直しする', () => { w.draft = draftOf(w.record); env.render(); }, { id: 'btn-wrap-edit' }),
          btn('まとめ直してもらう', wrapUp, { disabled: !!w.saving })));
    }
    const r = record();
    const done = r && !r.auto;
    const left = H.ch?.pointsDebt;
    return h('div', { class: 'wrap-up' },
      points !== undefined ? h('p', { id: 'growth-done' }, `成長ポイント ${points} を登録票に入れました。${w?.repaid ? `うち${w.repaid}は、解けた呪いの分の返済に充てました${left ? `（残り${left}）` : ''}。` : ''}`) : null,
      done ? [h('p', {}, '冒険の記録を登録票に残しました。'), h('details', {}, h('summary', {}, '記録を読む'), recordView(r))]
        : [h('p', { class: 'hint' }, points === undefined ? 'GMに冒険をまとめてもらうと、成長ポイントがもらえ、出来事・人との関係・残った約束が次の冒険へ引き継がれます。' : 'GMに冒険をまとめてもらうと、出来事・人との関係・残った約束が次の冒険へ引き継がれます。'),
          w?.error ? h('p', { class: 'status error' }, w.error) : null,
          env.gm()?.available ? h('div', { class: 'row-actions' }, btn('この冒険をまとめてもらう', wrapUp, { class: 'btn primary', id: 'btn-wrap' }))
            : h('p', { class: 'hint' }, `いまはGMのAIを使えないので、まとめてもらえません。${env.gm()?.reason ?? ''}あとでこの冒険を開き直しても、まとめてもらえます。`)]);
  }

  return { settle, view: () => [luggage(), wrapView()], get done() { return H.phase === 'done'; }, get characterId() { return H.ch?.id ?? null; } };
}
