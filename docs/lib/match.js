// 会員の関心テーマ・フェーズと、イベントの相性を調べる。ポータルとおすすめメール（scripts/）の両方で使う。
(function (root) {
  const INTEREST = {
    education: ['教育', /教育|学校|学生|人材育成|EdTech/i],
    local: ['地域', /地域|地方|まちづくり|地元|ローカル|自治体|地方創生/],
    tech: ['テクノロジー', /テック|テクノロジー|TECH|\bAI\b|生成AI|\bDX\b|\bIT\b|Tech/],
    health: ['医療・福祉', /医療|福祉|介護|ヘルスケア|健康|ウェルビーイング/],
    env: ['環境', /環境|脱炭素|サステナ|気候|エネルギー/],
    community: ['コミュニティ', /コミュニティ|交流|懇親|ネットワーキング|ミートアップ|Meetup|カフェ|つなぐ/i],
    ent: ['エンタメ', /エンタメ|ゲーム|音楽|映画|アニメ|スポーツ/],
    food: ['食', /食品|フード|飲食|農業|グルメ|料理/],
    work: ['働き方', /働き方|キャリア|副業|兼業|リモートワーク/],
    saas: ['SaaS・ソフトウェア', /SaaS|ソフトウェア|プロダクト開発|アプリ開発|ハッカソン/i],
    d2c: ['D2C・EC', /D2C|ECサイト|通販|ブランド立ち上げ/i],
    fintech: ['フィンテック', /フィンテック|FinTech|金融|決済/i],
    global: ['海外展開', /海外|グローバル|Global|越境|英語/i],
    funding: ['資金調達・投資', /資金調達|投資|出資|VC|エンジェル|融資|補助金|助成金|ピッチ|pitch/i],
    deeptech: ['ディープテック', /ディープテック|DeepTech|研究開発|大学発|バイオ|宇宙|量子|再生医療|iPS/i],
    social: ['ソーシャルビジネス', /ソーシャル|社会課題|社会起業|NPO/],
    manufacturing: ['ものづくり', /ものづくり|製造|ハードウェア|町工場|モノづくり/],
  };
  const STAGE = {
    interested: ['起業に興味', /起業に興味|はじめての起業|起業入門|説明会/],
    preparing: ['起業準備', /起業準備|創業準備|事業計画|壁打ち|メンタリング/],
    side: ['副業・個人活動', /副業|個人事業|フリーランス/],
    founded: ['起業済み', /起業家向け|経営者|スケール|グロース|起業家と/],
    corporate: ['新規事業', /新規事業|社内起業|イントレプレナー|オープンイノベーション/],
  };

  // 一致したテーマ・フェーズの名前を返す。管理画面で付けたタグと、タイトル・説明の言葉の両方を見る。
  function reasons(event, status) {
    if (!event || !status) return [];
    const text = `${event.title || ''}\n${event.description || ''}`.replace(/https?:\/\/\S+/g, ' ');
    const tags = event.tags || [];
    const mine = (status.interests || []).map(k => INTEREST[k]).concat([STAGE[status.stage]]).filter(Boolean);
    return mine.filter(([label, re]) => tags.includes(label) || re.test(text)).map(([label]) => label);
  }

  // Facebook のリンクだけを通す。それ以外の文字列は空にする。
  function fbUrl(value) {
    let v = String(value || '').trim();
    if (!v) return '';
    if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
    try {
      const u = new URL(v);
      return /(^|\.)(facebook\.com|fb\.com|fb\.me)$/i.test(u.hostname) && !u.username ? u.href : '';
    } catch (_) { return ''; }
  }

  root.GecMatch = { reasons, fbUrl };
})(typeof globalThis !== 'undefined' ? globalThis : this);
