// ===== Supabase =====
let supabaseClient = null;
if (typeof SUPABASE_URL !== 'undefined' && typeof SUPABASE_ANON_KEY !== 'undefined'
    && SUPABASE_URL.startsWith('http') && SUPABASE_ANON_KEY && SUPABASE_ANON_KEY !== 'YOUR_SUPABASE_ANON_KEY') {
  supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
}

function getDeviceId() {
  let id = localStorage.getItem('fq_device_id');
  if (!id) {
    id = (crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    localStorage.setItem('fq_device_id', id);
  }
  return id;
}

async function saveResultToSupabase(result) {
  if (!supabaseClient) return null;
  try {
    // サーベイ回答中(数分かかる)にセッションが失効/更新されている可能性があるため、
    // 保存直前にセッションを取り直してcurrentUserの古い値に惑わされないようにする。
    try {
      const { data: { session } } = await supabaseClient.auth.getSession();
      currentUser = session ? session.user : null;
    } catch (sessionErr) {
      console.error('getSession before save failed:', sessionErr);
    }

    const freeTextAnswers = {};
    S.answers.forEach(a => { if (a && a.type === 'free_text') freeTextAnswers[a.questionId] = a.value; });

    const { data, error } = await supabaseClient.from('diagnosis_results').insert({
      device_id: getDeviceId(),
      user_id: currentUser ? currentUser.id : null,
      nickname: S.nickname,
      stage: S.stage,
      interests: S.interests,
      free_text_answers: freeTextAnswers,
      parameter_scores: result.parameterScores,
      main_character: result.mainCharacter,
      sub_character: result.subCharacter,
      is_hybrid: result.isHybrid
    }).select('id').single();
    if (error) { console.error('Supabase error:', error); return null; }
    return data.id;
  } catch (e) {
    console.error('Supabase fail:', e);
    return null;
  }
}

// ===== ログイン（Google OAuth） =====
let currentUser = null;

async function loginWithGoogle() {
  if (!supabaseClient) return;
  await supabaseClient.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: loginReturnUrl() }
  });
}
// ログインの戻り先は、登録済みの index.html（ポータル）。ポータルが下の目印を見て診断へ送り返す
function loginReturnUrl() {
  if (!sessionStorage.getItem('fq_next_screen')) sessionStorage.setItem('fq_return_url', 'quest.html');
  return new URL('index.html', window.location.href).href;
}

// ログイン後にOAuthリダイレクトで戻ってきた際、続きの画面に自動で進めるための版。
// redirectToにクエリを足すとSupabase側の「許可済みリダイレクトURL」と一致しなくなり
// ログイン自体が失敗するため、行き先はURLではなくsessionStorageに持たせる。
async function loginWithGoogleThen(nextScreen) {
  if (!supabaseClient) return;
  sessionStorage.setItem('fq_next_screen', nextScreen);
  await supabaseClient.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: loginReturnUrl() }
  });
}

// 診断はGoogleログイン必須。未ログインならログインへ誘導し、ログイン済みなら通す。
function requireLoginThenGoTo(screenId) {
  if (currentUser) { goTo(screenId); return; }
  if (!supabaseClient) { alert('現在ログイン機能を利用できません。しばらくしてからお試しください。'); return; }
  loginWithGoogleThen(screenId);
}

async function logout() {
  if (!supabaseClient) return;
  await supabaseClient.auth.signOut();
}

// 同じ端末(device_id)に紐づく、まだ誰にも紐付いていない過去の匿名診断を
// ログインしたアカウントに引き取らせる。
// 直接UPDATE+RLSポリシー方式は環境依存の理由で信頼できなかったため、
// SECURITY DEFINER のRPC(claim_anonymous_diagnosis)経由にしている。
async function claimAnonymousHistory() {
  if (!supabaseClient || !currentUser) return;
  const deviceId = getDeviceId();
  try {
    const { data, error } = await supabaseClient.rpc('claim_anonymous_diagnosis', { p_device_id: deviceId });
    if (error) {
      console.error('claimAnonymousHistory error:', error, { deviceId, userId: currentUser.id });
      if (window.FQ_DEBUG) alert('claim error: ' + error.message + '\ndeviceId: ' + deviceId);
      return;
    }
    console.log(`claimAnonymousHistory: ${data}件を紐付け`, { deviceId, userId: currentUser.id });
    if (window.FQ_DEBUG) alert(`claim結果: ${data}件\ndeviceId: ${deviceId}\nuserId: ${currentUser.id}`);
  } catch (e) {
    console.error('claimAnonymousHistory failed:', e, { deviceId });
  }
}

// ログイン中のアカウントに紐づく診断を探し、profileIdが未確定でも
// 「マイページへ」を出せるようにする（トップ画面など診断フロー外からの導線用）
// こちらも同じ理由でRPC(get_my_latest_profile_id)経由にしている。
let myProfileId = null;
async function resolveMyProfileId() {
  if (!supabaseClient || !currentUser) { myProfileId = null; return; }
  try {
    const { data, error } = await supabaseClient.rpc('get_my_latest_profile_id');
    if (error) { console.error('resolveMyProfileId error:', error); return; }
    // S.profileIdは「今この端末のセッションで進行中の診断」を指すための変数であり、
    // ここで上書きするとアカウントより端末側の状態が優先されてしまうため触らない。
    // マイページのリンク先は常にmyProfileId（アカウント基準）を使う。
    myProfileId = data || null;
    renderAuthUI();
  } catch (e) {
    console.error('resolveMyProfileId failed:', e);
  }
}

// ログイン中アカウントの最新診断を、この端末のローカル状態(S)に持っていない場合に
// Supabaseから取得して補う（別端末からログインしてマイルームを開くケース用）。
async function loadMyResultFromServer() {
  if (!supabaseClient || !myProfileId) return false;
  try {
    const { data, error } = await supabaseClient
      .from('public_profiles')
      .select('nickname, parameter_scores, main_character, sub_character, is_hybrid, character_image')
      .eq('id', myProfileId)
      .single();
    if (error || !data) { console.error('loadMyResultFromServer error:', error); return false; }
    S.nickname = data.nickname || S.nickname;
    S.result = {
      parameterScores: data.parameter_scores,
      mainCharacter: data.main_character,
      subCharacter: data.sub_character,
      isHybrid: data.is_hybrid
    };
    S.characterImage = data.character_image || null;
    S.profileId = myProfileId;
    saveState();
    return true;
  } catch (e) {
    console.error('loadMyResultFromServer failed:', e);
    return false;
  }
}

// トップ画面などのアカウント情報からマイルームへ直接遷移する導線。
// この端末に診断データが無い場合はサーバーから読み込んでから遷移する。
async function goToMyRoom() {
  if (!currentUser) return;
  if (!S.result) {
    const ok = await loadMyResultFromServer();
    if (!ok) {
      alert('マイルームのデータを読み込めませんでした。少し待ってからもう一度お試しください。');
      return;
    }
  }
  goTo('room');
}

function renderAuthUI() {
  document.querySelectorAll('[data-auth-slot]').forEach(slot => {
    if (currentUser) {
      const name = currentUser.user_metadata?.full_name || currentUser.email || 'ログイン中';
      const avatar = currentUser.user_metadata?.avatar_url;
      const mypageLink = myProfileId
        ? `<button onclick="goToMyRoom()" style="background:none;border:none;color:var(--accent);font-size:0.72rem;cursor:pointer;text-decoration:underline;padding:0;font-family:'Noto Sans JP',sans-serif">マイルーム</button>`
        : '';
      slot.innerHTML = `
        <div style="display:flex;align-items:center;gap:6px;font-size:0.72rem;color:var(--sub)">
          ${avatar ? `<img src="${avatar}" style="width:20px;height:20px;border-radius:50%">` : ''}
          <span style="max-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${name}</span>
          ${mypageLink}
          <button onclick="logout()" style="background:none;border:none;color:var(--accent);font-size:0.72rem;cursor:pointer;text-decoration:underline;padding:0">ログアウト</button>
        </div>`;
    } else {
      slot.innerHTML = `<button onclick="loginWithGoogle()" style="background:var(--raised);border:1px solid rgba(96,165,250,0.25);color:var(--ink);border-radius:20px;padding:5px 12px;font-size:0.72rem;cursor:pointer;font-family:'Noto Sans JP',sans-serif">Googleでログイン</button>`;
    }
  });
}

// 「最終ログイン日」用。Supabase標準のlast_sign_in_atはセッションが続く限り更新されず、
// 毎日開いている人でも古い日付になるため、アプリを開いた事実を自前で記録する。
// 書き込みを減らすため同じブラウザからは1時間に1回までに間引く。失敗しても本体の動作には影響させない。
async function touchLastActive() {
  if (!supabaseClient || !currentUser) return;
  const key = `fq_last_touch_${currentUser.id}`;
  try {
    const last = parseInt(localStorage.getItem(key) || '0', 10);
    if (Date.now() - last < 60 * 60 * 1000) return;
    const { error } = await supabaseClient.rpc('touch_last_active');
    if (error) { console.error('touch_last_active error:', error); return; }
    localStorage.setItem(key, String(Date.now()));
  } catch (e) {
    console.error('touchLastActive failed:', e);
  }
}

