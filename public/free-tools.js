import { renderStyleTool } from './style-tools.js';
const sizes = [
  ['세로 3:4', 1080, 1440],
  ['세로 4:5', 1080, 1350],
  ['정사각형 1:1', 1080, 1080],
  ['가로 1.91:1', 1080, 566],
  ['릴스·스토리 9:16', 1080, 1920],
];

// AIR Media-Tech channel data, May 2025 – May 2026. USD per 1,000 views.
const longformRates = new Map([
  ['엔터테인먼트', [0.88, 2.43, 5.02]],
  ['교육·과학', [2.31, 10.22, 19.5]],
  ['자동차·교통', [3.17, 5.69, 9.81]],
  ['라이프스타일', [1.77, 2.98, 5.24]],
  ['뉴스·시사', [1.79, 2.6, 3.62]],
  ['공예·핸드메이드', [1, 2.39, 3.9]],
  ['IT·전자기기', [0.7, 2.33, 3.71]],
  ['음악', [1.35, 2.28, 4.16]],
  ['음식·요리', [1.5, 2.25, 3.11]],
  ['게임', [0.7, 2.05, 3.62]],
  ['비즈니스·금융', [0.73, 2.01, 5.17]],
  ['건강·스포츠', [0.72, 1.23, 1.53]],
  ['키즈', [0.16, 0.33, 0.88]],
]);
const usdToWon = 1359; // Reference exchange rate used on 2026-11-06.
const numberFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });
const format = (value) => numberFormat.format(value);
const estimated = (value) => Math.round(Number(value.toPrecision(3)));

function readNumber(value) {
  const text = String(value).trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) return NaN;
  return Number(text.replaceAll(',', ''));
}

export function estimateRevenue({ views, kind = 'long', category = '엔터테인먼트', customRpm = null }) {
  const count = readNumber(views);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('조회수는 0 이상의 정수로 입력하세요.');

  if (customRpm !== null) {
    const rate = readNumber(customRpm);
    const amount = Math.round((count / 1000) * rate);
    if (!Number.isFinite(rate) || !Number.isSafeInteger(amount))
      throw new Error('계산 가능한 원화 RPM을 입력하세요.');
    return { low: amount, high: amount, median: null, lowRpm: rate, highRpm: rate };
  }

  const rates = kind === 'short' ? [0.07, null, 0.2] : longformRates.get(category);
  if (!rates || !['long', 'short'].includes(kind)) throw new Error('영상 종류와 분야를 선택하세요.');
  const [low, median, high] = rates;
  const amount = (rate) => estimated((count / 1000) * rate * usdToWon);
  if (!Number.isSafeInteger(amount(high))) throw new Error('계산 가능한 조회수를 입력하세요.');
  return {
    low: amount(low),
    high: amount(high),
    median: median === null ? null : amount(median),
    lowRpm: estimated(low * usdToWon),
    highRpm: estimated(high * usdToWon),
  };
}

const clamp = (value, lower, upper) => Math.max(lower, Math.min(upper, value));

export function imagePlacement(imageWidth, imageHeight, width, height, fit, zoom = 1, dx = 0, dy = 0) {
  const ratios = [width / imageWidth, height / imageHeight];
  const scale = (fit === 'contain' ? Math.min(...ratios) : Math.max(...ratios)) * zoom;
  const drawWidth = imageWidth * scale;
  const drawHeight = imageHeight * scale;
  const limitX = Math.abs(width - drawWidth) / 2;
  const limitY = Math.abs(height - drawHeight) / 2;
  const offsetX = clamp(dx, -limitX, limitX);
  const offsetY = clamp(dy, -limitY, limitY);
  return {
    x: (width - drawWidth) / 2 + offsetX,
    y: (height - drawHeight) / 2 + offsetY,
    width: drawWidth,
    height: drawHeight,
    offsetX,
    offsetY,
  };
}

