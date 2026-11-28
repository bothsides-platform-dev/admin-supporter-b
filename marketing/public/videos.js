import {costLabel,acceptVideoCost} from './video-costs.js';
import {approvedExport} from './creative-check.js';
import { openVideoExports } from './video-exports.js';
import { bannedTerms, paintBanned, selectText } from './banned-panel.js';
const labels = { queued: '대기 중', running: '렌더링 중', done: '완료', failed: '실패',cancelled:'취소' };
const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
const clock = (seconds) => {
  const minutes = Math.floor(seconds / 60);
  return minutes + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
};

export async function renderVideos(root, ctx) {
  const { api, notify, upload, downloadMedia, workspace } = ctx;
  root.innerHTML = `<section class="video-studio">
    <h1>숏폼 편집</h1>
    <div class="vc-modes" aria-label="영상 제작 방식">
      <button type="button" data-mode="clips" aria-pressed="true">롱폼에서 클립 만들기</button>
      <button type="button" data-mode="scenes" aria-pressed="false">대본으로 영상 만들기</button>
    </div><div data-clip-view>
    <p>직접 구간을 고르거나 자막에서 AI가 찾은 하이라이트를 편집해 MP4로 저장하세요.</p>
    <form class="vc-editor">
      <section class="vc-original"><h2>원본 영상</h2>
        <label>미디어 라이브러리<select name="source" required><option value="">원본 영상 선택</option></select></label>
        <label class="vc-file">영상 업로드<input name="upload" type="file" accept="video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.m4v,.webm,.mov,.mkv"></label>
        <a href="#imports">Google Drive에서 원본 가져오기</a>
        <video hidden controls playsinline preload="metadata" aria-label="원본 영상 미리보기"></video>
        <p data-source-status role="status">최대 3시간·10GB의 MP4, MOV, WebM, MKV 영상을 사용할 수 있습니다.</p>
        <div class="vc-discovery"><h2>AI 하이라이트</h2>
          <label>SRT 또는 VTT 파일<input type="file" name="subtitles" accept=".srt,.vtt"></label>
          <p data-transcription></p>
          <div class="vc-two">
            <label>후보 개수<input name="candidateCount" type="number" min="1" max="8" value="5"></label>
            <label>후보 최대 길이 (초)<input name="maxLength" type="number" min="20" max="180" value="90"></label>
          </div>
          <button type="button" data-analyze>하이라이트 찾기</button>
          <p data-analysis-message role="status"></p><div data-candidates></div>
        </div>
      </section>
      <section class="vc-options"><h2>클립 설정</h2>
        <label>클립 언어판<select name="language"><option value="und">원본</option><option value="ko">한국어</option><option value="en">영어</option><option value="ja">일본어</option><option value="zh-Hans">중국어 간체</option><option value="es">스페인어</option></select></label><label>클립 이름<input name="title" required maxlength="120" placeholder="예: 인터뷰 첫 질문"></label>
        <div class="vc-two">
          <div><label>시작 (초)<input name="start" type="number" value="0" min="0" max="10800" step="0.001" required></label><button type="button" data-time="start" disabled>현재 위치를 시작으로</button></div>
          <div><label>끝 (초)<input name="end" type="number" value="30" min="0.1" max="10800" step="0.001" required></label><button type="button" data-time="end" disabled>현재 위치를 끝으로</button></div>
        </div>
        <div class="vc-two">
          <label>화면 비율<select name="aspect"><option>9:16</option><option>1:1</option><option>4:5</option><option>16:9</option></select></label>
          <label>화면 맞춤<select name="fit"><option value="cover">가운데 잘라 채우기</option><option value="contain">전체 표시 · 검정 여백</option></select></label>
        </div>
        <details><summary>자막 추가</summary>
          <label class="vc-check" hidden data-analysis-captions><input type="checkbox" name="useAnalysisCaptions" checked>선택한 후보의 원본 자막 포함</label>
          <label>자막 시간 기준<select name="subtitleTime"><option value="source">원본 영상 시작</option><option value="clip">클립 시작</option></select></label>
          <p>클립 구간의 자막을 MP4 자막 트랙에 넣습니다. 플레이어에서 자막을 켤 수 있습니다.</p>
        </details>
        <label class="vc-check"><input type="checkbox" name="removeSilence">무음 구간 제거</label>
        <p>0.55초 이상 이어지는 조용한 구간을 잘라냅니다. 영상과 자막도 함께 당겨집니다.</p>
        <div class="banned-box" data-banned role="status" hidden></div>
        <p data-length>최대 3분까지 내보낼 수 있습니다.</p>
        <button type="submit" class="vc-primary">MP4 만들기</button>
        <p data-message role="status"></p>
      </section>
    </form>
    <section class="vc-history"><h2>내보낸 클립</h2><div data-jobs></div></section></div>
    <section data-scene-view hidden></section>
  </section>`;
  const view = root.querySelector('.video-studio');
  const find = (selector) => view.querySelector(selector);
  let sceneReady;
  async function mode(value) {
    find('[data-clip-view]').hidden = value !== 'clips';
    find('[data-scene-view]').hidden = value !== 'scenes';
    for (const b of view.querySelectorAll('[data-mode]'))
      b.setAttribute('aria-pressed', String(value === b.dataset.mode));
    if (value === 'scenes')
      await (sceneReady ||= import('./video-scenes.js')
        .then((m) => m.renderSceneEditor(find('[data-scene-view]'), ctx))
        .catch((e) => {
          sceneReady = null;
          find('[data-scene-view]').textContent = e.message;
        }));
  }
  for (const b of view.querySelectorAll('[data-mode]')) b.onclick = () => mode(b.dataset.mode);
  const form = find('form'),
    fields = form.elements,
    video = find('video');
  const message = find('[data-message]'),
    sourceStatus = find('[data-source-status]');
  let sources = [],
    clips = [],
    analyses = [],
    appliedAnalysis = '',
    analysisRequest = crypto.randomUUID(),
    timer,
    requestId = crypto.randomUUID(),
    busy = false;
  // The clip name and the subtitles inside the chosen window are checked as the clip changes.
  const terms = workspace?.role === 'client' ? [] : await bannedTerms(api);
  let checkTimer,
    checkVersion = 0;
  function checkClip() {
    clearTimeout(checkTimer);
    const version = ++checkVersion;
    if (!terms.length) return;
    checkTimer = setTimeout(async () => {
      const file = fields.subtitles.files[0];
      try {
        const result = await api('/api/videos/clip-check', {
          method: 'POST',
          body: {
            title: fields.title.value,
            start: fields.start.valueAsNumber,
            end: fields.end.valueAsNumber,
            subtitleTime: fields.subtitleTime.value,
            subtitles: !appliedAnalysis && file && file.size <= 200000 ? await file.text() : '',
            analysisId: appliedAnalysis && fields.useAnalysisCaptions.checked ? appliedAnalysis : undefined,
          },
        });
        if (version !== checkVersion || !root.isConnected) return;
        paintBanned(
          find('[data-banned]'),
          {
            total: result.total,
            items: result.items.map((item) => ({
              ...item,
              jump:
                item.at === null
                  ? () => selectText(fields.title, item)
                  : () => {
                      if (video.readyState) video.currentTime = fields.start.valueAsNumber + item.at;
                      video.focus();
                    },
            })),
          },
          '자막 줄을 누르면 미리보기가 그 위치로 이동합니다. 금칙어가 있어도 클립은 만들 수 있습니다.',
        );
      } catch {
        // Invalid subtitles are reported when the clip is submitted.
      }
    }, 300);
  }
  form.addEventListener('input', checkClip);
  form.addEventListener('change', checkClip);
  if (workspace?.role === 'client') {
    fields.upload.closest('label').hidden = true;
    find('.vc-options').hidden = true;
    find('.vc-discovery').hidden = true;
  }

  function changeSource() {
    appliedAnalysis = '';
    analysisRequest = crypto.randomUUID();
    fields.subtitles.value = '';
    fields.useAnalysisCaptions.checked = true;
    find('[data-analysis-captions]').hidden = true;
    find('[data-analysis-message]').textContent = '';
    renderCandidates();
    video.pause();
    for (const button of view.querySelectorAll('[data-time]')) button.disabled = true;
    video.hidden = !fields.source.value;
    if (!fields.source.value) {
      video.removeAttribute('src');
      video.load();
      sourceStatus.textContent = '원본 영상을 선택하거나 최대 3시간·10GB 영상을 업로드하세요.';
      return;
    }
    const source = sources.find((item) => item.id === fields.source.value);
    if (!source) return;
    fields.title.value = source.name.replace(/\.[^.]+$/, '').slice(0, 112) + ' 클립';
    fields.start.value = '0';
    fields.end.value = '30';
    fields.start.max = fields.end.max = '10800';
    sourceStatus.textContent = '원본 영상의 길이를 확인하는 중입니다.';
    video.src = source.previewUrl;
    requestId = crypto.randomUUID();
    durationText();
  }
  let managedCredits=false;
  function durationText() {
    const length=fields.end.valueAsNumber-fields.start.valueAsNumber;
    find('[type="submit"]').textContent='MP4 만들기 · '+(managedCredits?(fields.removeSilence.checked?'최대 ':'')+(length>90?10:5)+'크레딧':'로컬 · 차감 없음');
    find('[data-analyze]').textContent='하이라이트 찾기 · '+(managedCredits?(Number.isFinite(video.duration)?10+Math.max(1,Math.ceil((video.duration-1/30)/60))+'크레딧':'10 + 분당 1크레딧'):'로컬 · 차감 없음');
    const duration = fields.end.valueAsNumber - fields.start.valueAsNumber;
    find('[data-length]').textContent =
      !Number.isFinite(duration) || duration < 0.1 || duration > 180
        ? '0.1초~180초 길이의 구간을 선택하세요.'
        : '선택한 구간 ' + Number(duration.toFixed(3)) + '초 · 최대 3분';
  }
  function renderHistory() {
    if (!clips.length) {
      find('[data-jobs]').textContent = '아직 내보낸 클립이 없습니다.';
      return;
    }
    find('[data-jobs]').innerHTML = clips
      .map((clip) => {
        const status = labels[clip.status] ?? clip.status;
        let action = '';
        if (clip.resultId)
          action = `<button type="button" data-download="${escapeHtml(clip.id)}">MP4 다운로드</button><button type="button" data-export="${escapeHtml(clip.id)}">영상 내보내기</button>`;
        else if (['queued','running'].includes(clip.status) && workspace?.role!=='client') action='<button type="button" data-cancel="'+escapeHtml(clip.id)+'">렌더 취소</button>';
        else if (['failed','cancelled'].includes(clip.status) && workspace?.role !== 'client')
          action = `<button type="button" data-retry="${escapeHtml(clip.id)}">다시 렌더</button>`;
        else if (clip.status === 'done') action = '<small>라이브러리에서 삭제됨</small>';
        return `<article class="vc-job"><div><strong>${escapeHtml(clip.title)}</strong>
        <small>${escapeHtml(clip.sourceName)} · ${clock(clip.start)}–${clock(clip.end)} · ${escapeHtml(clip.aspect)}</small>
        ${clip.removeSilence && clip.outputDuration != null ? '<small>무음 제거 후 ' + Number(clip.outputDuration.toFixed(2)) + '초</small>' : ''}
        ${clip.error ? '<span class="vc-error">' + escapeHtml(clip.error) + '</span>' : ''}</div>
        <div><span>${escapeHtml(status)}${clip.status === 'running' ? ' ' + Number(clip.progress) + '%' : ''}</span>${action}</div></article>`;
      })
      .join('');
  }
  function renderCandidates() {
    const results = analyses.filter((a) => a.sourceId === fields.source.value);
    const kinds = { file: '업로드 자막', embedded: '영상 자막', transcribed: '음성 전사' };
    find('[data-candidates]').innerHTML = results
      .map((a) => {
        if (a.status === 'done')
          return (
            '<section><strong>' +
            escapeHtml(kinds[a.transcriptSource] || '자막') +
            ' · 후보 ' +
            a.candidates.length +
            '개</strong>' +
            a.candidates
              .map(
                (c, i) =>
                  '<article><b>' +
                  escapeHtml(c.title) +
                  '</b><small>' +
                  clock(c.start) +
                  '–' +
                  clock(c.end) +
                  ' · 적합도 ' +
                  c.score +
                  '점</small><p>' +
                  escapeHtml(c.reason) +
                  '</p><button type="button" data-analysis="' +
                  escapeHtml(a.id) +
                  '" data-index="' +
                  i +
                  '">이 구간 편집</button></article>',
              )
              .join('') +
            '</section>'
          );
        if (['failed','cancelled'].includes(a.status))
          return (
            '<p>' +
            escapeHtml(a.error) +
            '</p><button type="button" data-analysis-retry="' +
            escapeHtml(a.id) +
            '">분석 다시 시도</button>'
          );
        return (
          '<p>' +
          (a.status === 'queued' ? '분석 대기 중' : '자막 분석 중 · ' + a.progress + '%') +
          '</p>'+ (workspace?.role!=='client'?'<button type="button" data-cancel-analysis="'+escapeHtml(a.id)+'">분석 취소</button>':'')
        );
      })
      .join('');
  }
  const pending = () =>
    [...clips, ...analyses].some((c) => c.status === 'queued' || c.status === 'running');
  let generation = 0;
  async function refresh(selectedSource) {
    const version = ++generation;
    clearTimeout(timer);
    try {
      const data = await api('/api/videos');
      if (version !== generation || !root.contains(view)) return;
      const previous = fields.source.value;
      sources = data.sources;
      clips = data.clips;
      analyses = data.analyses || [];managedCredits=data.managedCredits;durationText();
      find('[data-analyze]').disabled = !data.canAnalyze;
      find('[data-transcription]').textContent = !data.canAnalyze
        ? 'AI 모델을 설정하면 하이라이트를 찾을 수 있습니다. 자막 파일은 수동 클립에도 사용할 수 있습니다.'
        : data.canTranscribe
          ? '원본 시간 기준의 파일 자막이나 영상 내장 자막을 먼저 사용합니다. 없으면 음성을 설정된 전사 서비스로 보냅니다.'
          : '원본 시간 기준의 파일 자막 또는 영상 내장 텍스트 자막을 사용합니다.';
      fields.source.replaceChildren(
        new Option('원본 영상 선택', ''),
        ...sources.map((s) => new Option(s.name, s.id)),
      );
      fields.source.value = selectedSource ?? previous;
      if (fields.source.value !== previous) changeSource();
      renderHistory();
      renderCandidates();
      if (pending()) {
        timer = setTimeout(() => {
          if (view.isConnected) refresh();
        }, 1700);
      }
    } catch (error) {
      if (!root.contains(view) || version !== generation) return;
      message.textContent = error.message;
      if (pending()) {
        timer = setTimeout(() => {
          if (view.isConnected) refresh();
        }, 4500);
      }
    }
  }
  video.addEventListener('loadedmetadata', () => {
    if (!Number.isFinite(video.duration)) return;
    const duration = Math.min(10800, Math.floor(video.duration * 1000) / 1000);
    fields.start.max = fields.end.max = String(duration);
    fields.end.value = String(Math.min(duration, Number(fields.end.value)));
    sourceStatus.textContent =
      '원본 길이 ' + clock(video.duration) + ' · ' + video.videoWidth + ' × ' + video.videoHeight;
    for (const button of view.querySelectorAll('[data-time]')) button.disabled = false;
    durationText();
  });
  video.addEventListener('error', () => {
    if (video.getAttribute('src'))
      sourceStatus.textContent =
        '이 브라우저에서 원본을 재생할 수 없습니다. 시간을 직접 입력해 렌더할 수 있습니다.';
  });
  for (const button of view.querySelectorAll('[data-time]'))
    button.addEventListener('click', () => {
      fields[button.dataset.time].value = String(Number(video.currentTime.toFixed(3)));
      requestId = crypto.randomUUID();
      durationText();
    });
  form.addEventListener('input', () => {
    requestId = crypto.randomUUID();
    analysisRequest = crypto.randomUUID();
    durationText();
  });
  fields.source.addEventListener('change', changeSource);
  const analysisMessage = find('[data-analysis-message]');
  find('[data-analyze]').addEventListener('click', async (event) => {
    if (!fields.source.value) {
      analysisMessage.textContent = '원본 영상을 먼저 선택하세요.';
      return;
    }
    const file = fields.subtitles.files[0];
    if (file && (file.size > 200000 || fields.subtitleTime.value === 'clip')) {
      analysisMessage.textContent = '원본 영상 시간 기준의 200KB 이하 자막을 선택하세요.';
      return;
    }
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const body={requestId:analysisRequest,sourceId:fields.source.value,subtitles:file?await file.text():'',maxLength:fields.maxLength.valueAsNumber,count:fields.candidateCount.valueAsNumber};
      const maxCredits=await acceptVideoCost(api,'/api/videos/quote',{...body,kind:'analysis'});
      if(maxCredits===null)return;
      await api('/api/videos/analyses',{method:'POST',body:{...body,maxCredits}});
      analysisRequest = crypto.randomUUID();
      analysisMessage.textContent = '분석 대기열에 추가했습니다.';
      await refresh();
    } catch (error) {
      analysisMessage.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  find('[data-candidates]').addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if(button.dataset.cancelAnalysis){
      try{await api('/api/videos/analysis/'+button.dataset.cancelAnalysis+'/cancel',{method:'POST'});await refresh();}
      catch(e){analysisMessage.textContent=e.message;}return;
    }
    if (button.dataset.analysisRetry) {
      button.disabled = true;
      try {
        const maxCredits=await acceptVideoCost(api,'/api/videos/jobs/'+button.dataset.analysisRetry+'/quote');
        if(maxCredits===null)return;
        await api('/api/videos/analyses/' + button.dataset.analysisRetry + '/retry', { method: 'POST',body:{maxCredits} });
        await refresh();
      } catch (error) {
        analysisMessage.textContent = error.message;
      } finally {
        button.disabled = false;
      }
      return;
    }
    const a = analyses.find(
      (row) => row.id === button.dataset.analysis && row.sourceId === fields.source.value,
    );
    const c = a?.candidates[Number(button.dataset.index)];
    if (!c) return;
    fields.title.value = c.title;
    fields.start.value = c.start;
    fields.end.value = c.end;
    appliedAnalysis = a.id;
    fields.useAnalysisCaptions.checked = true;
    fields.subtitleTime.value = 'source';
    find('[data-analysis-captions]').hidden = false;
    if (video.readyState) video.currentTime = c.start;
    requestId = crypto.randomUUID();
    durationText();
    checkClip();
    fields.title.focus();
    analysisMessage.textContent = '클립 설정에서 제목과 구간을 조정한 뒤 MP4를 만드세요.';
  });
  fields.subtitles.addEventListener('change', () => {
    appliedAnalysis = '';
    find('[data-analysis-captions]').hidden = true;
  });
  fields.upload.addEventListener('change', async () => {
    const file = fields.upload.files[0];
    if (!file) return;
    fields.upload.disabled = true;
    busy = true;
    find('[type="submit"]').disabled = true;
    sourceStatus.textContent = '영상을 업로드하고 있습니다.';
    try {
      const result = await upload(file, undefined, 'video-source');
      await refresh(result.id);
    } catch (error) {
      sourceStatus.textContent = error.message;
    } finally {
      fields.upload.disabled = false;
      fields.upload.value = '';
      busy = false;
      find('[type="submit"]').disabled = false;
    }
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const start = fields.start.valueAsNumber,
      end = fields.end.valueAsNumber;
    if (end - start < 0.1 || end - start > 180) {
      message.textContent = '0.1~180초 사이로 시작과 끝을 조정하세요.';
      return;
    }
    const file = fields.subtitles.files[0];
    if (file && file.size > 200000) {
      message.textContent = '자막 파일은 200KB까지 사용할 수 있습니다.';
      return;
    }
    busy = true;
    find('[type="submit"]').disabled = true;
    fields.upload.disabled = true;
    try {
      const body = {
        requestId,
        title: fields.title.value,
        sourceId: fields.source.value,
        start,
        end,
        aspect: fields.aspect.value,
        fit: fields.fit.value,
        subtitleTime: fields.subtitleTime.value,language:fields.language.value,
        subtitles: !appliedAnalysis && file ? await file.text() : '',
        analysisId: appliedAnalysis && fields.useAnalysisCaptions.checked ? appliedAnalysis : undefined,
        removeSilence: fields.removeSilence.checked,
      };
      const maxCredits=await acceptVideoCost(api,'/api/videos/quote',{...body,kind:'clip'});
      if(maxCredits===null)return;
      await api('/api/videos', { method: 'POST', body:{...body,maxCredits} });
      requestId = crypto.randomUUID();
      message.textContent = '렌더 대기열에 추가했습니다.';
      await refresh();
    } catch (error) {
      message.textContent = error.message;
    } finally {
      busy = false;
      find('[type="submit"]').disabled = false;
      fields.upload.disabled = false;
    }
  });
  find('[data-jobs]').addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    button.disabled = true;
    try {
      if(button.dataset.cancel){await api('/api/videos/clip/'+button.dataset.cancel+'/cancel',{method:'POST'});await refresh();return;}
      if (button.dataset.retry) {
        const maxCredits=await acceptVideoCost(api,'/api/videos/jobs/'+button.dataset.retry+'/quote');
        if(maxCredits===null)return;
        await api('/api/videos/' + encodeURIComponent(button.dataset.retry) + '/retry', {
          method: 'POST',body:{maxCredits},
        });
        await refresh();
      } else if (button.dataset.export) {
        const clip = clips.find((c) => c.id === button.dataset.export);
        if (clip?.resultId) openVideoExports(root, ctx.workspaceId, clip,ctx);
      } else {
        const clip = clips.find((c) => c.id === button.dataset.download);
        if (clip?.resultId) {await approvedExport(api,'video',clip.resultId);await downloadMedia(clip.resultId, clip.title + '.mp4');}
      }
    } catch (error) {
      if (notify) notify(error.message);
      else message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  await refresh();
  if (ctx.source) await mode('scenes');
}