// 管理者の承認を受けたか。実際の制限はデータベース側にあり、ここは画面の出し分けだけ
let approved = false;
async function refreshApproval() {
  approved = false;
  if (supabaseClient && currentUser) {
    try { approved = (await supabaseClient.rpc('is_member')).data === true; }
    catch (e) { console.error('is_member failed:', e); }
  }
  document.body.classList.toggle('not-approved', !approved);
  document.getElementById('room-pending')?.classList.toggle('hidden', approved);
}

async function deleteMyAccount() {
  if (!currentUser) return;
  if (!confirm('アカウントを削除しますか？\n\n診断結果、プロフィール、Lvとクエストの記録がすべて消えます。元に戻せません。')) return;
  const { error } = await supabaseClient.rpc('delete_my_account');
  if (error) {
    alert(error.message.includes('admin')
      ? '管理者のアカウントは削除できません。先に、ほかの管理者に管理者から外してもらってください。'
      : '削除できませんでした。時間をおいて、もう一度お試しください。');
    return;
  }
  // この端末に残っている診断の記録も消す
  Object.keys(localStorage).filter(k => k.startsWith('fq_')).forEach(k => localStorage.removeItem(k));
  sessionStorage.clear();
  await supabaseClient.auth.signOut({ scope: 'local' });
  alert('アカウントを削除しました。');
  window.location.href = 'index.html';
}

async function initAuth() {
  if (!supabaseClient) return;
  const { data: { session } } = await supabaseClient.auth.getSession();
  currentUser = session ? session.user : null;
  renderAuthUI();
  await refreshApproval();
  if (currentUser) { await claimAnonymousHistory(); await resolveMyProfileId(); touchLastActive(); }

  supabaseClient.auth.onAuthStateChange(async (event, session) => {
    currentUser = session ? session.user : null;
    renderAuthUI();
    if (event === 'SIGNED_IN') { await claimAnonymousHistory(); await resolveMyProfileId(); touchLastActive(); }
    if (event === 'SIGNED_OUT') { myProfileId = null; renderAuthUI(); }
  });
}

// マイページ用のアバター画像だけをSupabaseに同期する（他の項目は更新不可のRLS設定）
// profileIdが未確定（初回insertが未完了/失敗）の場合は、この場で行の作成を試みてから同期する
async function syncCharacterImageToSupabase() {
  if (!supabaseClient || !S.characterImage || !S.result) return;
  try {
    if (!S.profileId) {
      const id = await saveResultToSupabase(S.result);
      if (!id) return;
      S.profileId = id;
      saveState();
    }
    const { error } = await supabaseClient
      .from('diagnosis_results')
      .update({ character_image: S.characterImage })
      .eq('id', S.profileId);
    if (error) console.error('character_image sync error:', error);
  } catch (e) {
    console.error('character_image sync failed:', e);
  }
}

// ===== 状態管理 =====
let S = {
  nickname: '', stage: null, interests: [],
  currentQ: 0, answers: [], result: null, characterImage: null, profileId: null,
  portraitHint: ''
};

function saveState() {
  try { localStorage.setItem('fq_state', JSON.stringify(S)); } catch (e) {}
}
function loadState() {
  try {
    const d = localStorage.getItem('fq_state');
    if (d) { const p = JSON.parse(d); if (p.result) { S = p; return true; } }
  } catch (e) {}
  return false;
}

// ===== 背景パーティクル =====
function createParticles() {
  const el = document.getElementById('gec-bg');
  if (!el) return;
  const colors = ['rgba(96,165,250,', 'rgba(37,99,235,', 'rgba(6,182,212,'];
  for (let i = 0; i < 40; i++) {
    const p = document.createElement('div');
    p.className = 'particle';
    const c = colors[Math.floor(Math.random() * colors.length)];
    p.style.left = Math.random() * 100 + '%';
    p.style.top = Math.random() * 100 + '%';
    const sz = (2 + Math.random() * 3) + 'px';
    p.style.width = sz;
    p.style.height = sz;
    p.style.background = c + '0.8)';
    el.appendChild(p);
  }
}

// 回答の途中でポータルへ移ると回答が消えるので、移る前に確かめる
document.addEventListener('click', e => {
  if (!e.target.closest('a[data-portal]')) return;
  const survey = document.getElementById('screen-survey');
  if (survey && survey.classList.contains('active') && !confirm('ポータルに戻ると、ここまでの回答は消えます。戻りますか？')) e.preventDefault();
});

// ===== 画面遷移 =====
function goTo(id) {
  // マイルーム/承認画面はアカウントに紐づく画面のため、未ログインなら必ずログインへ誘導する
  if ((id === 'room' || id === 'approve') && !currentUser) { requireLoginThenGoTo(id); return; }
  if (currentUser && !approved && ['quest', 'share', 'approve', 'xp'].includes(id)) {
    alert('管理者の承認後に使えます。');
    if (!document.getElementById('screen-room').classList.contains('active')) goTo('room');
    return;
  }
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const t = document.getElementById('screen-' + id);
  if (!t) return;
  t.classList.add('active');
  // 分析中（数秒）だけポータルへ戻るボタンを隠す。回答中は押すと確認が出る。
  document.body.classList.toggle('hide-portal-back', id === 'analyzing');
  window.scrollTo(0, 0);
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;

  if (id === 'reveal')   renderReveal();
  if (id === 'detail')   renderDetail();
  if (id === 'quest')    renderQuest();
  if (id === 'share')    renderShare();
  if (id === 'room')     renderRoom();
  if (id === 'approve')  renderApprovals();
  if (id === 'xp')       renderXp();
}

// ===== プロフィール =====
function selectStage(btn) {
  document.querySelectorAll('#stage-options button').forEach(b => b.classList.remove('selected'));
  btn.classList.add('selected');
  S.stage = btn.dataset.value;
}
function toggleInterest(btn) {
  const v = btn.dataset.value;
  if (btn.classList.contains('selected')) {
    btn.classList.remove('selected');
    S.interests = S.interests.filter(i => i !== v);
  } else {
    btn.classList.add('selected');
    S.interests.push(v);
  }
}
function startSurvey() {
  const nn = document.getElementById('nickname-input').value.trim();
  if (!nn) {
    const inp = document.getElementById('nickname-input');
    inp.style.borderColor = '#ef4444';
    inp.placeholder = 'ニックネームを入力してください';
    inp.focus();
    return;
  }
  S.nickname = nn;
  S.currentQ = 0;
  S.answers = QUESTIONS.map(() => null);
  goTo('survey');
  renderQ(0);
}

// ===== サーベイ =====
const SEC_LABELS = {
  vision: 'ビジョン力', action: '実行力', empathy: '共感力',
  analysis: '分析力', creative: '創造力', risk: '挑戦力',
  team: '巻き込み力', persist: '継続力'
};

function renderQ(idx) {
  const q   = QUESTIONS[idx];
  const tot = QUESTIONS.length;
  const pct = Math.round((idx / tot) * 100);

  document.getElementById('q-counter').textContent = `Q${idx+1} / ${tot}`;
  document.getElementById('survey-progress').style.width = pct + '%';
  document.getElementById('q-text').textContent = q.question;

  const secEl = document.getElementById('q-section');
  const lblEl = document.getElementById('q-type-label');

  if (q.type === 'scale') {
    secEl.textContent = SEC_LABELS[q.section] || '';
    lblEl.textContent = 'あなたの度合いを選んでください';
  } else if (q.type === 'scenario') {
    secEl.textContent = 'シナリオ選択';
    lblEl.textContent = 'あなたならどうしますか？';
  } else if (q.type === 'value') {
    secEl.textContent = '価値観';
    lblEl.textContent = 'あなたの価値観に近いものを選んでください';
  } else {
    secEl.textContent = '自由記述（スキップ可）';
    lblEl.textContent = '自由に入力してください';
  }

  document.getElementById('answer-scale').classList.add('hidden');
  document.getElementById('answer-choice').classList.add('hidden');
  document.getElementById('answer-text').classList.add('hidden');

  const nextBtn = document.getElementById('survey-next-btn');
  nextBtn.disabled = true;
  const backBtn = document.getElementById('survey-back-btn');
  backBtn.disabled = idx === 0;
  backBtn.style.opacity = idx === 0 ? '0.4' : '1';

  const existing = S.answers[idx];

  if (q.type === 'scale') {
    document.getElementById('answer-scale').classList.remove('hidden');
    document.querySelectorAll('.scale-btn').forEach(b => b.classList.remove('selected'));
    if (existing) {
      const sel = document.querySelector(`.scale-btn[data-val="${existing.value}"]`);
      if (sel) sel.classList.add('selected');
      nextBtn.disabled = false;
    }
  } else if (q.type === 'scenario' || q.type === 'value') {
    document.getElementById('answer-choice').classList.remove('hidden');
    const box = document.getElementById('answer-choice');
    box.innerHTML = '';
    q.options.forEach((opt, i) => {
      const b = document.createElement('button');
      b.className = 'choice-btn';
      b.textContent = opt.label;
      b.dataset.param = opt.parameter;
      b.dataset.idx   = i;
      if (existing && parseInt(existing.value) === i) {
        b.classList.add('selected');
        nextBtn.disabled = false;
      }
      b.onclick = function() {
        document.querySelectorAll('.choice-btn').forEach(x => x.classList.remove('selected'));
        this.classList.add('selected');
        S.answers[idx] = { questionId: q.id, type: q.type, value: this.dataset.idx, parameter: this.dataset.param };
        nextBtn.disabled = false;
      };
      box.appendChild(b);
    });
  } else {
    document.getElementById('answer-text').classList.remove('hidden');
    const ta = document.getElementById('free-text-input');
    ta.value = (existing && existing.value) ? existing.value : '';
    nextBtn.disabled = false;
    ta.oninput = function() {
      S.answers[idx] = { questionId: q.id, type: 'free_text', value: ta.value, parameter: null };
    };
  }
}

