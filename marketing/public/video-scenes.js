import {costLabel,acceptVideoCost} from './video-costs.js';
import {approvedExport} from './creative-check.js';
import {editionControls} from './creative-editions.js';
import { openVideoExports } from './video-exports.js';
import { mountPlanner } from './video-planner.js';
import { brandSettings, checkSections, paintBanned, selectText } from './banned-panel.js';
import { draftPhraseRules, sceneProblems } from './required-phrases.js';
import { confirmPhrases, paintPhrases } from './phrase-check.js';
const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
const emptyScene = () => ({
  imageId: '',
  text: '',
  script: '',
  duration: null,
  speechAt: 0,
  textAt: 0,
  textEnd: null,
  background: '#182d27',
});
const second = (n) => Number(n.toFixed(2)) + '초';
const states = { queued: '대기 중', running: '영상 제작 중', done: '완료', failed: '실패',cancelled:'취소' };

export async function renderSceneEditor(
  root,
  { api, workspace, workspaceId, mediaUrl, upload, downloadMedia, source },
) {
  const readonly = workspace?.role === 'client';
  root.innerHTML = `<div class="vs-workspace"><section class="vs-library">
    <h2>대본으로 영상 만들기</h2><label>저장한 편집본<select data-project></select></label>
    <div data-editions></div><button type="button" data-new>새 편집본</button></section>
    <div data-planner></div>
    <div class="banned-box" data-banned role="status" hidden></div>
    <div class="banned-box" data-phrases role="status" hidden></div>
    <div class="vs-editor"><section class="vs-controls"><label>영상 제목<input data-title maxlength="120"></label>
      <details data-script-panel><summary>대본에서 장면 나누기</summary>
        <label>전체 대본<textarea data-script rows="5" placeholder="빈 줄로 장면을 구분하세요."></textarea></label>
        <button type="button" data-split>대본을 장면으로 나누기</button></details>
      <label>AI 내레이션 음성<select data-voice></select></label><p data-tts></p>
      <h3>장면 타임라인</h3><div data-timeline class="vs-timeline"></div>
      <div class="vs-actions"><button data-add>장면 추가</button><button data-before>앞으로 이동</button><button data-after>뒤로 이동</button><button data-remove>장면 삭제</button></div>
      <div class="vs-preview" aria-label="선택한 장면 미리보기"><img alt="" hidden><span></span></div></section>
      <section class="vs-controls"><h3 data-scene-title></h3>
        <label>배경 이미지<select data-field="imageId"></select></label>
        <label>이미지 업로드<input type="file" data-image accept="image/jpeg,image/png,image/webp"></label>
        <label>기본 배경색<input type="color" data-field="background"></label>
        <label>화면 문구<textarea data-field="text" maxlength="200" rows="3"></textarea></label>
        <label>장면 내레이션 대본<textarea data-field="script" maxlength="600" rows="4"></textarea></label>
        <div class="vc-two"><label>장면 길이 (초)<input type="number" data-field="duration" min=".5" max="60" step=".01" placeholder="음성 길이에 맞춤"></label>
          <label>음성 시작 (초)<input type="number" data-field="speechAt" min="0" max="59" step=".01"></label>
          <label>문구 시작 (초)<input type="number" data-field="textAt" min="0" max="59" step=".01"></label>
          <label>문구 끝 (초)<input type="number" data-field="textEnd" min=".01" max="60" step=".01" placeholder="장면 끝"></label></div>
        <div class="vs-actions"><button data-save>편집본 저장</button><button data-render>세로 MP4 내보내기</button></div></section></div>
    <p data-status role="status"></p><section class="vs-results"><h2>내보낸 장면 영상</h2><div data-jobs></div></section></div>`;
  const find = (s) => root.querySelector(s),
    all = (s) => [...root.querySelectorAll(s)];
  let brand = readonly ? { terms: [], phrases: [] } : await brandSettings(api);
  let phraseRules = brand.phrases;
  const missingPhrases = () => sceneProblems(draft.scenes, phraseRules, draft.phraseLanguage);
  // Each warning line opens the scene and selects the text, as in Posteady's script review.
  function showBanned() {
    if (readonly) return;
    const at = (i, selector) => (match) => {
      if (i !== null) {
        index = i;
        edit();
      }
      selectText(find(selector), match);
    };
    const sections = [
      { label: '영상 제목', text: draft.title, jump: at(null, '[data-title]') },
      ...draft.scenes.flatMap((scene, i) => [
        { label: '장면 ' + (i + 1) + ' 화면 문구', text: scene.text, jump: at(i, '[data-field=text]') },
        { label: '장면 ' + (i + 1) + ' 내레이션', text: scene.script, jump: at(i, '[data-field=script]') },
      ]),
    ];
    paintBanned(
      find('[data-banned]'),
      checkSections(brand.terms, sections),
      '줄을 누르면 해당 장면으로 이동합니다. 금칙어가 있어도 저장과 내보내기는 막지 않습니다.',
    );
    paintPhrases(find('[data-phrases]'), missingPhrases(), (p) => {
      index = p.index;
      edit();
      find('[data-field=text]').focus();
    });
  }
  let data = { images: [], projects: [], jobs: [], voices: [] },
    draft,
    index = 0,
    dirty = false,
    timer,
    generation = 0;
  let requestId,
    renderRequest,
    busy = false;
  function reset() {
    draft = { title: '새 영상', voice: 'none', scenes: [emptyScene()] };
    phraseRules = brand.phrases;
    index = 0;
    dirty = false;
    requestId = crypto.randomUUID();
    renderRequest = crypto.randomUUID();
    find('[data-script]').value = '';
    find('[data-status]').textContent = '';
  }
  let costTimer,costVersion=0;
  function showCost(){
    clearTimeout(costTimer); const version=++costVersion;
    costTimer=setTimeout(async()=>{
      if(!root.isConnected||readonly)return;
      try{
        const q=await api('/api/videos/scenes/quote',{method:'POST',body:{projectId:draft.id||'',title:draft.title,voice:draft.voice,scenes:draft.scenes}});
        if(version===costVersion)find('[data-render]').textContent='세로 MP4 내보내기 · '+costLabel(q);
      }catch{if(version===costVersion)find('[data-render]').textContent='세로 MP4 내보내기 · 비용 확인';}
    },280);
  }
  function changed() {
    showCost();
    showBanned();
    dirty = true;
    renderRequest = crypto.randomUUID();
    find('[data-status]').textContent = '저장할 변경 사항이 있습니다.';
  }
  function paintPreview() {
    const scene = draft.scenes[index],
      preview = find('.vs-preview'),
      img = preview.querySelector('img');
    preview.style.background = scene.background;
    img.hidden = !scene.imageId;
    if (scene.imageId) {
      const url = mediaUrl(scene.imageId);
      if (img.getAttribute('src') !== url) img.src = url;
    } else img.removeAttribute('src');
    const text = preview.querySelector('span');
    text.textContent = scene.text;
    text.hidden = !scene.text;
  }
  function timeline() {
    let start = 0;
    const known = draft.scenes.every((s) => s.duration !== null);
    find('[data-timeline]').innerHTML = draft.scenes
      .map((s, i) => {
        const label =
          s.duration !== null
            ? known
              ? second(start) + '–' + second(start + s.duration)
              : second(s.duration)
            : '자동 길이';
        start += s.duration || 0;
        return (
          '<button type="button" data-select="' +
          i +
          '" aria-pressed="' +
          (i === index) +
          '"><b>' +
          (i + 1) +
          '장면</b> ' +
          escapeHtml(label) +
          '</button>'
        );
      })
      .join('');
    find('[data-before]').disabled = readonly || index === 0;
    find('[data-after]').disabled = readonly || index === draft.scenes.length - 1;
    find('[data-add]').disabled = readonly || draft.scenes.length >= 16;
    find('[data-remove]').disabled = readonly || draft.scenes.length < 2;
  }
  function edit() {
    showCost();
    showBanned();
    const editions=find('[data-editions]');editions.replaceChildren();
    editionControls(editions,{api,kind:'scenes',id:draft.id,readonly,save:async()=>{if(dirty)await save();return draft;},open:async(id)=>{await refresh();await open(id);},notify:m=>{find('[data-status]').textContent=m}});
    find('[data-project]').value = draft.id || '';
    find('[data-title]').value = draft.title;
    find('[data-voice]').value = draft.voice;
    find('[data-scene-title]').textContent = index + 1 + '번 장면';
    const scene = draft.scenes[index];
    const image = find('[data-field=imageId]');
    // Images from sources turned off in the brand rules can stay where they are but not be chosen.
    image.replaceChildren(
      new Option('기본 배경색', ''),
      ...data.images.map((i) => {
        const option = new Option(i.blocked ? i.name + ' (브랜드 규칙에서 끈 출처)' : i.name, i.id);
        option.disabled = i.blocked && i.id !== scene.imageId;
        return option;
      }),
    );
    if (scene.imageId && !data.images.some((i) => i.id === scene.imageId))
      image.add(new Option('삭제된 이미지', scene.imageId));
    for (const input of all('[data-field]')) input.value = scene[input.dataset.field] ?? '';
    timeline();
    paintPreview();
  }
  function history() {
    find('[data-project]').replaceChildren(
      new Option('편집본 선택', ''),
      ...data.projects.map((p) => new Option(p.title, p.id)),
    );
    find('[data-project]').value = draft.id || '';
    find('[data-jobs]').innerHTML = data.jobs.length
      ? data.jobs
          .map(
            (j) =>
              '<article class="vc-job"><div><strong>' +
              escapeHtml(j.title) +
              '</strong><small>버전 ' +
              j.version +
              ' · ' +
              states[j.status] +
              (j.status === 'running' ? ' ' + j.progress + '%' : '') +
              (j.duration ? ' · ' + second(j.duration) : '') +
              '</small>' +
              (j.timings?.length
                ? '<small>' +
                  j.timings
                    .map((s, i) => i + 1 + '장면 ' + second(s.start) + '–' + second(s.end))
                    .join(' / ') +
                  '</small>'
                : '') +
              (j.error ? '<p class="vc-error">' + escapeHtml(j.error) + '</p>' : '') +
              '</div><div>' +
              (j.resultId
                ? '<button data-download="' +
                  escapeHtml(j.id) +
                  '">장면 MP4 다운로드</button><button data-export="' +
                  escapeHtml(j.id) +
                  '">영상 내보내기</button>'
                : ['queued','running'].includes(j.status) && !readonly ? '<button data-cancel="'+escapeHtml(j.id)+'">렌더 취소</button>'
                : ['failed','cancelled'].includes(j.status) && !readonly
                  ? '<button data-retry="' +
                    escapeHtml(j.id) +
                    '">' +
                    (j.uncertain ? '음성 재합성 승인 후 다시 시도' : '영상 다시 만들기') +
                    '</button>'
                  : '') +
              '</div></article>',
          )
          .join('')
      : '내보낸 영상이 없습니다.';
  }
  async function refresh() {
    const current = ++generation;
    clearTimeout(timer);
    try {
      const value = await api('/api/videos/scenes');
      if (current !== generation || !root.isConnected) return;
      data = value;
      history();showCost();
      if (data.jobs.some((j) => ['queued', 'running'].includes(j.status)))
        timer = setTimeout(() => {
          if (root.isConnected) refresh();
        }, 1500);
    } catch (e) {
      find('[data-status]').textContent = e.message;
      if (root.isConnected && data.jobs.some((j) => ['queued', 'running'].includes(j.status)))
        timer = setTimeout(refresh, 4500);
    }
  }
  async function save() {
    const payload = {
      title: draft.title,
      voice: draft.voice,
      scenes: draft.scenes,
      phraseLanguage: draft.phraseLanguage,
      requestedPhrases: draft.requestedPhrases,
      version: draft.version,
      requestId,
    };
    draft = await api('/api/videos/scenes' + (draft.id ? '/' + draft.id : ''), {
      method: draft.id ? 'PUT' : 'POST',
      body: payload,
    });
    dirty = false;
    find('[data-status]').textContent = '편집본을 저장했습니다.';
    await refresh();
    edit();
  }
  async function act(fn) {
    if (busy) return;
    busy = true;
    const editor = find('.vs-editor');
    editor.inert = true;
    find('.vs-library').inert = true;
    try {
      await fn();
    } catch (e) {
      find('[data-status]').textContent = e.message;
    } finally {
      busy = false;
      editor.inert = false;
      find('.vs-library').inert = false;
    }
  }
  async function open(id) {
    [draft, brand] = await Promise.all([
      api('/api/videos/scenes/' + id),
      readonly ? brand : brandSettings(api),
    ]);
    phraseRules = draftPhraseRules(brand.phrases, draft.requestedPhrases);
    dirty = false;
    index = 0;
    requestId = crypto.randomUUID();
    renderRequest = crypto.randomUUID();
    find('[data-script]').value = '';
    edit();
  }
  const discard = () => !dirty || window.confirm('저장하지 않은 장면 편집을 닫을까요?');
  find('[data-project]').onchange = (event) => {
    const id = event.target.value;
    if (!id || !discard()) {
      event.target.value = draft.id || '';
      return;
    }
    act(() => open(id));
  };
  find('[data-new]').onclick = () => {
    if (discard()) {
      reset();
      edit();
    }
  };
  find('[data-title]').oninput = (e) => {
    draft.title = e.target.value;
    changed();
  };
  find('[data-voice]').onchange = (e) => {
    draft.voice = e.target.value;
    changed();
  };
  for (const input of all('[data-field]'))
    input.oninput = () => {
      const blank = ['speechAt', 'textAt'].includes(input.dataset.field) ? 0 : null;
      draft.scenes[index][input.dataset.field] =
        input.type === 'number' ? (input.value === '' ? blank : input.valueAsNumber) : input.value;
      changed();
      timeline();
      paintPreview();
    };
  find('[data-timeline]').onclick = (e) => {
    const button = e.target.closest('[data-select]');
    if (button) {
      index = Number(button.dataset.select);
      edit();
    }
  };
  find('[data-add]').onclick = () => {
    draft.scenes.splice(++index, 0, emptyScene());
    changed();
    edit();
  };
  find('[data-remove]').onclick = () => {
    draft.scenes.splice(index, 1);
    index = Math.min(index, draft.scenes.length - 1);
    changed();
    edit();
  };
  function move(delta) {
    const arr = draft.scenes;
    [arr[index], arr[index + delta]] = [arr[index + delta], arr[index]];
    index += delta;
    changed();
    edit();
  }
  find('[data-before]').onclick = () => move(-1);
  find('[data-after]').onclick = () => move(1);
  find('[data-split]').onclick = () => {
    const parts = find('[data-script]')
      .value.trim()
      .split(/\n\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (
      !parts.length ||
      parts.length > 16 ||
      parts.some((s) => s.length > 600) ||
      parts.join('').length > 4000
    ) {
      find('[data-status]').textContent =
        '대본을 1~16개 문단, 문단당 600자 이내와 전체 4,000자 이내로 입력하세요.';
      return;
    }
    if (
      draft.scenes.some((s) => s.imageId || s.text || s.script) &&
      !window.confirm('현재 장면을 입력한 대본으로 바꿀까요?')
    )
      return;
    draft.scenes = parts.map((script) => ({ ...emptyScene(), script, text: script.slice(0, 200) }));
    index = 0;
    changed();
    edit();
  };
  find('[data-image]').onchange = (e) =>
    act(async () => {
      const file = e.target.files[0];
      if (!file) return;
      if (file.size > 16 * 1024 * 1024) throw new Error('이미지는 16MiB까지 사용할 수 있습니다.');
      const hash = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
        (b) => b.toString(16).padStart(2, '0'),
      ).join('');
      const image = await upload(file, hash);
      await refresh();
      draft.scenes[index].imageId = image.id;
      changed();
      edit();
      e.target.value = '';
    });
  find('[data-save]').onclick = () => act(save);
  find('[data-render]').onclick = () =>
    act(async () => {
      // Asked before saving, confirming credits or queueing, as Posteady does before a render.
      if (!(await confirmPhrases(missingPhrases(), '그래도 렌더'))) return;
      if (!draft.id || dirty) await save();
      const maxCredits=await acceptVideoCost(api,'/api/videos/scenes/quote',{projectId:draft.id});
      if(maxCredits===null)return;
      await api('/api/videos/scenes/' + draft.id + '/render', {
        method: 'POST',
        body: { version: draft.version, requestId: renderRequest,maxCredits },
      });
      find('[data-status]').textContent = '영상 제작 대기열에 추가했습니다.';
      await refresh();
    });
  find('[data-jobs]').onclick = (e) =>
    act(async () => {
      const b = e.target.closest('button');
      if (!b) return;
      const job = data.jobs.find(
        (j) => j.id === (b.dataset.cancel || b.dataset.retry || b.dataset.download || b.dataset.export),
      );
      if (!job) return;
      if(b.dataset.cancel){await api('/api/videos/scenes/'+job.id+'/cancel',{method:'POST'});await refresh();return;}
      if (b.dataset.export) return openVideoExports(root, workspaceId, job,{api,workspace});
      if (b.dataset.download) {await approvedExport(api,'video',job.resultId);return downloadMedia(job.resultId, job.title + '.mp4');}
      const maxCredits=await acceptVideoCost(api,'/api/videos/jobs/'+job.id+'/quote');
      if(maxCredits===null)return;
      await api('/api/videos/scenes/jobs/' + job.id + '/retry', {
        method: 'POST',
        body: { allowNewSpeech: Boolean(job.uncertain),maxCredits },
      });
      await refresh();
    });
  reset();
  await refresh();
  find('[data-voice]').replaceChildren(
    new Option('내레이션 없음', 'none'),
    ...data.voices.map((v) => new Option(v[0].toUpperCase() + v.slice(1), v)),
  );
  find('[data-tts]').textContent = data.canNarrate
    ? '내보낼 때 선택한 AI 음성이 대본을 읽습니다. 같은 대본과 음성은 워크스페이스에 저장한 합성 결과를 재사용합니다.'
    : '음성 서비스 설정 후 AI 내레이션을 사용할 수 있습니다. 무음 영상은 바로 만들 수 있습니다.';
  if (!readonly) {
    const [posts, media] = await Promise.all([
      api('/api/posts').catch(() => []),
      api('/api/media').catch(() => []),
    ]);
    mountPlanner(find('[data-planner]'), {
      api,
      source,
      canNarrate: data.canNarrate,
      managed: data.managedCredits,
      posts: posts.filter((p) => p.status !== 'template'),
      media: media.filter((m) => /^(application\/pdf|text\/|image\/(png|jpeg|webp))/.test(m.mime)),
      status: (message) => (find('[data-status]').textContent = message),
      run: act,
      discard: () => !dirty || window.confirm('저장하지 않은 장면 편집을 닫고 AI 대본을 새 편집본으로 열까요?'),
      // A plan opens as a new edit so its narration is billed as a first script, not as scene edits.
      async apply(plan) {
        brand = await brandSettings(api);
        const voice = draft.voice !== 'none' ? draft.voice : data.voices[0];
        reset();
        draft = {
          title: plan.title,
          voice: plan.narration ? voice : 'none',
          scenes: plan.scenes,
          phraseLanguage: plan.phraseLanguage,
          requestedPhrases: plan.requestedPhrases,
        };
        phraseRules = draftPhraseRules(brand.phrases, [...(plan.requestedPhrases ?? []), ...(plan.unplacedPhrases ?? [])]);
        changed();
        edit();
        // Banned expressions in the plan appear in the shared warning above the editor.
        find('[data-status]').textContent =
          plan.scenes.length + '개 장면으로 대본을 만들었습니다. 문장·순서·사진을 고친 뒤 편집본을 저장하세요.';
      },
    });
  }
  // Handed-off material also stays available for a manual split without AI.
  if (source) {
    find('[data-script]').value = source;
    find('[data-script-panel]').open = readonly;
  }
  if (readonly) {
    find('[data-new]').hidden = true;
    for (const el of all(
      '.vs-editor input,.vs-editor textarea,.vs-editor select,.vs-editor button:not([data-select])',
    ))
      el.disabled = true;
    if (data.projects.length) await open(data.projects[0].id);
  }
  edit();
}
