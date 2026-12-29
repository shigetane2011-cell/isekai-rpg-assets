// 冒険の記録1つの表示と手直し。登録票と、冒険の終わりの画面が同じものを使う。
import { h } from './dom.mjs';
import { peopleText, linesText, readPeople, readLines, cleanRecord, LIMIT } from '../engine/chronicle.mjs';

const day = (at) => (at ? new Date(at).toLocaleDateString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric' }) : '');
const list = (xs) => h('ul', { class: 'plain' }, xs.map((x) => h('li', {}, x)));
const part = (name, body) => (body ? [h('dt', {}, name), h('dd', {}, body)] : []);

/** 見出しの1行（題名、世界、結末、日付）。 */
export const recordTitle = (r) => [h('b', {}, r.title), ' ', h('span', { class: 'meta' }, [r.world, r.ending ? `結末「${r.ending}」` : null, day(r.at)].filter(Boolean).join(' ／ '))];

export function recordView(r) {
  return h('dl', { class: 'chron' },
    part('あらすじ', r.summary ? h('p', {}, r.summary) : null),
    part('終わりにいた場所', r.place),
    part('たどった場所', r.route?.length > 1 ? r.route.join(' → ') : null),
    part('関わった人', r.people?.length ? list(r.people.map((p) => [h('b', {}, p.name), p.relation ? `　${p.relation}` : '', p.change ? h('span', { class: 'meta' }, `　${p.change}`) : null])) : null),
    part('残っている約束や謎', r.threads?.length ? list(r.threads) : null),
    part('世界で変わったこと', r.facts?.length ? list(r.facts) : null),
    part('人に知られていないこと', r.secrets?.length ? list(r.secrets) : null),
    part('片づいた約束や謎', r.closed?.length ? list(r.closed) : null),
    part('持ち物とお金の変化', r.gains?.length ? `${r.gains.join('。')}。` : null));
}

const FIELDS = [
  ['summary', 'あらすじ', 5, LIMIT.summary, ''],
  ['place', '終わりにいた場所', 1, LIMIT.place, ''],
  ['people', '関わった人', 5, 2400, '1行に1人。「名前：いまの関係。何があったか」'],
  ['threads', '残っている約束や謎', 3, 1200, '1行に1つ'],
  ['facts', '世界で変わったこと', 2, 1200, '1行に1つ。同じ世界で遊ぶ、自分の別のキャラクターの冒険にも、うわさとして伝わります'],
  ['secrets', '人に知られていないこと', 2, 1200, '1行に1つ。みんなで遊ぶときも、ほかの参加者には見せずに、GMだけへ渡します'],
];

/** 手直しの欄に入れる文。 */
export const draftOf = (r) => ({ summary: r.summary ?? '', place: r.place ?? '', people: peopleText(r.people), threads: linesText(r.threads), facts: linesText(r.facts), ...(r.secrets?.length ? { secrets: linesText(r.secrets) } : {}) });

/** 手直しの欄。draft（draftOf の形）を書き換えていく。 */
export function recordEditor(draft, prefix = 'rec') {
  return h('div', { class: 'chron-edit' }, FIELDS.filter(([key]) => key in draft).map(([key, name, rows, max, hint]) => {
    const el = h('textarea', { id: `${prefix}-${key}`, rows, maxlength: max });
    el.value = draft[key];
    el.addEventListener('input', () => { draft[key] = el.value; });
    return h('div', { class: 'field' }, h('label', { for: `${prefix}-${key}` }, name), el, hint ? h('p', { class: 'hint' }, hint) : null);
  }));
}

/** 手直しした文を、記録に戻す。空にした欄は空になる。 */
export function applyDraft(r, draft) {
  const next = cleanRecord({ summary: draft.summary, place: draft.place, people: readPeople(draft.people, r.people), threads: readLines(draft.threads), facts: readLines(draft.facts), ...('secrets' in draft ? { secrets: readLines(draft.secrets) } : {}) }, r, true);
  return { ...next, summary: draft.summary.trim() ? next.summary : '', place: draft.place.trim() ? next.place : '' };
}