function selectScale(btn) {
  document.querySelectorAll('.scale-btn').forEach(b => b.classList.remove('selected'));
  btn.classList.add('selected');
  const q = QUESTIONS[S.currentQ];
  S.answers[S.currentQ] = { questionId: q.id, type: 'scale', value: parseInt(btn.dataset.val), parameter: q.parameter };
  document.getElementById('survey-next-btn').disabled = false;
}

function goSurveyNext() {
  const idx = S.currentQ;
  const q   = QUESTIONS[idx];
  if (q.type === 'free_text') {
    const ta = document.getElementById('free-text-input');
    S.answers[idx] = { questionId: q.id, type: 'free_text', value: ta.value, parameter: null };
  }
  if (idx < QUESTIONS.length - 1) {
    S.currentQ++;
    renderQ(S.currentQ);
  } else {
    startAnalyzing();
  }
}

function goSurveyBack() {
  if (S.currentQ > 0) { S.currentQ--; renderQ(S.currentQ); }
}

// ===== 診断処理 =====
function startAnalyzing() {
  goTo('analyzing');
  saveState();

  const msgs   = ['ビジョン力を測定中…', '実行力を解析中…', '共感力を確認中…', '分析力をスキャン中…', '創造力を評価中…', '挑戦力を測定中…', '巻き込み力を解析中…', '継続力を確認中…', 'キャラを召喚中…'];
  const emojis = ['⚔️', '🛡️', '🙏', '🔮', '🗡️', '💰', '🧠', '✨', '🌟'];
  let mi = 0;
  const iv = setInterval(() => {
    document.getElementById('analyzing-msg').textContent = msgs[mi % msgs.length];
    document.getElementById('analyzing-emoji').textContent = emojis[mi % emojis.length];
    mi++;
  }, 550);

  const valid  = S.answers.filter(a => a !== null);
  const result = runDiagnosis(valid);
  S.result = result;
  S.characterImage = null;
  S.profileId = null;
  saveResultToSupabase(result).then(id => {
    if (id) { S.profileId = id; saveState(); }
  });

  setTimeout(() => {
    const norm = normalizeScores(result.parameterScores);
    const map  = { vision: 'VISION', action: 'ACTION', empathy: 'EMPATHY', analysis: 'ANALYSIS', creative: 'CREATIVE', risk: 'RISK', team: 'TEAM', persist: 'PERSIST' };
    Object.entries(map).forEach(([k, K]) => {
      document.getElementById('pb-' + k).style.width = norm[K] + '%';
      document.getElementById('p-'  + k).textContent = result.parameterScores[K];
    });
  }, 400);

  setTimeout(() => { clearInterval(iv); saveState(); goTo('reveal'); }, 5000);
}

// ===== キャラ出現 =====
function renderReveal() {
  const r = S.result; if (!r) return;
  const main = CHARACTERS[r.mainCharacter];
  const sub  = CHARACTERS[r.subCharacter];
  document.getElementById('reveal-nickname').textContent   = S.nickname;
  document.getElementById('reveal-char-emoji').textContent = main.emoji;
  document.getElementById('reveal-char-name').textContent  = main.name;
  document.getElementById('reveal-char-type').textContent  = main.entrepreneurType;
  document.getElementById('reveal-char-copy').textContent  = `「${main.catchcopy}」`;
  if (sub) {
    document.getElementById('reveal-sub-emoji').textContent = sub.emoji;
    document.getElementById('reveal-sub-name').textContent  = sub.name;
    document.getElementById('reveal-sub-type').textContent  = sub.entrepreneurType;
  }
  document.getElementById('reveal-hybrid-badge').classList.toggle('hidden', !r.isHybrid);
}

// ===== 結果詳細 =====
const P_COLORS = { VISION: '#60a5fa', ACTION: '#f87171', EMPATHY: '#34d399', ANALYSIS: '#818cf8', CREATIVE: '#a78bfa', RISK: '#fbbf24', TEAM: '#22d3ee', PERSIST: '#fb923c' };

function renderDetail() {
  const r = S.result; if (!r) return;
  const main = CHARACTERS[r.mainCharacter];
  document.getElementById('detail-emoji').textContent    = main.emoji;
  document.getElementById('detail-name').textContent     = main.name;
  document.getElementById('detail-type').textContent     = main.entrepreneurType;
  document.getElementById('detail-copy').textContent     = main.catchcopy;
  document.getElementById('detail-nickname').textContent = S.nickname;

  const norm   = normalizeScores(r.parameterScores);
  const params = [['VISION','ビジョン力'],['ACTION','実行力'],['EMPATHY','共感力'],['ANALYSIS','分析力'],['CREATIVE','創造力'],['RISK','挑戦力'],['TEAM','巻き込み力'],['PERSIST','継続力']];
  document.getElementById('detail-status').innerHTML = params.map(([K,L]) => `
    <div>
      <div style="display:flex;justify-content:space-between;margin-bottom:4px">
        <span style="font-size:0.75rem;color:var(--sub)">${L}</span>
        <span style="font-size:0.75rem;font-weight:700;color:var(--ink)">${r.parameterScores[K]}</span>
      </div>
      <div class="status-bar"><div class="status-fill" style="width:${norm[K]}%;background:${P_COLORS[K]};transition:width 1s ease 0.3s"></div></div>
    </div>`).join('');

  document.getElementById('detail-strengths').innerHTML = main.strengths.map(s =>
    `<li style="display:flex;align-items:flex-start;gap:8px;font-size:0.9rem"><span style="color:var(--accent);margin-top:2px">▸</span><span>${s}</span></li>`).join('');

  document.getElementById('detail-weaknesses').innerHTML = main.weaknesses.map(w =>
    `<li style="display:flex;align-items:flex-start;gap:8px;font-size:0.9rem;color:var(--ink)"><span style="color:#818cf8;margin-top:2px">◇</span><span>${w}</span></li>`).join('');

  document.getElementById('detail-compat').innerHTML = main.compatibleCharacters.map(name => {
    const c = Object.values(CHARACTERS).find(x => x.name === name);
    return c ? `<div class="gec-card" style="padding:12px;text-align:center;flex:1"><div style="font-size:1.8rem;margin-bottom:4px">${c.emoji}</div><div style="font-size:0.8rem;font-weight:700">${c.name}</div><div style="font-size:0.65rem;color:var(--sub)">${c.entrepreneurType}</div></div>` : '';
  }).join('');

  renderPortraitState();
}

// ===== AIポートレート生成 =====
function renderPortraitState() {
  const img    = document.getElementById('detail-portrait-img');
  const btn    = document.getElementById('detail-portrait-btn');
  const status = document.getElementById('detail-portrait-status');
  if (!img || !btn) return;
  status.textContent = '';
  const hintInput = document.getElementById('detail-portrait-hint');
  if (hintInput) hintInput.value = S.portraitHint || '';
  if (S.characterImage) {
    img.src = S.characterImage;
    img.classList.remove('hidden');
    btn.textContent = '🔄 再生成';
  } else {
    img.classList.add('hidden');
    btn.textContent = '🎨 AIポートレートを生成';
  }
  updateSharePortrait();
}

function updateSharePortrait() {
  const img   = document.getElementById('share-portrait-img');
  const emoji = document.getElementById('share-emoji');
  if (!img || !emoji) return;
  if (S.characterImage) {
    img.src = S.characterImage;
    img.classList.remove('hidden');
    emoji.classList.add('hidden');
  } else {
    img.classList.add('hidden');
    emoji.classList.remove('hidden');
  }
}

// キャラごとに作り込んだ英語プロンプト（日本語や16進カラーコードを直接混ぜると
// モデルが混乱して破綻した絵になるため、character.id単位で手書きしている）
const PORTRAIT_PROMPTS = {
  hero: 'a valiant fantasy RPG hero in ornate gold-and-orange armor, holding a glowing sword aloft, radiating charisma and bold leadership, warm sunrise lighting, heroic pose',
  warrior: 'a battle-hardened fantasy RPG warrior in rugged crimson steel armor with a large shield, mid-charge stance, fierce determined expression, dramatic red lighting',
  monk: 'a serene fantasy RPG monk healer in flowing emerald-and-white robes, hands glowing with gentle healing light, calm compassionate expression, soft green lighting',
  mage: 'a mysterious fantasy RPG mage in a deep purple hooded robe, conjuring swirling violet arcane energy with glowing runes, dramatic purple lighting',
  thief: 'a bold fantasy RPG treasure hunter in dark navy adventuring gear with a map and compass, standing at the entrance of an ancient ruin, sharp curious eyes, moody blue-black lighting',
  merchant: 'a shrewd fantasy RPG merchant in fine amber-and-gold robes, holding a ledger and coin pouch, confident friendly smile, warm golden lighting',
  strategist: 'a calm fantasy RPG strategist in blue robes, studying a glowing holographic map, sharp intelligent gaze, cool blue lighting',
  summoner: 'a mystical fantasy RPG summoner in teal-and-cyan robes, surrounded by softly glowing spirit orbs, warm welcoming expression, ethereal teal lighting'
};

