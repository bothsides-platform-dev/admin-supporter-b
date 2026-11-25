const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
const referenceLimit = 10 * 1024 ** 2;

export function mountCarouselAi(
  panel,
  { api, mediaUrl, upload, importImage, run, applyImage, applyStyle, notify },
) {
  panel.innerHTML = `<summary>AI 이미지와 참고 템플릿</summary><div class="ce-ai-panel">
    <div data-ai-status role="status" aria-live="polite"></div>
    <label>참고 이미지<select data-reference><option value="">선택 안 함</option></select></label>
    <label class="ce-file">기기에서 참고 이미지 추가<input type="file" data-local-reference accept="image/png,image/jpeg,image/webp"></label>
    <button data-ai="use-image" disabled>선택한 이미지로 교체</button>
    <label>현재 장에 만들 이미지<textarea data-image-prompt rows="3" maxlength="3000" placeholder="예) 오전 햇살을 받는 꽃병과 전시 도록"></textarea></label>
    <p class="ce-hint" data-ai-image-provider></p><button data-ai="generate" disabled>현재 장 이미지 생성</button>
    <p class="ce-hint" data-ai-vision-provider></p><button data-ai="extract" disabled>참고 스타일 추출해 템플릿 저장</button>
    <label>워크스페이스 템플릿<select data-template></select></label><div class="ce-ai-swatches" data-swatches></div>
    <div class="ce-actions"><button data-ai="apply" disabled>전체 장에 템플릿 적용</button><button data-ai="reload">목록 새로 고침</button></div>
  </div>`;
  const $ = (s) => panel.querySelector(s);
  const reference = $('[data-reference]'),
    template = $('[data-template]'),
    prompt = $('[data-image-prompt]'),
    status = $('[data-ai-status]');
  let tools,
    loading = false;
  const requests = new Map();
  function controls() {
    const selection = tools?.templates.find((t) => t.id === template.value);
    $('[data-ai="use-image"]').disabled = !reference.value;
    $('[data-ai="generate"]').disabled = !tools?.image.enabled || !prompt.value.trim();
    $('[data-ai="extract"]').disabled = !tools?.vision.enabled || !reference.value;
    $('[data-ai="apply"]').disabled = !selection;
    const swatches = $('[data-swatches]');
    swatches.replaceChildren();
    if (selection)
      for (const [k, label] of [
        ['background', '배경'],
        ['foreground', '글자'],
        ['accent', '강조'],
      ]) {
        const chip = document.createElement('span'),
          dot = document.createElement('i');
        dot.style.backgroundColor = selection.style[k];
        chip.append(dot, label + ' ' + selection.style[k]);
        swatches.append(chip);
      }
  }
  async function load(selectedReference = reference.value, selectedTemplate = template.value) {
    if (loading) return;
    loading = true;
    status.textContent = '워크스페이스 이미지와 템플릿을 불러오는 중…';
    try {
      const [info, media] = await Promise.all([api('/api/carousels/ai-tools'), api('/api/media')]);
      if (!panel.isConnected) return;
      tools = info;
      // Images from sources turned off in the brand rules are hidden from this picker.
      const blocked = new Set(info.blockedMedia ?? []);
      const images = media.filter(
        (m) => imageTypes.includes(m.mime) && m.size <= referenceLimit && !blocked.has(m.id),
      );
      const aiOff = info.sources?.ai === false;
      $('[data-image-prompt]').closest('label').hidden = aiOff;
      $('[data-ai="generate"]').hidden = aiOff;
      reference.replaceChildren(
        new Option('선택 안 함', ''),
        ...images.map((m) => new Option(m.name, m.id)),
      );
      reference.value = images.some((m) => m.id === selectedReference) ? selectedReference : '';
      template.replaceChildren(
        new Option('템플릿 선택', ''),
        ...info.templates.map((t) => new Option(t.name, t.id)),
      );
      template.value = selectedTemplate;
      $('[data-ai-image-provider]').textContent = aiOff
        ? '브랜드 규칙에서 AI 생성 출처를 꺼서 이미지를 만들 수 없습니다.'
        : info.image.enabled
        ? '생성하면 입력한 설명과 선택한 참고 이미지 한 장을 ' +
          info.image.host +
          '에 보냅니다. 원본은 미디어에 저장됩니다.'
        : '이미지 생성은 AI_IMAGE_MODEL과 API 키를 설정하면 사용할 수 있습니다.';
      $('[data-ai-vision-provider]').textContent = info.vision.enabled
        ? '추출하면 선택한 참고 이미지 한 장을 ' +
          info.vision.host +
          '에 보내 색상, 글꼴, 화면 비율과 배치를 읽습니다.'
        : '템플릿 추출은 AI_VISION_MODEL과 API 키를 설정하면 사용할 수 있습니다.';
      status.textContent = '';
      controls();
    } catch (err) {
      status.textContent = err.message;
      throw err;
    } finally {
      loading = false;
    }
  }
  panel.ontoggle = () => {
    if (panel.open && !tools) void load().catch((err) => notify(err.message));
  };
  panel.oninput = controls;
  panel.onchange = (e) => {
    if (!e.target.matches('[data-local-reference]')) {
      controls();
      return;
    }
    e.stopPropagation();
    const file = e.target.files?.[0];
    if (!file) return;
    void run(async () => {
      if (!imageTypes.includes(file.type) || file.size > referenceLimit)
        throw new Error('10MB 이하의 PNG, JPG 또는 WebP 파일을 선택하세요.');
      const saved = await upload(file);
      await load(saved.id);
    });
    e.target.value = '';
  };
  async function selectImage(id) {
    const response = await fetch(mediaUrl(id), { credentials: 'same-origin' });
    if (!response.ok) throw new Error('워크스페이스에서 이미지를 열지 못했습니다.');
    const image = await importImage(await response.blob(), false);
    if (panel.isConnected) applyImage(image);
  }
  panel.onclick = (e) => {
    const button = e.target.closest('[data-ai]');
    if (!button) return;
    e.stopPropagation();
    void run(async () => {
      const action = button.dataset.ai;
      if (action === 'reload') return load();
      if (action === 'use-image') return selectImage(reference.value);
      if (action === 'apply') {
        const found = tools.templates.find((t) => t.id === template.value);
        if (found) applyStyle(found.style);
        return;
      }
      const image = action === 'generate';
      const fields = image
        ? { prompt: prompt.value.trim(), mediaId: reference.value }
        : { mediaId: reference.value };
      const key = JSON.stringify([action, fields]),
        requestId = requests.get(key) || crypto.randomUUID();
      requests.set(key, requestId);
      status.textContent = image ? '현재 장의 이미지를 만드는 중…' : '참고 이미지의 스타일을 읽는 중…';
      try {
        const result = await api('/api/carousels/' + (image ? 'slide-image' : 'extract-template'), {
          method: 'POST',
          body: { ...fields, requestId },
        });
        if (!panel.isConnected) return;
        if (image) {
          await selectImage(result.id);
          notify('이미지 원본을 미디어에 저장하고 현재 장에 적용했습니다.');
        } else {
          await load(reference.value, result.id);
          status.textContent = '템플릿을 저장했습니다. 색상을 확인하고 전체 장에 적용하세요.';
        }
        requests.delete(key);
      } catch (err) {
        status.textContent = err.message;
        throw err;
      }
    });
  };
}
