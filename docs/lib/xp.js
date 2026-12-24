// 経験値（XP）の表示に使う共通部品。分野の名前と、分野ごとの棒グラフ。
(function (g) {
  const CATS = { sales: '営業・売上', event: '展示会・提携', pitch: 'ピッチ・ビジコン', funding: '投資家・資金調達', product: 'プロダクト', org: '採用・組織・経営' };
  const ORDER = ['sales', 'event', 'pitch', 'funding', 'product', 'org'];
  const num = v => Number(v || 0).toLocaleString('ja-JP');
  function bars(by) {
    by = by || {};
    const max = Math.max(1, ...ORDER.map(k => by[k] || 0));
    return ORDER.map(k => `<div class="xp-row"><span>${CATS[k]}</span><div class="xp-track"><div class="xp-fill" style="width:${Math.round((by[k] || 0) / max * 100)}%"></div></div><b>${num(by[k])}</b></div>`).join('');
  }
  g.GecXp = { CATS, ORDER, bars, num };
})(typeof window !== 'undefined' ? window : globalThis);