// 8パラメータそれぞれの見た目上のニュアンス。回答で高かったパラメータを
// 上位2つ選んで演出に反映し、同じキャラでも人によって見た目に差が出るようにする
const PARAM_VISUAL_HINTS = {
  VISION: 'gazing toward a distant glowing horizon',
  ACTION: 'captured mid-motion in a dynamic action pose',
  EMPATHY: 'with a warm, gentle, compassionate expression',
  ANALYSIS: 'surrounded by floating glowing data charts and diagrams',
  CREATIVE: 'surrounded by swirling magical sparks and abstract shapes',
  RISK: 'standing fearlessly at a cliff edge in dramatic wind',
  TEAM: 'flanked by faint silhouettes of loyal allies',
  PERSIST: 'weathered but unbroken, standing firm despite battle scars'
};

function topParameters(scores, n) {
  return Object.entries(scores).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
}

function buildPortraitPrompt(main, result, userHint) {
  const base = PORTRAIT_PROMPTS[main.id] || `a fantasy RPG character embodying ${main.entrepreneurType}`;
  const hints = topParameters(result.parameterScores, 2).map(p => PARAM_VISUAL_HINTS[p]).filter(Boolean);
  const extra = hints.length ? `, ${hints.join(', ')}` : '';
  // ユーザーが任意入力した生成条件（性別・髪型など）をそのまま自然文としてプロンプトに混ぜる
  const custom = (userHint || '').trim() ? `, ${userHint.trim()}` : '';
  return `${base}${extra}${custom}, bust-up portrait, detailed fantasy game concept art, digital painting, highly detailed, no text, no watermark, no logo, no signature`;
}