function renderCalculator(root) {
  root.innerHTML = `
    <div class="ft-grid">
      <form class="ft-controls" aria-label="예상 수익 계산">
        <fieldset><legend>영상 종류</legend><div class="ft-choice">
          <label><input type="radio" name="ft-kind" value="long" checked><span>롱폼</span></label>
          <label><input type="radio" name="ft-kind" value="short"><span>쇼츠</span></label>
        </div></fieldset>
        <div><label class="ft-field" for="ft-views" data-views-label>조회수</label>
          <input id="ft-views" name="views" inputmode="numeric" value="100,000" autocomplete="off" aria-describedby="ft-view-help">
          <p id="ft-view-help" class="ft-note"></p></div>
        <div class="ft-pills" aria-label="조회수 빠른 입력">
          ${[
            [10000, '1만 회'],
            [100000, '10만 회'],
            [1000000, '100만 회'],
            [10000000, '1,000만 회'],
          ]
            .map(([n, label]) => `<button type="button" data-views="${n}">${label}</button>`)
            .join('')}
        </div>
        <label class="ft-field" data-category>분야<select name="category">${[...longformRates.keys()].map((key) => `<option>${key}</option>`).join('')}</select></label>
        <label class="ft-checkbox"><input type="checkbox" name="useCustom"> 내 RPM으로 계산</label>
        <label class="ft-field" data-custom hidden>조회수 1,000회당 수익 (원)<input name="rpm" inputmode="decimal" placeholder="예: 3,000" autocomplete="off"></label>
      </form>
      <section class="ft-result" aria-live="polite">
        <h3>예상 수익</h3><p data-amount></p><p data-median></p><p data-rate></p>
        <details><summary>계산 기준</summary>
          <p>조회수에 1,000회당 수익(RPM)을 곱하고 1,000으로 나눕니다. 롱폼은 분야별 채널의 25~75백분위, 쇼츠는 일반 채널의 유효 조회수를 기준으로 추정합니다.</p>
          <p>2025년 5월부터 2026년 5월까지의 표본과 2026년 11월 6일 기준 1달러당 1,359원을 적용했습니다. <a href="https://air.io/en/air-data-findings/youtube-monetization-statistics-2026" target="_blank" rel="noreferrer">AIR Media-Tech 조사</a></p>
        </details>
      </section>
    </div>`;
  const find = (selector) => root.querySelector(selector);
  const form = find('form');
  const { views, category, rpm, useCustom } = form.elements;
  function update() {
    const kind = form.elements['ft-kind'].value;
    const short = kind === 'short';
    find('[data-views-label]').textContent = short ? '유효 조회수' : '조회수';
    find('#ft-view-help').textContent = short
      ? 'YouTube 스튜디오에서 확인한 유효 조회수를 입력하세요.'
      : '';
    find('[data-category]').hidden = short || useCustom.checked;
    find('[data-custom]').hidden = !useCustom.checked;
    find('[data-median]').textContent = '';
    find('[data-rate]').textContent = '';
    for (const button of root.querySelectorAll('[data-views]')) {
      button.setAttribute('aria-pressed', Number(button.dataset.views) === readNumber(views.value));
    }
    try {
      const result = estimateRevenue({
        views: views.value,
        kind,
        category: category.value,
        customRpm: useCustom.checked ? rpm.value : null,
      });
      find('[data-amount]').textContent =
        result.low === result.high
          ? `${format(result.low)}원`
          : `${format(result.low)} ~ ${format(result.high)}원`;
      if (result.median !== null)
        find('[data-median]').textContent = `중간 채널 기준 ${format(result.median)}원`;
      const range =
        result.lowRpm === result.highRpm
          ? format(result.lowRpm)
          : `${format(result.lowRpm)}~${format(result.highRpm)}`;
      find('[data-rate]').textContent = `적용 RPM  ${range}원`;
    } catch (error) {
      find('[data-amount]').textContent = '—';
      find('[data-rate]').textContent = error.message;
    }
  }
  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('input', update);
  form.addEventListener('click', (event) => {
    const button = event.target.closest('[data-views]');
    if (!button) return;
    views.value = format(Number(button.dataset.views));
    update();
  });
  update();
}

