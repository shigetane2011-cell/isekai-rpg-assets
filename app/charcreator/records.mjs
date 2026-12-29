// 登録票の「冒険の記録」の欄：いまの人間関係、残っている約束、冒険ごとの記録。読み返しと手直し。
import { h } from '../dom.mjs';
import { recordTitle, recordView, recordEditor, draftOf, applyDraft } from '../chronicle.mjs';
import { pastOf, dropRecord } from '../../engine/chronicle.mjs';

/** 書き直している途中の記録に、まだ登録票へ写していない文があるか。 */
export const isRewritten = (ch, edit) => {
  const r = edit && ch.chronicle?.find((x) => x.sid === edit.sid);
  return !!r && JSON.stringify(edit.draft) !== JSON.stringify(draftOf(r));
};

/** 手直しを終える。書き直した文を登録票の記録に写し、欄を閉じる。 */
export function finishEdit(ch, ui) {
  const edit = ui.recordEdit;
  ui.recordEdit = null;
  if (isRewritten(ch, edit)) ch.chronicle = ch.chronicle.map((r) => (r.sid === edit.sid ? { ...applyDraft(r, edit.draft), edited: new Date().toISOString() } : r));
}

export function recordsPanel({ ch, world, ui, commit, renderPanel, twoStep, note }) {
  const list = [...(ch.chronicle ?? [])].reverse();
  const past = pastOf(ch, { worldId: world?.id });
  const points = (ch.history ?? []).reduce((n, x) => n + (Number(x.points) || 0), 0);
  const last = past.recent[0];
  const rows = list.map((r, i) => {
    const editing = ui.recordEdit?.sid === r.sid ? ui.recordEdit : null;
    const del = h('button', { type: 'button', class: 'btn small', id: `rec-del-${i}` }, '消す');
    del.addEventListener('click', () => twoStep(`rec-del-${r.sid}`, del, '消す', '本当に消す', () => { dropRecord(ch, r.sid); commit(); note('記録を消しました。「保存する」を押すと確定します。'); }));
    return h('details', { class: 'chron-item', open: i === 0 || !!editing },
      h('summary', {}, recordTitle(r)),
      editing ? recordEditor(editing.draft, 'rec') : recordView(r),
      h('div', { class: 'row-actions' },
        editing ? [
          h('button', { type: 'button', class: 'btn small primary', id: 'rec-done', onclick: () => {
            finishEdit(ch, ui);
            commit();
            note('記録を手直ししました。「保存する」を押すと、次の冒険のGMに伝わります。');
          } }, '手直しを終える'),
          h('button', { type: 'button', class: 'btn small', onclick: () => { ui.recordEdit = null; renderPanel(); } }, 'やめる')]
          : [h('button', { type: 'button', class: 'btn small', id: `rec-edit-${i}`, onclick: () => { ui.recordEdit = { sid: r.sid, draft: draftOf(r) }; renderPanel(); } }, '手直しする'), del]));
  });
  return [
    h('p', { class: 'hint' }, `これまでに${list.length}回冒険し、成長ポイントを${points}もらいました。次の冒険では、GMがこの記録を読んで続きを進めます。覚え違いがあれば、ここで直せます。`),
    last?.place ? h('p', {}, h('b', {}, 'いまいる場所：'), `${last.place}（「${last.title}」のあと）`) : null,
    past.people.length ? [h('h3', {}, `いまの人間関係（${world.title}）`), h('ul', { class: 'plain people' }, past.people.map((p) => h('li', {}, h('b', {}, p.name), p.relation ? `　${p.relation}` : '', p.change ? h('span', { class: 'meta' }, `　${p.change}`) : null)))] : null,
    past.threads.length ? [h('h3', {}, '残っている約束や謎'), h('ul', { class: 'plain' }, past.threads.map((x) => h('li', {}, x.text, h('span', { class: 'meta' }, `　「${x.title}」`))))] : null,
    past.facts.length ? [h('h3', {}, 'この世界で変わったこと'), h('ul', { class: 'plain' }, past.facts.map((x) => h('li', {}, x.text, h('span', { class: 'meta' }, `　「${x.title}」`))))] : null,
    h('h3', {}, '冒険ごとの記録'),
    rows,
  ].flat(Infinity);
}