// 回答内容から決定的なハッシュ値を作る（同じ人が初めて生成する分には毎回同じ絵になり、
// 全く同じ回答でない限り他の人とは異なるシードになる「非重複因子」として使う）
function hashStringToInt(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (Math.imul(31, hash) + str.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function computeProfileSeed(result, nickname) {
  const key = `${nickname}|${JSON.stringify(result.parameterScores)}|${result.mainCharacter}|${result.subCharacter}`;
  return hashStringToInt(key) % 1000000;
}

async function generateCharacterImage() {
  const r = S.result; if (!r) return;
  const main   = CHARACTERS[r.mainCharacter];
  const btn    = document.getElementById('detail-portrait-btn');
  const status = document.getElementById('detail-portrait-status');
  const isRegenerate = !!S.characterImage;

  const originalLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ 生成中…（数秒〜十数秒かかります）';
  status.textContent = '';

  try {
    const hintInput = document.getElementById('detail-portrait-hint');
    S.portraitHint = hintInput ? hintInput.value : S.portraitHint;
    saveState();
    const prompt = buildPortraitPrompt(main, r, S.portraitHint);
    // 初回は回答内容から決まるシード、再生成のたびにランダムなシードで変化を出す
    const seed = isRegenerate ? Math.floor(Math.random() * 1000000) : computeProfileSeed(r, S.nickname);
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=512&height=512&seed=${seed}&nologo=true`;

    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload  = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });

    S.characterImage = dataUrl;
    saveState();
    renderPortraitState();
    syncCharacterImageToSupabase();
  } catch (e) {
    console.error('generateCharacterImage failed:', e);
    status.textContent = '⚠️ 画像生成に失敗しました。もう一度お試しください。';
    btn.textContent = originalLabel;
  } finally {
    btn.disabled = false;
  }
}

// ===== ポートレート画像のアップロード差し替え =====
function resizeImageFile(file, maxDim) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width  = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width  = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function handlePortraitUpload(event) {
  const file = event.target.files[0];
  event.target.value = ''; // 同じファイルを選び直せるようにリセット
  if (!file) return;

  const status = document.getElementById('detail-portrait-status');
  if (!file.type.startsWith('image/')) {
    status.textContent = '⚠️ 画像ファイルを選択してください';
    return;
  }

  try {
    S.characterImage = await resizeImageFile(file, 640);
    saveState();
    renderPortraitState();
    syncCharacterImageToSupabase();
  } catch (e) {
    console.error('handlePortraitUpload failed:', e);
    status.textContent = '⚠️ 画像の読み込みに失敗しました';
  }
}

// ===== クエスト =====
const HINTS = {
  hero:['まずアイデアを1枚の紙にまとめましょう','信頼できる3人に話す機会を作りましょう','フィードバックはメモしておきましょう'],
  warrior:['24〜48時間の期限を設定しましょう','完璧より「まず動く」を優先しましょう','小さくても実行した記録を残しましょう'],
  monk:['会話しやすい場所を選びましょう','相手の話を7割聞くことを意識しましょう','共通するキーワードを書き出しましょう'],
  mage:['アイデアを3つ書き出しましょう','「誰の何の課題か」を各アイデアに書きましょう','最も顧客に近い1つを選びましょう'],
  thief:['SNS・ニュース・街中から変化を探しましょう','「なぜ今なのか？」を分析しましょう','気になったものは記録しておきましょう'],
  merchant:['誰が・何に・いくら払うかを1文で書きましょう','類似サービスの料金も調べてみましょう','自分なりの価格感覚をつけましょう'],
  strategist:['市場・競合・顧客の3つを分けて整理しましょう','それぞれ3つずつ書き出すだけでOKです','優先すべき課題を1つ決めましょう'],
  summoner:['どんな専門性を持つ仲間が必要かリストしましょう','既存のネットワークから候補者を探しましょう','まず1人に声をかけてみましょう']
};

function showToast(text, color) {
  const t = document.createElement('div');
  t.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:9999;max-width:92vw;background:rgba(6,9,26,0.95);border:1px solid rgba(96,165,250,0.35);border-radius:50px;padding:10px 18px;font-size:0.85rem;font-weight:700;box-shadow:0 4px 16px rgba(0,0,0,0.4);transition:opacity 0.4s ease;color:' + (color || '#fff');
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 400); }, 3500);
}

let myLevelInfo = null; // 最後に取得したget_my_level()の結果をキャッシュ（マイルーム/クエスト画面で共有）

async function fetchMyLevelInfo() {
  if (!currentUser || !supabaseClient) { myLevelInfo = null; return null; }
  try {
    const { data, error } = await supabaseClient.rpc('get_my_level');
    if (error) { console.error('get_my_level error:', error); return myLevelInfo; }
    const row = Array.isArray(data) ? data[0] : data;
    myLevelInfo = row || { level: 1, pending_claim_id: null };
    return myLevelInfo;
  } catch (e) {
    console.error('fetchMyLevelInfo failed:', e);
    return myLevelInfo;
  }
}

async function renderQuest() {
  const r = S.result; if (!r) return;
  const main = CHARACTERS[r.mainCharacter];
  document.getElementById('quest-char-name').textContent  = main.name;
  document.getElementById('quest-emoji').textContent      = main.emoji;

  const info = await fetchMyLevelInfo();
  const level = info ? info.level : 1;
  document.getElementById('quest-label').textContent = `QUEST Lv.${level}`;
  document.getElementById('quest-description').textContent = getQuestTextForLevel(level, r.mainCharacter);

  const hints = level === 1 ? (HINTS[r.mainCharacter] || null) : null;
  document.getElementById('quest-hints-card').classList.toggle('hidden', !hints);
  if (hints) {
    document.getElementById('quest-hints').innerHTML = hints.map(h => `<div style="display:flex;gap:8px"><span style="color:var(--accent)">▸</span><span>${h}</span></div>`).join('');
  }

  const submitCard  = document.getElementById('quest-submit-card');
  const pendingCard = document.getElementById('quest-pending-card');
  if (info && info.pending_claim_id) {
    submitCard.classList.add('hidden');
    pendingCard.classList.remove('hidden');
    document.getElementById('quest-pending-text').textContent = info.pending_achievement_text || '';
    document.getElementById('quest-pending-progress').textContent = `承認 ${info.pending_approvals_count}/${info.pending_approvals_required}人`;
    document.getElementById('quest-pending-date').textContent = info.pending_created_at ? new Date(info.pending_created_at).toLocaleDateString('ja-JP') : '';
  } else {
    pendingCard.classList.add('hidden');
    submitCard.classList.toggle('hidden', !currentUser);
    document.getElementById('quest-achievement-input').value = '';
    document.getElementById('quest-submit-msg').textContent = '';
  }
}

async function submitQuestClaim() {
  if (!currentUser) { alert('ログインすると申請できます。'); return; }
  const input = document.getElementById('quest-achievement-input');
  const text = input.value.trim();
  const msg = document.getElementById('quest-submit-msg');
  if (!text) {
    msg.style.color = '#b3261e';
    msg.textContent = '達成状況を記入してください';
    return;
  }
  msg.style.color = '#002c50';
  msg.textContent = '申請中...';
  try {
    const { error } = await supabaseClient.rpc('submit_level_claim', { p_achievement_text: text });
    if (error) {
      console.error('submit_level_claim error:', error);
      msg.style.color = '#b3261e';
      msg.textContent = error.message === 'claim already pending' ? '既に申請中のクエストがあります' : '⚠️ 申請に失敗しました';
      return;
    }
    msg.style.color = '#176b45';
    msg.textContent = '';
    await renderQuest();
    // 申請欄は隠れるので、「承認待ち」の欄に知らせを出す
    document.getElementById('quest-sent-msg').classList.remove('hidden');
  } catch (e) {
    console.error('submitQuestClaim failed:', e);
    msg.style.color = '#b3261e';
    msg.textContent = '⚠️ 申請に失敗しました';
  }
}

// ===== 経験値（XP）と AI 連携 =====
let xpCatalog = null, xpTokenPlain = '';
const XP_KIND = { repeat: '何度でも', once: '一度だけ', case: '案件ごとに一度' };
const todayStr = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

async function loadXpCatalog() {
  if (xpCatalog) return xpCatalog;
  const { data, error } = await supabaseClient.from('xp_actions').select('*').order('sort');
  if (error) { console.error('xp_actions error:', error); return []; }
  return (xpCatalog = data || []);
}

async function renderXp() {
  const cat = await loadXpCatalog();
  const sel = document.getElementById('xp-action');
  if (!sel.options.length) {
    sel.innerHTML = GecXp.ORDER.map(c => `<optgroup label="${GecXp.CATS[c]}">` + cat.filter(a => a.category === c)
      .map(a => `<option value="${a.code}">${a.label}（+${a.xp}・${XP_KIND[a.kind]}）</option>`).join('') + '</optgroup>').join('');
  }
  const d = document.getElementById('xp-date');
  d.max = todayStr(); if (!d.value) d.value = todayStr();
  d.min = new Date(Date.now() + 9 * 3600e3 - 14 * 864e5).toISOString().slice(0, 10);
  onXpActionChange();
  const { data } = await supabaseClient.rpc('get_public_xp', { p_user_ids: [currentUser.id] });
  const row = (data || [])[0];
  document.getElementById('xp-total').textContent = GecXp.num(row ? row.total_xp : 0);
  document.getElementById('xp-bars').innerHTML = GecXp.bars(row ? row.by_category : {});
  try {
    const total = row ? row.total_xp : 0;
    const [{ data: lv }, { data: steps }] = await Promise.all([supabaseClient.rpc('get_my_level'), supabaseClient.from('xp_levels').select('*')]);
    const cur = (lv && lv[0]) ? lv[0].level : 1;
    const next = (steps || []).find(s => s.level === cur + 1);
    document.getElementById('xp-lv').textContent = next
      ? `Lv.${cur} ／ 次のLv.${cur + 1}まで、あと ${GecXp.num(Math.max(0, next.min_xp - total))} XP` : `Lv.${cur}`;
  } catch (e) { console.error('xp level failed:', e); }
  await refreshXpToken();
}

function onXpActionChange() {
  const a = (xpCatalog || []).find(x => x.code === document.getElementById('xp-action').value);
  if (!a) return;
  document.getElementById('xp-count-wrap').classList.toggle('hidden', a.kind !== 'repeat');
  document.getElementById('xp-count').max = a.daily_cap || 10;
  document.getElementById('xp-case-wrap').classList.toggle('hidden', a.kind !== 'case');
  const c = document.getElementById('xp-case');
  if (a.kind === 'case' && !c.value) c.value = Math.random().toString(36).slice(2, 10);
  document.getElementById('xp-rule').textContent = a.kind === 'repeat'
    ? `1日${a.daily_cap || 10}回まで。その日の合計回数を入れてください（もう一度記録すると置き換わります）。`
    : a.kind === 'once' ? '一度だけ数えます（2回目以降は数えません）。' : '同じ案件の目印では、一度だけ数えます。';
}

async function submitXp() {
  const msg = document.getElementById('xp-msg');
  const a = (xpCatalog || []).find(x => x.code === document.getElementById('xp-action').value);
  if (!a) return;
  const ev = { action: a.code, date: document.getElementById('xp-date').value || todayStr() };
  if (a.kind === 'repeat') ev.count = parseInt(document.getElementById('xp-count').value, 10) || 1;
  if (a.kind === 'case') ev.case = document.getElementById('xp-case').value.trim().toLowerCase();
  if (a.kind === 'case' && !/^[a-z0-9_-]{1,24}$/.test(ev.case)) { msg.style.color = '#b3261e'; msg.textContent = '案件の目印は、半角の英小文字・数字・「-」「_」で24字までです。'; return; }
  msg.style.color = '#002c50'; msg.textContent = '記録中...';
  const { data, error } = await supabaseClient.rpc('log_my_xp', { p_events: [ev] });
  if (error) { msg.style.color = '#b3261e'; msg.textContent = '記録できませんでした。回数や日付（14日前まで）を確かめてください。'; return; }
  msg.style.color = '#176b45'; msg.textContent = `✅ 記録しました（累計 ${GecXp.num(data.total_xp)} XP）`;
  if (a.kind === 'case') document.getElementById('xp-case').value = '';
  renderXp();
}

async function refreshXpToken() {
  const { data } = await supabaseClient.rpc('get_my_xp_token');
  const t = (data || [])[0];
  const fmt = v => new Date(v).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  document.getElementById('xp-token-status').textContent = t
    ? `連携中（発行 ${fmt(t.created_at)}${t.last_used_at ? ' ／ 最後に受信 ' + fmt(t.last_used_at) : ' ／ まだ受信なし'}）` : 'まだ連携していません。';
  document.getElementById('xp-revoke').classList.toggle('hidden', !t);
  document.getElementById('xp-prompt').value = buildXpPrompt(xpTokenPlain);
}

async function createXpToken() {
  const status = document.getElementById('xp-token-status').textContent;
  if (status.startsWith('連携中') && !confirm('合言葉を作り直します。いまのAIの連携は止まり、新しい合言葉に入れ替えるまで送れなくなります。よろしいですか？')) return;
  const { data, error } = await supabaseClient.rpc('create_xp_token');
  if (error || !data) { alert('発行できませんでした。時間をおいて、もう一度お試しください。'); return; }
  xpTokenPlain = data;
  document.getElementById('xp-token-value').value = data;
  document.getElementById('xp-token-box').classList.remove('hidden');
  await refreshXpToken();
}

async function revokeXpToken() {
  if (!confirm('AIとの連携をやめます。いまの合言葉は使えなくなります。よろしいですか？')) return;
  const { error } = await supabaseClient.rpc('revoke_xp_token');
  if (error) { alert('解除できませんでした。'); return; }
  xpTokenPlain = '';
  document.getElementById('xp-token-box').classList.add('hidden');
  await refreshXpToken();
}

function buildXpPrompt(token) {
  const list = (xpCatalog || []).map(a => `${a.code}\t${{ repeat: '↻', once: '★', case: '◇' }[a.kind]}\t+${a.xp}\t${a.label}${a.daily_cap ? '（1日' + a.daily_cap + '回まで）' : ''}`).join('\n');
  return `あなたは私の毎日の行動記録を、GECポータルの「経験値」に送る係です。私が一日の行動をまとめたら、下の決まりで送ってください。

【送り先】
POST ${SUPABASE_URL}/rest/v1/rpc/xp_ingest
ヘッダー: apikey: ${SUPABASE_ANON_KEY} ／ Content-Type: application/json
本文: {"p_token":"${token || '（合言葉をここに入れる）'}","p_events":[{"action":"行動コード","count":回数,"date":"YYYY-MM-DD","case":"案件の目印"}]}

【守ること（個人情報・取引先の情報を守るため）】
- 送ってよい項目は action / count / date / case の4つだけ。会社名・人の名前・金額・URL・メールアドレス・メモなど、ほかの情報は絶対に入れない。入れると、その送信は全体が断られます。
- 迷う行動、どれにも当てはまらない行動は送らない。
- 同じ成果を別の行動コードで二重に送らない。同じ成果の別名なら、上位のものを1つだけ送る。

【種類ごとの送り方】
- ↻ 何度でも：countに「その日の合計回数」を入れる。同じ日に送り直すと置き換わる。1日の上限を超えた分は数えない。
- ★ 一度だけ：到達したときに一度だけ送る。count・caseは付けない。
- ◇ 案件ごとに一度：caseに、案件ごとの目印を付ける。目印は、あなたが作る半角の英小文字・数字・「-」「_」の24字までのランダムな文字列（例: k3f9a2）。相手が推測できる文字は使わない。同じ案件には同じ目印を使い、目印と案件の対応表は私の手元にだけ置いて、送らない。
- dateは省略すると今日。14日前までの日付だけ送れる。

【行動コード】コード／種類／XP／内容
${list}`;
}

async function copyXpPrompt() {
  const m = document.getElementById('xp-copy-msg');
  try { await navigator.clipboard.writeText(document.getElementById('xp-prompt').value); m.style.color = '#176b45'; m.textContent = 'コピーしました。'; }
  catch (e) { m.style.color = '#b3261e'; m.textContent = '上の文章を選んで、コピーしてください。'; }
}

// ===== 仲間のクエスト承認 =====
async function renderApprovals() {
  const listEl = document.getElementById('approve-list');
  listEl.innerHTML = '<div style="text-align:center;font-size:0.85rem;color:var(--sub)">読み込み中...</div>';
  try {
    const { data, error } = await supabaseClient.rpc('get_pending_claims_to_approve');
    if (error) { console.error('get_pending_claims_to_approve error:', error); listEl.innerHTML = '<div style="text-align:center;font-size:0.85rem;color:#b3261e">読み込みに失敗しました</div>'; return; }
    if (!data || !data.length) {
      listEl.innerHTML = '<div style="text-align:center;font-size:0.85rem;color:var(--sub);padding:20px 0">今は承認待ちの申請がありません</div>';
      return;
    }
    listEl.innerHTML = data.map(c => {
      const main = CHARACTERS[c.main_character];
      const dateStr = new Date(c.created_at).toLocaleDateString('ja-JP', { month: 'short', day: 'numeric' });
      return `<div class="gec-card" style="padding:16px">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
          <span style="font-size:1.4rem">${main ? main.emoji : '❓'}</span>
          <div style="flex:1">
            <div style="font-size:0.85rem;font-weight:700">${escapeHtmlClient(c.nickname) || '???'} <span style="font-size:0.68rem;color:var(--sub)">Lv.${c.from_level}→${c.to_level}</span></div>
            <div style="font-size:0.65rem;color:var(--sub)">${dateStr}</div>
          </div>
        </div>
        <p style="font-size:0.85rem;line-height:1.6;color:var(--ink);white-space:pre-wrap;margin-bottom:12px">${escapeHtmlClient(c.achievement_text)}</p>
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span style="font-size:0.72rem;color:var(--accent)">承認 ${c.approvals_count}/${c.approvals_required}人</span>
          <button class="btn-secondary" style="font-size:0.78rem;padding:8px 16px" ${c.already_approved ? 'disabled' : ''} onclick="approveClaim('${c.claim_id}', this)">${c.already_approved ? '✅ 承認済み' : '承認する'}</button>
        </div>
      </div>`;
    }).join('');
  } catch (e) {
    console.error('renderApprovals failed:', e);
    listEl.innerHTML = '<div style="text-align:center;font-size:0.85rem;color:#b3261e">読み込みに失敗しました</div>';
  }
}

async function approveClaim(claimId, btn) {
  if (btn) { btn.disabled = true; btn.textContent = '処理中...'; }
  try {
    const { data, error } = await supabaseClient.rpc('approve_level_claim', { p_claim_id: claimId });
    if (error) {
      console.error('approve_level_claim error:', error);
      if (btn) { btn.disabled = false; btn.textContent = '承認する'; }
      alert('承認に失敗しました: ' + error.message);
      return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (row && row.leveled_up) showToast('🎉 あなたの承認でLvアップが成立しました！', '#fbbf24');
    else if (row) showToast(`✅ 承認しました（${row.approvals_count}/${row.approvals_required}人）`, '#34d399');
    await renderApprovals();
  } catch (e) {
    console.error('approveClaim failed:', e);
    if (btn) { btn.disabled = false; btn.textContent = '承認する'; }
  }
}

function escapeHtmlClient(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}

// ===== 共有 =====
function renderShare() {
  const r = S.result; if (!r) return;
  const main = CHARACTERS[r.mainCharacter];
  document.getElementById('share-emoji').textContent     = main.emoji;
  document.getElementById('share-char-name').textContent = main.name;
  document.getElementById('share-char-type').textContent = main.entrepreneurType;
  document.getElementById('share-char-copy').textContent = main.catchcopy;
  document.getElementById('share-nickname').textContent  = S.nickname;
  updateSharePortrait();

  const card = document.getElementById('share-card');
  card.style.background = `linear-gradient(135deg,#06091a 0%,${main.themeColor}22 55%,#0a1e3d 100%)`;
  card.style.borderColor = `${main.themeColor}66`;

  const norm   = normalizeScores(r.parameterScores);
  const params = [['VISION','ビジョン'],['ACTION','実行'],['EMPATHY','共感'],['ANALYSIS','分析'],['CREATIVE','創造'],['RISK','挑戦'],['TEAM','巻込'],['PERSIST','継続']];
  document.getElementById('share-params').innerHTML = params.map(([K,L]) =>
    `<div style="text-align:center"><div style="font-size:0.65rem;color:rgba(255,255,255,0.4);margin-bottom:2px">${L}</div><div style="font-size:0.85rem;font-weight:700">${r.parameterScores[K]}</div></div>`).join('');

  document.getElementById('share-strengths').innerHTML = main.strengths.map(s =>
    `<span style="font-size:0.72rem;padding:4px 10px;border-radius:50px;background:${main.themeColor}22;color:${main.themeColor};border:1px solid ${main.themeColor}44">${s}</span>`).join('');

  const myPageUrl = getMyPageUrl();
  const myPageLine = myPageUrl ? `\n\n私の診断結果はこちら\n${myPageUrl}` : '';
  const txt = `私の起業家タイプは「${main.name}」でした。\n${main.catchcopy}\n\nあなたはどのキャラになる？\n${getDiagnoseUrl()}${myPageLine}\n\n#FounderQuest #起業家RPG診断 #GEC`;
  document.getElementById('share-text-area').textContent = txt;
}

function copyShareText() {
  const txt = document.getElementById('share-text-area').textContent;
  const msg = document.getElementById('copy-msg');
  if (navigator.clipboard) {
    navigator.clipboard.writeText(txt).then(() => { msg.style.display='block'; setTimeout(()=>msg.style.display='none',2000); });
  } else {
    const el = document.createElement('textarea');
    el.value = txt;
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
    msg.style.display = 'block';
    setTimeout(() => msg.style.display = 'none', 2000);
  }
}

// ===== SNSシェア =====
// 誰でも診断を始められる入り口URL（常に存在する）
function getDiagnoseUrl() {
  return `${window.location.origin}${window.location.pathname.replace(/[^/]*$/, '')}quest.html`;
}

// 自分の診断結果の公開マイページURL（診断がまだ保存中/未確定なら空文字）
function getMyPageUrl() {
  const id = S.profileId || myProfileId;
  return id ? `${window.location.origin}${window.location.pathname.replace(/[^/]*$/, '')}profile.html?id=${encodeURIComponent(id)}` : '';
}

// LINE/FacebookのURLプレビュー用には、マイページがあればそちらを優先し、無ければ診断入り口URLを使う
function getPrimaryShareUrl() {
  return getMyPageUrl() || getDiagnoseUrl();
}

// 共有テキスト（share-text-area）に両方のURLを埋め込み済みのため、
// 各SNSのintentにURLを別パラメータで重ねて渡すと同じリンクが二重に入ってしまう。
// テキストだけを渡し、URLはテキスト内のリンクとして機能させる。
//
// X/LINE/Facebookのweb intentはいずれも画像添付をURL経由で受け付けないため、
// カード画像も一緒にシェアするには端末のネイティブ共有(navigator.share)経由で
function shareToX() {
  const text = document.getElementById('share-text-area').textContent;
  const url = `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`;
  window.open(url, '_blank', 'noopener');
}

function shareToLine() {
  // LINEのシェアエンドポイントはurlパラメータが必須のため、こちらだけは
  // 別パラメータでも渡す（本文内にも同じURLが入るが、LINE側の仕様上こちらが必要）。
  const text = document.getElementById('share-text-area').textContent;
  const url = `https://social-plugins.line.me/lineit/share?url=${encodeURIComponent(getPrimaryShareUrl())}&text=${encodeURIComponent(text)}`;
  window.open(url, '_blank', 'noopener');
}

function shareToFacebook() {
  const url = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(getPrimaryShareUrl())}`;
  window.open(url, '_blank', 'noopener');
}

// ===== 自己紹介カード画像 =====
function showImageMsg(text, color) {
  const msg = document.getElementById('image-msg');
  msg.textContent = text;
  msg.style.color = color;
  msg.style.display = 'block';
}

// 自己紹介カードのDOMをPNG画像化する。SNSシェア(shareWithImage)とダウンロード/
// ネイティブ共有(saveOrShareCardImage)の両方から共通で使う。
async function generateCardImageFile() {
  const r = S.result; if (!r) return null;
  const main = CHARACTERS[r.mainCharacter];
  const cardEl = document.getElementById('share-card');
  const canvas = await html2canvas(cardEl, { backgroundColor: '#06091a', scale: 2, useCORS: true });
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  const fileName = `founder-quest_${(S.nickname || main.name).replace(/[^\w\-぀-ヿ一-鿿]/g, '')}_${main.id}.png`;
  return new File([blob], fileName, { type: 'image/png' });
}

async function saveOrShareCardImage() {
  const r = S.result; if (!r) return;
  const main = CHARACTERS[r.mainCharacter];
  const btn  = document.getElementById('save-image-btn');
  const originalLabel = btn.textContent;

  btn.disabled = true;
  btn.textContent = '⏳ 生成中…';
  document.getElementById('image-msg').style.display = 'none';

  const scrollY = window.scrollY;
  try {
    const file = await generateCardImageFile();
    const fileName = file.name;
    const blob = file;

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: 'Founder Quest 診断結果',
          text: `私の起業家タイプは「${main.name}」でした！ #FounderQuest #GEC`
        });
        btn.textContent = originalLabel;
        btn.disabled = false;
        return;
      } catch (shareErr) {
        // ユーザーがシェアをキャンセルした場合はダウンロードにフォールバック
      }
    }

    const url = URL.createObjectURL(blob);
    const a   = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showImageMsg('✅ 画像を保存しました！', '#176b45');
  } catch (err) {
    console.error(err);
    showImageMsg('⚠️ 生成に失敗しました。再度お試しください。', '#b3261e');
  } finally {
    window.scrollTo(0, scrollY);
    btn.textContent = originalLabel;
    btn.disabled = false;
  }
}