function renderResizer(root) {
  root.innerHTML = `
    <div class="ft-grid">
      <div class="ft-controls">
        <label class="ft-field">사진 선택<input type="file" accept="image/jpeg,image/png,image/webp"></label>
        <p class="ft-note">JPG, PNG, WebP 사진을 미리보기에 끌어다 놓을 수도 있습니다. 사진은 이 브라우저에서 처리합니다.</p>
        <label class="ft-field">출력 크기<select data-size>${sizes.map(([name, w, h], index) => `<option value="${index}">${name} · ${w} × ${h}</option>`).join('')}</select></label>
        <fieldset><legend>사진 배치</legend><div class="ft-choice">
          <label><input type="radio" name="ft-fit" value="cover" checked><span>꽉 채우기</span></label>
          <label><input type="radio" name="ft-fit" value="contain"><span>전체 보이기</span></label>
        </div></fieldset>
        <label class="ft-field" data-background hidden>여백 채우기<select><option value="blur">흐린 원본 사진</option><option value="white">흰색</option><option value="black">검정</option><option value="custom">색상 선택</option></select></label>
        <label class="ft-field" data-color hidden>배경색<input type="color" value="#e9e5dc"></label>
        <label class="ft-field">확대 <output data-percent>100%</output><input type="range" min="1" max="3" step=".01" value="1"></label>
        <div class="ft-actions"><button type="button" data-reset>위치·확대 초기화</button><button class="ft-primary" type="button" data-save disabled>JPG 저장</button></div>
        <p class="ft-note" role="status"></p>
      </div>
      <div class="ft-preview" data-drop>
        <p data-empty>여기에 사진을 놓으세요</p>
        <canvas hidden tabindex="0" aria-label="사진 미리보기. 드래그하거나 방향키로 사진을 이동하세요."></canvas>
        <p class="ft-note" data-hint hidden>끌거나 방향키를 눌러 위치를 조정하세요.</p>
      </div>
    </div>`;
  const find = (selector) => root.querySelector(selector);
  const canvas = find('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const slider = find('[type="range"]');
  const size = find('[data-size]');
  const background = find('[data-background] select');
  const save = find('[data-save]');
  const status = find('[role="status"]');
  let image = null,
    filename = '',
    loadVersion = 0,
    dx = 0,
    dy = 0,
    drag = null;

  function draw() {
    const [, width, height] = sizes[size.selectedIndex];
    const fit = find('[name="ft-fit"]:checked').value;
    const contained = fit === 'contain';
    find('[data-background]').hidden = !contained;
    find('[data-color]').hidden = !contained || background.value !== 'custom';
    find('[data-percent]').value = `${Math.round(Number(slider.value) * 100)}%`;
    save.textContent = `JPG 저장 · ${width} × ${height}`;
    if (!image || !ctx) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle =
      { white: '#fff', black: '#000', custom: find('[type="color"]').value }[background.value] ?? '#fff';
    ctx.fillRect(0, 0, width, height);
    if (contained && background.value === 'blur') {
      const full = imagePlacement(image.naturalWidth, image.naturalHeight, width, height, 'cover', 1.16);
      ctx.save();
      ctx.filter = 'blur(24px)';
      ctx.drawImage(image, full.x, full.y, full.width, full.height);
      ctx.restore();
    }
    const area = imagePlacement(
      image.naturalWidth,
      image.naturalHeight,
      width,
      height,
      fit,
      Number(slider.value),
      dx,
      dy,
    );
    dx = area.offsetX;
    dy = area.offsetY;
    ctx.drawImage(image, area.x, area.y, area.width, area.height);
  }

  function reset() {
    dx = 0;
    dy = 0;
    slider.value = '1';
    draw();
  }
  async function load(file) {
    if (!file) return;
    const version = ++loadVersion;
    if (!ctx) {
      status.textContent = '이 브라우저에서 사진을 편집할 수 없습니다.';
      return;
    }
    const supported = file.type
      ? ['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
      : /\.(jpe?g|png|webp)$/i.test(file.name);
    if (!supported) {
      status.textContent = 'JPG, PNG, WebP 파일을 선택하세요.';
      return;
    }
    const newImage = new Image();
    const url = URL.createObjectURL(file);
    try {
      newImage.src = url;
      await newImage.decode();
      if (version !== loadVersion) return;
      image = newImage;
      filename = file.name.replace(/\.[^.]+$/, '');
      canvas.hidden = false;
      find('[data-empty]').hidden = true;
      find('[data-hint]').hidden = false;
      save.disabled = false;
      status.textContent = `${file.name} · ${newImage.naturalWidth} × ${newImage.naturalHeight}`;
      reset();
    } catch {
      if (version === loadVersion)
        status.textContent = '사진을 읽을 수 없습니다. 다른 파일을 선택하세요.';
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  find('[type="file"]').addEventListener('change', (event) => {
    load(event.target.files[0]);
    event.target.value = '';
  });
  const drop = find('[data-drop]');
  for (const type of ['dragover', 'drop'])
    drop.addEventListener(type, (event) => {
      event.preventDefault();
      if (type === 'drop') load(event.dataTransfer.files[0]);
    });
  size.addEventListener('change', reset);
  for (const radio of root.querySelectorAll('[name="ft-fit"]')) radio.addEventListener('change', reset);
  background.addEventListener('change', draw);
  find('[type="color"]').addEventListener('input', draw);
  slider.addEventListener('input', draw);
  find('[data-reset]').addEventListener('click', reset);
  canvas.addEventListener('pointerdown', (event) => {
    if (!image || drag || event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const rect = canvas.getBoundingClientRect();
    dx += ((event.clientX - drag.x) * canvas.width) / rect.width;
    dy += ((event.clientY - drag.y) * canvas.height) / rect.height;
    drag.x = event.clientX;
    drag.y = event.clientY;
    draw();
  });
  canvas.addEventListener('lostpointercapture', () => {
    drag = null;
  });
  canvas.addEventListener('keydown', (event) => {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
      event.key
    ];
    if (!direction) return;
    event.preventDefault();
    dx += direction[0] * (event.shiftKey ? 50 : 8);
    dy += direction[1] * (event.shiftKey ? 50 : 8);
    draw();
  });
  save.addEventListener('click', () => {
    const name = `${filename}-${canvas.width}x${canvas.height}.jpg`;
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          status.textContent = 'JPG를 저장할 수 없습니다. 다시 시도하세요.';
          return;
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      },
      'image/jpeg',
      0.92,
    );
  });
  draw();
}

export function renderTools(root, ctx) {
  root.innerHTML = `<div class="free-tools">
    <h1>무료 도구</h1>
    <div class="ft-picker" aria-label="도구 선택">
      <button type="button" data-tool="resizer" aria-pressed="true">인스타그램 사진 크기 조절</button>
      <button type="button" data-tool="qr" aria-pressed="false">구글 리뷰 QR</button>
      <button type="button" data-tool="calculator" aria-pressed="false">유튜브 수익 계산기</button>
    </div>
    <section data-panel="resizer"><h2>인스타그램 사진 크기 조절</h2><div data-body></div></section>
    <section data-panel="qr" hidden><h2>구글 리뷰 링크와 QR 코드</h2><div data-body></div></section>
    <section data-panel="calculator" hidden><h2>유튜브 수익 계산기</h2><div data-body></div></section>
  </div>`;
  renderResizer(root.querySelector('[data-panel="resizer"] [data-body]'));
  import('./review-links.js').then(({ renderReviewLinks }) =>
    renderReviewLinks(root.querySelector('[data-panel="qr"] [data-body]'), ctx),
  );
  renderCalculator(root.querySelector('[data-panel="calculator"] [data-body]'));
  for (const [key, name] of [
    ['threads', 'Threads'],
    ['linkedin', 'LinkedIn'],
    ['x', 'X'],
  ]) {
    const panel = document.createElement('section');
    panel.dataset.panel = key;
    panel.hidden = true;
    const heading = document.createElement('h2');
    heading.textContent = name + ' 글쓰기 스타일 분석기';
    const selector = document.createElement('button');
    selector.dataset.tool = key;
    selector.type = 'button';
    selector.textContent = heading.textContent;
    selector.setAttribute('aria-pressed', 'false');
    panel.append(heading);
    root.querySelector('.ft-picker').append(selector);
    root.querySelector('.free-tools').append(panel);
    renderStyleTool(panel, ctx, key, name);
  }
  for (const button of root.querySelectorAll('[data-tool]'))
    button.addEventListener('click', () => {
      for (const panel of root.querySelectorAll('[data-panel]'))
        panel.hidden = panel.dataset.panel !== button.dataset.tool;
      for (const choice of root.querySelectorAll('[data-tool]'))
        choice.setAttribute('aria-pressed', choice === button);
    });
}
