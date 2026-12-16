import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickEvents, run } from './send-event-recommendations.mjs';

const user = { user_id: '11111111-1111-1111-1111-111111111111', interests: ['funding'], stage: 'preparing', is_member: false, email: 'a@example.com' };
const ev = (id, title, extra = {}) => ({ id, title, starts_at: '2030-01-01T00:00:00Z', tags: [], ...extra });
const events = [
  ev('a', 'ピッチ練習会'), ev('b', '料理教室'), ev('c', '会員の投資勉強会', { members_only: true }),
  ev('d', 'ゆる会', { tags: ['起業準備'] }),
];

test('合うイベントだけ選び、会員限定は会員以外に出さない', () => {
  assert.deepEqual(pickEvents(user, events, new Set()).map(x => x.e.id), ['a', 'd']);
  assert.deepEqual(pickEvents({ ...user, is_member: true }, events, new Set()).map(x => x.e.id), ['a', 'c', 'd']);
});

test('送ったイベントは二度送らない', () => {
  assert.deepEqual(pickEvents(user, events, new Set([`${user.user_id}:a`])).map(x => x.e.id), ['d']);
});

test('ドライランではメールを送らない', async () => {
  const urls = [];
  const replies = [[user], events, []];
  const fetchImpl = async url => { urls.push(url); return { ok: true, json: async () => replies[urls.length - 1] }; };
  const r = await run({ env: { SUPABASE_ACCESS_TOKEN: 'x' }, fetchImpl, log: () => {} });
  assert.equal(r.wouldSend, 1);
  assert.ok(urls.every(u => !u.includes('resend')));
});