// ===== マイルーム =====
async function renderRoom() {
  const r = S.result; if (!r) return;
  const main = CHARACTERS[r.mainCharacter];
  document.getElementById('room-nickname').textContent    = S.nickname;
  document.getElementById('room-char-emoji').textContent  = main.emoji;
  document.getElementById('room-char-name').textContent   = main.name;
  document.getElementById('room-char-type').textContent   = main.entrepreneurType;
  document.getElementById('room-title').textContent       = main.title;
  const idEl = document.getElementById('room-id');
  if (idEl) idEl.textContent = S.profileId ? `ID: ${S.profileId}` : '';

  const mypageBtn = document.getElementById('room-mypage-btn');
  if (mypageBtn) mypageBtn.style.opacity = S.profileId ? '1' : '0.5';

  await refreshApproval();
  // 承認待ちの間は、情報の入力欄を最初から開いておく
  if (currentUser && !approved && document.getElementById('room-status-editor').classList.contains('hidden')) toggleStatusEditor();

  const info = await fetchMyLevelInfo();
  const level = info ? info.level : 1;
  document.getElementById('room-level').textContent = `Lv.${level}`;

  // 承認はこちらが画面を開いていない間に入るため、前回見たLvより上がっていたら知らせる。
  // 取得失敗(info=null)時にLv.1で上書きしてしまわないよう、取得できたときだけ記録する。
  if (currentUser && info) {
    const key = `fq_last_seen_level_${currentUser.id}`;
    let last = 0;
    try { last = parseInt(localStorage.getItem(key) || '0', 10); } catch (e) {}
    if (last && level > last) showToast(`🎉 Lv.${level} にレベルアップ！`, '#fbbf24');
    try { localStorage.setItem(key, String(level)); } catch (e) {}
  }
  document.getElementById('room-quest-text').textContent = getQuestTextForLevel(level, r.mainCharacter);
  const progressEl = document.getElementById('room-quest-progress');
  if (info && info.pending_claim_id) {
    progressEl.textContent = `承認待ち：${info.pending_approvals_count}/${info.pending_approvals_required}人`;
  } else {
    progressEl.textContent = '';
  }
}

