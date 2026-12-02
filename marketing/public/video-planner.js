import { ctaLimit, phrasePlaces, planLanguages, planTypes } from './video-plan-options.js';

const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
const options = (entries) =>
  entries.map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`).join('');

// Posteady's reels flow: material → language and topic → type, narration, CTA, phrases → script review.
export function mountPlanner(root, { api, source, canNarrate, managed, posts, media, run, apply, discard, status }) {
  root.innerHTML = `<details class="vs-plan" data-plan-panel><summary>AI로 대본 기획</summary>
    <div class="vp-grid">
      <section class="vp-step"><h3>1. 소재</h3>
        <div class="vc-modes" role="group" aria-label="소재 입력 방식">
          <button type="button" data-kind="material" aria-pressed="true">소재·링크·파일·게시물</button>
          <button type="button" data-kind="prompt" aria-pressed="false">프롬프트</button></div>
        <label><span data-source-label>소재</span><textarea data-plan-source rows="6" maxlength="20000"></textarea></label>
        <div class="vp-import" data-import>
          <label>웹 문서 링크<input type="url" data-plan-url placeholder="https://"></label>
          <label>라이브러리 문서·사진<select data-plan-file><option value="">파일 선택</option>${options(media.map((m) => [m.id, m.name]))}</select></label>
          <button type="button" data-plan-load>원문 불러오기</button>
          <label>내 게시물<select data-plan-post><option value="">게시물 선택</option>${options(posts.map((p) => [p.id, p.title || p.text.slice(0, 40) || '제목 없음']))}</select></label>
        </div></section>
      <section class="vp-step"><h3>2. 언어와 주제</h3>
        <label>영상 언어<select data-plan-language>${options(planLanguages.map((l) => [l, l]))}</select></label>
        <fieldset data-topic-modes><legend>주제</legend>
          <label class="vc-check"><input type="radio" name="vp-topic" value="pick"> 여러 주제 중에서 직접 고르기</label>
          <label class="vc-check"><input type="radio" name="vp-topic" value="auto" checked> AI가 주제 하나 고르기</label>
          <label class="vc-check"><input type="radio" name="vp-topic" value="full"> 전체 내용 활용</label></fieldset>
        <button type="button" data-plan-topics hidden>주제 후보 찾기${managed ? ' · 10크레딧' : ''}</button>
        <div data-plan-candidates role="radiogroup" aria-label="주제 후보"></div>
        <p data-prompt-note hidden>프롬프트는 주제를 고르지 않고 언어만 정하면 됩니다.</p></section>
      <section class="vp-step"><h3>3. 영상 설정</h3>
        <label>유형<select data-plan-type>${options(Object.entries(planTypes).map(([k, [label]]) => [k, label]))}</select></label>
        <fieldset><legend>내레이션</legend>
          <label class="vc-check"><input type="radio" name="vp-voice" value="on" ${canNarrate ? 'checked' : 'disabled'}> 넣기 · AI 목소리가 대본을 읽습니다</label>
          <label class="vc-check"><input type="radio" name="vp-voice" value="off" ${canNarrate ? '' : 'checked'}> 안 넣기 · 장면마다 화면 글자로 보여 줍니다</label>
          ${canNarrate ? '' : '<small>음성 서비스를 설정하면 내레이션을 넣을 수 있습니다.</small>'}</fieldset>
        <label class="vc-check"><input type="checkbox" data-plan-cta checked> 마무리 CTA</label>
        <label>CTA 문구<input data-plan-cta-text maxlength="32" placeholder="비우면 유형에 맞게 마무리합니다"><small data-cta-limit>한국어 32자</small></label>
        <fieldset><legend>이번 영상 필수 문구</legend>
          ${[0, 1, 2]
            .map(
              (i) =>
                `<div class="vc-two"><label>문구 ${i + 1}<input data-phrase="${i}" maxlength="60"></label><label>위치<select data-phrase-at="${i}">${options(Object.entries(phrasePlaces))}</select></label></div>`,
            )
            .join('')}</fieldset>
        <label>영상 제목<input data-plan-title maxlength="120" placeholder="비우면 AI가 씁니다"></label>
        <button type="button" data-plan-start>기획 시작${managed ? ' · 10크레딧' : ''}</button></section>
    </div></details>`;
  const find = (s) => root.querySelector(s),
    all = (s) => [...root.querySelectorAll(s)];
  let kind = 'material',
    topics = [],
    topicKey = '',
    topicRequest = '',
    planKey = '',
    planRequest = '';
  // A failed request keeps its ID while the inputs stay the same, so retrying it is not charged twice.
  // A finished request clears the key, so asking again with the same inputs gets a new result.
  const requestFor = (body, key, id) => {
    const next = JSON.stringify(body);
    return next === key ? [key, id] : [next, crypto.randomUUID()];
  };
  const input = () => ({
    kind,
    source: find('[data-plan-source]').value.trim(),
    language: find('[data-plan-language]').value,
  });
  const topicMode = () => root.querySelector('[name=vp-topic]:checked').value;
  function paint() {
    for (const b of all('[data-kind]')) b.setAttribute('aria-pressed', String(b.dataset.kind === kind));
    find('[data-source-label]').textContent = kind === 'prompt' ? '요청' : '소재';
    find('[data-plan-source]').placeholder =
      kind === 'prompt'
        ? '주제 한 줄도 되고, 요청과 특징·가격을 함께 적어도 됩니다. 적지 않은 수치는 지어내지 않습니다.'
        : '기사, 메모, 게시물 원문을 붙여 넣거나 링크·파일에서 불러오세요.';
    find('[data-import]').hidden = kind === 'prompt';
    find('[data-topic-modes]').hidden = kind === 'prompt';
    find('[data-prompt-note]').hidden = kind !== 'prompt';
    find('[data-plan-topics]').hidden = kind === 'prompt' || topicMode() !== 'pick';
    find('[data-plan-candidates]').hidden = kind === 'prompt' || topicMode() !== 'pick';
    const limit = ctaLimit(find('[data-plan-language]').value);
    find('[data-plan-cta-text]').maxLength = limit;
    find('[data-plan-cta-text]').disabled = !find('[data-plan-cta]').checked;
    find('[data-cta-limit]').textContent = find('[data-plan-language]').value + ' ' + limit + '자';
  }
  function showTopics() {
    find('[data-plan-candidates]').innerHTML = topics
      .map(
        (t, i) =>
          `<label class="vc-check vp-topic"><input type="radio" name="vp-candidate" value="${i}"${i ? '' : ' checked'}><span><b>${escapeHtml(t.title)}</b>${t.summary ? '<small>' + escapeHtml(t.summary) + '</small>' : ''}</span></label>`,
      )
      .join('');
  }
  const clearTopics = () => {
    topics = [];
    showTopics();
  };
  for (const b of all('[data-kind]'))
    b.onclick = () => {
      kind = b.dataset.kind;
      clearTopics();
      paint();
    };
  for (const r of all('[name=vp-topic]')) r.onchange = paint;
  find('[data-plan-language]').onchange = () => {
    clearTopics();
    paint();
  };
  find('[data-plan-source]').oninput = clearTopics;
  find('[data-plan-cta]').onchange = paint;
  find('[data-plan-url]').oninput = (e) => {
    if (e.target.value) find('[data-plan-file]').value = '';
  };
  find('[data-plan-file]').onchange = (e) => {
    if (e.target.value) find('[data-plan-url]').value = '';
  };
  const setSource = (text, note) => {
    const value = text.slice(0, 20000);
    find('[data-plan-source]').value = value;
    clearTopics();
    status(text.length > 20000 ? note + ' 앞 20,000자만 사용합니다.' : note);
  };
  find('[data-plan-load]').onclick = () =>
    run(async () => {
      const url = find('[data-plan-url]').value.trim(),
        mediaId = find('[data-plan-file]').value;
      if (!url && !mediaId) throw new Error('링크를 입력하거나 라이브러리 파일을 선택하세요.');
      if (/^https?:\/\/(?:[\w-]+\.)?(?:youtube\.com|youtu\.be)\//iu.test(url))
        throw new Error('YouTube 자막은 아직 가져올 수 없습니다. 자막이나 대본을 소재 칸에 붙여 넣으세요.');
      const result = await api('/api/sources/extract', { method: 'POST', body: url ? { url } : { mediaId } });
      setSource(result.text, (result.title || '원문') + '을 불러왔습니다.');
    });
  find('[data-plan-post]').onchange = (e) => {
    const post = posts.find((p) => p.id === e.target.value);
    if (!post) return;
    const text = post.text || post.targets.map((t) => t.text).find(Boolean) || '';
    if (!text.trim()) return status('선택한 게시물에 본문이 없습니다.');
    setSource(text, '게시물 본문을 불러왔습니다.');
  };
  find('[data-plan-topics]').onclick = () =>
    run(async () => {
      const body = input();
      if (!body.source) throw new Error('소재를 먼저 넣으세요.');
      [topicKey, topicRequest] = requestFor(body, topicKey, topicRequest);
      const result = await api('/api/videos/scenes/topics', { method: 'POST', body: { ...body, requestId: topicRequest } });
      topicKey = '';
      topics = result.topics;
      showTopics();
      status(
        topics.length >= 2
          ? '주제 후보 ' + topics.length + '개를 찾았습니다. 하나를 고르세요.'
          : topics.length
            ? '주제 후보를 하나만 찾아 크레딧을 차감하지 않았습니다. 이 주제로 만들거나 다른 방식을 고르세요.'
            : '고를 만한 주제 후보를 찾지 못해 크레딧을 차감하지 않았습니다. AI가 주제 하나 고르기나 전체 내용 활용을 선택하세요.',
      );
    });
  find('[data-plan-start]').onclick = () =>
    run(async () => {
      const base = input();
      if (!base.source) throw new Error(kind === 'prompt' ? '요청을 먼저 입력하세요.' : '소재를 먼저 넣으세요.');
      const mode = kind === 'prompt' ? 'prompt' : topicMode();
      const chosen = topics[Number(root.querySelector('[name=vp-candidate]:checked')?.value)];
      if (mode === 'pick' && !chosen) throw new Error('주제 후보 찾기를 누른 뒤 주제를 하나 고르세요.');
      const cta = find('[data-plan-cta]').checked;
      const body = {
        ...base,
        topicMode: mode,
        ...(mode === 'pick' && { topic: chosen.title + (chosen.summary ? ' — ' + chosen.summary : '') }),
        type: find('[data-plan-type]').value,
        narration: root.querySelector('[name=vp-voice]:checked').value === 'on',
        cta: { enabled: cta, text: cta ? find('[data-plan-cta-text]').value.trim() : '' },
        required: [0, 1, 2]
          .map((i) => ({ text: find(`[data-phrase="${i}"]`).value.trim(), at: find(`[data-phrase-at="${i}"]`).value }))
          .filter((p) => p.text),
        title: find('[data-plan-title]').value.trim(),
      };
      if (body.topic?.length > 200) body.topic = body.topic.slice(0, 200);
      // Ask before the request, because a plan uses credits.
      if (!discard()) return;
      [planKey, planRequest] = requestFor(body, planKey, planRequest);
      const plan = await api('/api/videos/scenes/plan', { method: 'POST', body: { ...body, requestId: planRequest } });
      planKey = '';
      await apply(plan);
    });
  if (source) {
    find('[data-plan-source]').value = source.slice(0, 20000);
    find('[data-plan-panel]').open = true;
  }
  paint();
}