// 保存直後の非同期リンクが何らかの理由で漏れた場合に、手動で再度紐付けを試みる。
// currentUserの状態判定には頼らず、押された時点で必ずセッションを取り直してから
// 同一端末のdevice_id一致による自動紐付け(claimAnonymousHistory)を実行する。
async function retryLinkAccount() {
  const warning = document.getElementById('room-link-warning');
  const originalHtml = warning ? warning.innerHTML : '';
  if (warning) warning.innerHTML = '<span style="font-size:0.72rem;color:var(--sub)">確認中...</span>';
  try {
    if (supabaseClient) {
      const { data: { session } } = await supabaseClient.auth.getSession();
      currentUser = session ? session.user : null;
    }
    if (!currentUser) {
      if (warning) warning.innerHTML = '<span style="font-size:0.72rem;color:#b3261e">ログインされていません</span>';
      setTimeout(() => { if (warning) warning.innerHTML = originalHtml; }, 2500);
      return;
    }
    await claimAnonymousHistory();
    await resolveMyProfileId();
    let linked = !!myProfileId && myProfileId === S.profileId;
    let created = false;

    // それでも紐付け対象が見つからない場合、今表示中の診断結果を
    // アカウント紐付き済みの新規レコードとしてこの場で作成する。
    if (!linked && !myProfileId && S.result) {
      const newId = await saveResultToSupabase(S.result);
      if (newId) {
        S.profileId = newId;
        myProfileId = newId;
        saveState();
        linked = true;
        created = true;
      }
    } else if (linked) {
      S.profileId = myProfileId;
      saveState();
    }

    renderRoom();
    if (warning) warning.innerHTML = originalHtml;
    const msg = document.createElement('div');
    msg.style.cssText = `text-align:center;margin-top:8px;font-size:0.72rem;color:${linked ? '#176b45' : '#5b5b58'}`;
    msg.textContent = created ? '✅ アカウントに新しい診断を作成しました' : linked ? '✅ 紐付けを更新しました' : '紐付け対象の診断が見つかりませんでした';
    warning.after(msg);
    setTimeout(() => msg.remove(), 3500);
  } catch (e) {
    console.error('retryLinkAccount failed:', e);
    if (warning) warning.innerHTML = originalHtml;
  }
}

async function openMyPage() {
  // ログイン中はアカウント基準(myProfileId)を優先し、未ログイン時のみ
  // この端末で今取った診断(S.profileId)への「インスタントURL」にフォールバックする。
  let id = currentUser ? (myProfileId || S.profileId) : S.profileId;
  // 診断直後はSupabaseへの保存がまだ完了していないことがあるため、
  // IDが未確定なら少し待って再確認してから諦める。
  for (let i = 0; i < 5 && !id; i++) {
    await new Promise(r => setTimeout(r, 400));
    id = currentUser ? (myProfileId || S.profileId) : S.profileId;
  }
  if (!id) {
    alert('マイページの準備中です。少し待ってからもう一度お試しください。');
    return;
  }
  window.location.href = `profile.html?id=${encodeURIComponent(id)}`;
}

// 更新のお願いメールの受け取り設定。チェックON=受け取る(デフォルト)、OFF=停止。
async function loadReminderPref() {
  const cb = document.getElementById('room-reminder-checkbox');
  if (!cb || !supabaseClient) return;
  try {
    const { data, error } = await supabaseClient.rpc('get_my_reminder_opt_out');
    if (error) { console.error('get_my_reminder_opt_out error:', error); return; }
    cb.checked = !data;
  } catch (e) {
    console.error('loadReminderPref failed:', e);
  }
}

async function saveReminderPref(cb) {
  const msg = document.getElementById('room-reminder-msg');
  const wantsMail = cb.checked;
  msg.style.color = '#002c50';
  msg.textContent = '保存中...';
  try {
    const { error } = await supabaseClient.rpc('set_reminder_opt_out', { p_opt_out: !wantsMail });
    if (error) throw error;
    msg.style.color = '#176b45';
    msg.textContent = wantsMail ? '✅ お願いメールを受け取る設定にしました' : '✅ お願いメールを停止しました';
    setTimeout(() => { msg.textContent = ''; }, 2500);
  } catch (e) {
    console.error('saveReminderPref failed:', e);
    cb.checked = !wantsMail; // 保存できていないので表示を元に戻す
    msg.style.color = '#b3261e';
    msg.textContent = '⚠️ 設定を保存できませんでした';
  }
}

// ===== マイルームからの現状（Facebook・GLOBIS校舎/入学年・フェーズ・関心テーマ・スキル・目標・詳細プロフィール）更新 =====
let roomStatusState = { stage: null, interests: [], skills: '', goal: '', bio: '', facebookUrl: '', globisCampus: '', globisEnrollmentYear: '' };

async function toggleStatusEditor() {
  if (!currentUser) { alert('ログインすると現状を更新できます。'); return; }
  const editor = document.getElementById('room-status-editor');
  const willOpen = editor.classList.contains('hidden');
  editor.classList.toggle('hidden');
  if (!willOpen) return;

  loadReminderPref();
  const msg = document.getElementById('room-status-msg');
  msg.style.color = '#002c50';
  msg.textContent = '読み込み中...';
  try {
    const { data, error } = await supabaseClient.rpc('get_my_status');
    if (error) { console.error('get_my_status error:', error); msg.textContent = ''; return; }
    const row = Array.isArray(data) ? data[0] : data;
    const stage = row ? row.stage : null;
    const interests = (row && row.interests) ? row.interests : [];
    const skills = (row && row.skills) || '';
    const goal = (row && row.goal) || '';
    const bio = (row && row.bio) || '';
    const facebookUrl = (row && row.facebook_url) || '';
    const globisCampus = (row && row.globis_campus) || '';
    const globisEnrollmentYear = (row && row.globis_enrollment_year != null) ? row.globis_enrollment_year : '';
    roomStatusState = { stage, interests: interests.slice(), skills, goal, bio, facebookUrl, globisCampus, globisEnrollmentYear };
    document.querySelectorAll('#room-stage-options button').forEach(b => b.classList.toggle('selected', b.dataset.value === stage));
    document.querySelectorAll('#room-interest-chips button').forEach(b => b.classList.toggle('selected', interests.includes(b.dataset.value)));
    document.getElementById('room-facebook-input').value = facebookUrl;
    document.getElementById('room-globis-campus-input').value = globisCampus;
    document.getElementById('room-globis-year-input').value = globisEnrollmentYear;
    document.getElementById('room-skills-input').value = skills;
    document.getElementById('room-goal-input').value = goal;
    document.getElementById('room-bio-input').value = bio;
    msg.textContent = '';
  } catch (e) {
    console.error('toggleStatusEditor failed:', e);
    msg.textContent = '';
  }
}

function selectRoomStage(btn) {
  document.querySelectorAll('#room-stage-options button').forEach(b => b.classList.remove('selected'));
  btn.classList.add('selected');
  roomStatusState.stage = btn.dataset.value;
}

function toggleRoomInterest(btn) {
  const v = btn.dataset.value;
  if (btn.classList.contains('selected')) {
    btn.classList.remove('selected');
    roomStatusState.interests = roomStatusState.interests.filter(i => i !== v);
  } else {
    btn.classList.add('selected');
    roomStatusState.interests.push(v);
  }
}

async function saveStatusUpdate() {
  if (!currentUser) return;
  const msg = document.getElementById('room-status-msg');
  msg.style.color = '#002c50';
  msg.textContent = '保存中...';
  const facebookUrl = document.getElementById('room-facebook-input').value.trim();
  const skills = document.getElementById('room-skills-input').value.trim();
  const goal = document.getElementById('room-goal-input').value.trim();
  const bio = document.getElementById('room-bio-input').value.trim();
  const globisCampusVal = document.getElementById('room-globis-campus-input').value.trim();
  const globisYearVal = document.getElementById('room-globis-year-input').value.trim();
  try {
    const { error } = await supabaseClient.rpc('update_my_status', {
      p_stage: roomStatusState.stage,
      p_interests: roomStatusState.interests,
      p_skills: skills || null,
      p_goal: goal || null,
      p_bio: bio || null,
      p_facebook_url: facebookUrl || null,
      p_globis_campus: globisCampusVal || null,
      p_globis_enrollment_year: globisYearVal ? parseInt(globisYearVal, 10) : null
    });
    if (error) { console.error('update_my_status error:', error); msg.style.color = '#b3261e'; msg.textContent = '⚠️ 保存に失敗しました'; return; }
    S.stage = roomStatusState.stage;
    S.interests = roomStatusState.interests.slice();
    saveState();
    msg.style.color = '#176b45';
    msg.textContent = '✅ 更新しました';
    setTimeout(() => { msg.textContent = ''; }, 2500);
  } catch (e) {
    console.error('saveStatusUpdate failed:', e);
    msg.style.color = '#b3261e';
    msg.textContent = '⚠️ 保存に失敗しました';
  }
}

// ===== マイルームからの診断履歴表示 =====
async function toggleDiagnosisHistory() {
  if (!currentUser) { alert('ログインすると診断履歴を見られます。'); return; }
  const box = document.getElementById('room-history');
  const willOpen = box.classList.contains('hidden');
  box.classList.toggle('hidden');
  if (!willOpen) return;

  const listEl = document.getElementById('room-history-list');
  listEl.innerHTML = '<div style="font-size:0.82rem;color:var(--sub)">読み込み中...</div>';
  try {
    const { data, error } = await supabaseClient.rpc('get_my_diagnosis_history');
    if (error) { console.error('get_my_diagnosis_history error:', error); listEl.innerHTML = '<div style="font-size:0.82rem;color:#b3261e">読み込みに失敗しました</div>'; return; }
    if (!data || !data.length) { listEl.innerHTML = '<div style="font-size:0.82rem;color:var(--sub)">診断履歴がありません</div>'; return; }
    listEl.innerHTML = data.map(row => {
      const main = CHARACTERS[row.main_character];
      const dateStr = new Date(row.created_at).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short', day: 'numeric' });
      const isCurrent = row.id === myProfileId;
      return `<a href="profile.html?id=${encodeURIComponent(row.id)}" style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;background:var(--raised);text-decoration:none;color:#fff">
        <span style="font-size:1.4rem">${main ? main.emoji : '❓'}</span>
        <div style="flex:1">
          <div style="font-size:0.85rem;font-weight:700">${main ? main.name : row.main_character}${row.is_hybrid ? ' ✨' : ''}${isCurrent ? ' <span style="font-size:0.65rem;color:var(--accent)">（現在）</span>' : ''}</div>
          <div style="font-size:0.68rem;color:var(--sub)">${dateStr}</div>
        </div>
      </a>`;
    }).join('');
  } catch (e) {
    console.error('toggleDiagnosisHistory failed:', e);
    listEl.innerHTML = '<div style="font-size:0.82rem;color:#b3261e">読み込みに失敗しました</div>';
  }
}

function showCharMessage() {
  const r = S.result; if (!r) return;
  const main   = CHARACTERS[r.mainCharacter];
  const bubble = document.getElementById('room-message-bubble');
  document.getElementById('room-message-text').textContent = main.roomMessage;
  bubble.style.display = 'block';
  setTimeout(() => bubble.style.display = 'none', 3000);
}

// ===== リセット =====
function resetAndStart() {
  if (!confirm('診断結果がリセットされます。もう一度診断しますか？')) return;
  S = { nickname:'', stage:null, interests:[], currentQ:0, answers:[], result:null, characterImage:null, profileId:null };
  localStorage.removeItem('fq_state');
  document.getElementById('nickname-input').value = '';
  document.querySelectorAll('#stage-options button').forEach(b => b.classList.remove('selected'));
  document.querySelectorAll('.interest-chip').forEach(b => b.classList.remove('selected'));
  goTo('top');
}

// ===== 起動 =====
document.addEventListener('DOMContentLoaded', async () => {
  window.FQ_DEBUG = new URLSearchParams(location.search).get('debug') === '1';
  createParticles();
  loadState(); // この端末のローカル状態があれば先に読み込んでおく

  const openRoom = new URLSearchParams(location.search).get('openRoom') === '1';
  if (openRoom) history.replaceState(null, '', location.pathname);

  await initAuth();

  // members.html/profile.htmlのログインゲートから来た場合、元のページに戻す
  // （OAuthのredirectToは常に自ページ固定なので、行き先はsessionStorage経由）
  const pendingReturnUrl = sessionStorage.getItem('fq_return_url');
  if (pendingReturnUrl && currentUser) {
    sessionStorage.removeItem('fq_return_url');
    window.location.replace(pendingReturnUrl);
    return;
  }

  // ログイン中は「アカウントの最新診断」が正。この端末のローカル状態が
  // 別の診断（他端末で取った分と食い違う、または端末側だけ別の匿名診断が残っている）
  // を指している場合は矛盾が起きるため、ローカルを破棄してサーバー側で上書きする。
  // （next/openRoomの画面遷移がこのデータに依存するため、遷移判定より先に済ませる）
  if (currentUser && myProfileId && S.profileId !== myProfileId) {
    await loadMyResultFromServer();
  }

  let routedToRoom = false;
  const nextScreen = sessionStorage.getItem('fq_next_screen');
  if (nextScreen) sessionStorage.removeItem('fq_next_screen');

  if (nextScreen && currentUser) {
    // Googleログイン必須の画面へ、ログイン後のリダイレクトから戻ってきた場合
    goTo(nextScreen);
    routedToRoom = (nextScreen === 'room');
  } else if (openRoom) {
    // ローカルにすでに結果があればそのままマイルームへ。
    // ローカルに無く、ログイン中ならアカウントのデータを取得してから遷移する。
    if (S.result) {
      goTo('room');
      routedToRoom = true;
    } else if (currentUser) {
      await goToMyRoom();
      routedToRoom = true;
    }
  } else if (currentUser && S.result) {
    // ブックマーク等でトップに直接来た場合も、ログイン済み＆診断済みなら自動でマイルームへ
    goTo('room');
    routedToRoom = true;
  }

  if (S.result && !routedToRoom) {
    const main  = CHARACTERS[S.result.mainCharacter];
    const toast = document.createElement('div');
    toast.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:9999;display:flex;align-items:center;gap:8px;background:rgba(6,9,26,0.92);border:1px solid rgba(96,165,250,0.3);border-radius:50px;padding:6px 10px 6px 14px;box-shadow:0 4px 16px rgba(0,0,0,0.4);max-width:92vw;transition:opacity 0.4s ease;';
    toast.innerHTML = `
      <span style="font-size:0.78rem;color:rgba(255,255,255,0.75);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">前回の診断：${main ? main.name : ''}タイプ</span>
      <button onclick="goTo('reveal');this.parentElement.remove()" style="background:rgba(37,99,235,0.35);color:#fff;font-weight:700;border:none;border-radius:20px;padding:5px 12px;font-size:0.72rem;cursor:pointer;white-space:nowrap">見る</button>
      <button onclick="this.parentElement.remove()" style="background:none;border:none;color:rgba(255,255,255,0.4);font-size:0.95rem;cursor:pointer;padding:2px 4px;line-height:1">×</button>`;
    document.body.appendChild(toast);
  }

  const nicknameInput = document.getElementById('nickname-input');
  if (nicknameInput) {
    nicknameInput.addEventListener('input', function() {
      this.style.borderColor = this.value.trim() ? 'rgba(96,165,250,0.5)' : 'rgba(96,165,250,0.25)';
    });
  }
});
