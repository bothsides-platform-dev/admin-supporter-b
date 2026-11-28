import { appPath } from './app-path.js';
import { approvedExport, reviewStates } from './creative-check.js';
import { editionControls } from './creative-editions.js';
import { mountCarouselAi } from './carousel-ai.js';
import { stockPicker, photoCredit } from './stock.js';
import { brandSettings, checkSections, paintBanned, selectText } from './banned-panel.js';
import { deckProblems, placeInText } from './required-phrases.js';
import { confirmPhrases, paintPhrases } from './phrase-check.js';

const dimensions = { square: 1080, portrait: 1350, tall: 1440, story: 1920 };
const designDefaults = {
  format: 'portrait',
  background: '#f2f0e5',
  foreground: '#193a35',
  accent: '#d66644',
  font: 'sans',
  align: 'left',
  photoPosition: 'top',
  brand: '',
  logo: '',
};
const enc = new TextEncoder();
const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
const blankSlide = () => ({ heading: '', body: '', image: '' });
const newDeck = () => ({ title: '', design: { ...designDefaults }, slides: [blankSlide()] });

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});
function crc32(data) {
  let value = 0xffffffff;
  for (const byte of data) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
  return (value ^ 0xffffffff) >>> 0;
}

// PNG and JPEG are already compressed. ZIP's stored method preserves the original bytes.
export function packZip(files) {
  const pages = [],
    directory = [];
  let offset = 0,
    directoryLength = 0;
  for (const { name, bytes } of files) {
    const fileName = enc.encode(name),
      checksum = crc32(bytes);
    const local = new Uint8Array(30 + fileName.length),
      directoryEntry = new Uint8Array(46 + fileName.length);
    const lv = new DataView(local.buffer),
      dv = new DataView(directoryEntry.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x800, true);
    lv.setUint16(12, 0x21, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, bytes.length, true);
    lv.setUint32(22, bytes.length, true);
    lv.setUint16(26, fileName.length, true);
    local.set(fileName, 30);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, 0x800, true);
    dv.setUint16(14, 0x21, true);
    dv.setUint32(16, checksum, true);
    dv.setUint32(20, bytes.length, true);
    dv.setUint32(24, bytes.length, true);
    dv.setUint16(28, fileName.length, true);
    dv.setUint32(42, offset, true);
    directoryEntry.set(fileName, 46);
    pages.push(local, bytes);
    directory.push(directoryEntry);
    offset += local.length + bytes.length;
    directoryLength += directoryEntry.length;
  }
  const end = new Uint8Array(22),
    view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, files.length, true);
  view.setUint16(10, files.length, true);
  view.setUint32(12, directoryLength, true);
  view.setUint32(16, offset, true);
  return new Blob([...pages, ...directory, end], { type: 'application/zip' });
}

// Each page embeds the same raster the editor previews, including Korean glyphs and user fonts.
export function packPdf(pages) {
  const parts = [],
    offsets = [0];
  let byteCount = 0;
  const append = (value) => {
    const bytes = typeof value === 'string' ? enc.encode(value) : value;
    parts.push(bytes);
    byteCount += bytes.length;
  };
  const obj = (id, ...chunks) => {
    offsets[id] = byteCount;
    append(`${id} 0 obj\n`);
    chunks.forEach(append);
    append('\nendobj\n');
  };
  append('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(
    2,
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + 3 * i} 0 R`).join(' ')}] /Count ${pages.length} >>`,
  );
  pages.forEach(({ width, height, bytes }, i) => {
    const id = 3 + 3 * i,
      w = width * 0.75,
      h = height * 0.75;
    obj(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Slide ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`,
    );
    obj(
      id + 1,
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`,
      bytes,
      '\nendstream',
    );
    const commands = `q\n${w} 0 0 ${h} 0 0 cm\n/Slide Do\nQ\n`;
    obj(id + 2, `<< /Length ${enc.encode(commands).length} >>\nstream\n${commands}endstream`);
  });
  const xref = byteCount;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  offsets.slice(1).forEach((offset) => append(`${String(offset).padStart(10, '0')} 00000 n \n`));
  append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('이미지를 읽을 수 없습니다. 다른 사진을 선택해 주세요.'));
    if (src.startsWith('https://')) img.crossOrigin = 'anonymous';
    img.src = src.startsWith('/api/media/') ? appPath(src) : src;
  });
}

async function importImage(file, logo) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw new Error('PNG, JPG, WebP 파일을 선택하세요.');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url),
      limit = logo ? 320 : 1080;
    const ratio = Math.min(limit / Math.max(img.width, img.height), 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * ratio));
    canvas.height = Math.max(1, Math.round(img.height * ratio));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL(logo ? 'image/png' : 'image/webp', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function wrapLines(ctx, text, maxWidth) {
  if (!text) return [];
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const character of paragraph) {
      if (line && ctx.measureText(line + character).width > maxWidth) {
        const space = line.lastIndexOf(' ');
        if (space > line.length / 2) {
          lines.push(line.slice(0, space));
          line = line.slice(space + 1);
        } else {
          lines.push(line);
          line = '';
        }
      }
      line += character;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

export async function drawSlide(deck, index) {
  const { design, slides } = deck,
    slide = slides[index];
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = dimensions[design.format];
  const w = canvas.width,
    h = canvas.height,
    margin = 82,
    width = w - 2 * margin;
  const ctx = canvas.getContext('2d');
  const [logo, photo] = await Promise.all([
    design.logo ? loadImage(design.logo) : null,
    slide.stock?.image || slide.image ? loadImage(slide.stock?.image || slide.image) : null,
  ]);
  ctx.fillStyle = design.background;
  ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = 'top';
  ctx.fillStyle = design.foreground;
  const sans = '"Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif';
  const font = design.font === 'serif' ? '"AppleMyungjo", "Batang", Georgia, serif' : sans;
  let brandX = margin;
  if (logo) {
    const scale = Math.min(116 / logo.width, 60 / logo.height);
    ctx.drawImage(logo, margin, margin, logo.width * scale, logo.height * scale);
    brandX += logo.width * scale + 22;
  }
  ctx.font = `600 30px ${sans}`;
  if (design.brand) ctx.fillText(design.brand, brandX, margin + 10, w - margin - brandX);
  let y = margin + (design.brand || logo ? 102 : 0);
  let reservedBelow = 0;
  if (photo) {
    const ph = Math.round((h - 2 * margin) * (slide.body || slide.heading ? 0.37 : 0.85));
    const bottom = design.photoPosition === 'bottom';
    const top = bottom ? h - margin - 95 - ph : y;
    const scale = Math.max(width / photo.width, ph / photo.height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(margin, top, width, ph);
    ctx.clip();
    ctx.drawImage(
      photo,
      margin + (width - photo.width * scale) / 2,
      top + (ph - photo.height * scale) / 2,
      photo.width * scale,
      photo.height * scale,
    );
    ctx.restore();
    if (bottom) reservedBelow = ph + 40;
    else y += ph + 40;
  }
  const available = h - margin - 95 - y - reservedBelow;
  let headingSize = index === 0 ? 96 : 78,
    bodySize = 45;
  let headingLines, bodyLines, needed, lineHeight, bodyHeight;
  do {
    ctx.font = `700 ${headingSize}px ${font}`;
    headingLines = wrapLines(ctx, slide.heading, width);
    ctx.font = `400 ${bodySize}px ${font}`;
    bodyLines = wrapLines(ctx, slide.body, width);
    lineHeight = Math.ceil(headingSize * 1.22);
    bodyHeight = Math.ceil(bodySize * 1.5);
    needed =
      headingLines.length * lineHeight +
      (headingLines.length && bodyLines.length ? bodySize : 0) +
      bodyLines.length * bodyHeight;
    if (needed <= available || (headingSize <= 12 && bodySize <= 9)) break;
    headingSize = Math.max(12, headingSize - 3);
    bodySize = Math.max(9, bodySize - 2);
  } while (true);
  if (needed > available)
    throw new Error(`${index + 1}장의 줄바꿈이 너무 많습니다. 내용을 다음 장으로 옮겨 주세요.`);
  if (!photo || reservedBelow) y += Math.max(0, (available - needed) * 0.48);
  ctx.fillStyle = design.foreground;
  ctx.textAlign = design.align || 'left';
  const textX = ctx.textAlign === 'center' ? w / 2 : ctx.textAlign === 'right' ? w - margin : margin;
  ctx.font = `700 ${headingSize}px ${font}`;
  for (const line of headingLines) {
    ctx.fillText(line, textX, y);
    y += lineHeight;
  }
  if (headingLines.length && bodyLines.length) y += bodySize;
  ctx.font = `400 ${bodySize}px ${font}`;
  for (const line of bodyLines) {
    ctx.fillText(line, textX, y);
    y += bodyHeight;
  }
  ctx.textAlign = 'left';
  // The footer line holds brand phrases for every card: two lines at most, then an ellipsis.
  if (design.footer) {
    ctx.fillStyle = design.foreground;
    ctx.font = `500 24px ${sans}`;
    let lines = wrapLines(ctx, design.footer, width);
    if (lines.length > 2) {
      let second = lines[1];
      while (second && ctx.measureText(second + '…').width > width) second = [...second].slice(0, -1).join('');
      lines = [lines[0], second + '…'];
    }
    lines.forEach((line, i) => ctx.fillText(line, margin, h - margin - 78 + i * 30));
  }
  ctx.fillStyle = design.accent;
  ctx.fillRect(margin, h - margin - 6, (width * (index + 1)) / slides.length, 6);
  ctx.fillStyle = design.foreground;
  ctx.font = `500 25px ${sans}`;
  ctx.fillText(
    `${String(index + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}`,
    margin,
    h - margin + 15,
  );
  if (slide.stock) {
    ctx.textAlign = 'right';
    ctx.font = `400 20px ${sans}`;
    ctx.fillText(
      slide.stock.author +
        ' · ' +
        { pexels: 'Pexels', pixabay: 'Pixabay', unsplash: 'Unsplash' }[slide.stock.provider],
      w - margin,
      h - margin + 18,
      width - 160,
    );
  }
  return canvas;
}

const channels = { douyin: 'Douyin (抖音)', xiaohongshu: '샤오홍슈 (小红书)' };

function copyChecks(channel, copy, format) {
  const warnings = [];
  const count = (value) => [...value].length;
  if (channel === 'xiaohongshu') {
    if (count(copy.title) > 20) warnings.push('샤오홍슈 제목이 20자를 넘습니다.');
    if (count([copy.caption, copy.tags].filter(Boolean).join('\n')) > 1000)
      warnings.push('샤오홍슈 본문과 해시태그가 1,000자를 넘습니다.');
    if (format === 'story' && !copy.fit)
      warnings.push(
        '9:16 이미지는 샤오홍슈에서 일부 잘릴 수 있습니다. 3:4로 받기를 선택할 수 있습니다.',
      );
  }
  if (
    /(?:https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:微信|위챗|카카오톡)\s*[:：])/iu.test(
      copy.title + ' ' + copy.caption + ' ' + copy.tags,
    )
  )
    warnings.push('외부 링크 또는 연락처가 포함되어 있습니다. 게시 전 해당 채널 기준을 확인하세요.');
  return warnings;
}

export function channelPackage(channel, pages, copy, format) {
  if (!Object.hasOwn(channels, channel) || !pages.length || !pages[copy.cover])
    throw new Error('채널과 표지를 선택하세요.');
  const name = channels[channel];
  const instructions = [
    name + '에 카드뉴스 직접 올리기',
    '',
    '1. 크리에이터 게시 화면에서 사진 게시물을 새로 만드세요.',
    '2. 01.jpg부터 번호순으로 이미지 ' +
      pages.length +
      '장을 올리세요. cover.jpg는 ' +
      (copy.cover + 1) +
      '장의 표지 사본입니다.',
    '3. copy.txt의 제목, 본문, 해시태그를 입력하고 미리보기에서 표지를 확인하세요.',
    '4. 링크·연락처·광고 표현을 점검하고, AI로 만든 콘텐츠라면 게시 화면의 AI 생성 표시를 확인하세요.',
    channel === 'xiaohongshu'
      ? '샤오홍슈 창작 서비스 https://creator.xiaohongshu.com/'
      : 'Douyin 창작 서비스 https://creator.douyin.com/',
    ...copyChecks(channel, copy, format),
  ];
  const manuscript = ['标题', copy.title, '', '正文', copy.caption, '', '话题', copy.tags].join('\r\n');
  return packZip([
    ...pages.map((page, index) => ({
      name: String(index + 1).padStart(2, '0') + '.jpg',
      bytes: page.bytes,
    })),
    { name: 'cover.jpg', bytes: pages[copy.cover].bytes },
    { name: 'copy.txt', bytes: enc.encode(manuscript) },
    { name: 'checklist.txt', bytes: enc.encode(instructions.join('\r\n')) },
  ]);
}

export async function exportDeck(deck, type, copy) {
  if (type === 'xiaohongshu' && copy.fit && deck.design.format === 'story')
    deck = { ...deck, design: { ...deck.design, format: 'tall' } };
  const mime = type === 'zip' ? 'image/png' : 'image/jpeg';
  const pages = [];
  for (let i = 0; i < deck.slides.length; i++) {
    const page = deck.workspaceId && deck.pages?.find((p) => p.slide === i);
    let canvas, blob;
    if (page) {
      const response = await fetch(
        appPath('/api/media/') +
          encodeURIComponent(page.id) +
          '/file?workspace=' +
          encodeURIComponent(deck.workspaceId) +
          '&review=' +
          encodeURIComponent(deck.reviewId),
      );
      if (!response.ok) throw Error((await response.json()).error);
      blob = await response.blob();
      const image = await createImageBitmap(blob);
      try {
        canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        if (type !== 'zip') {
          canvas.getContext('2d').drawImage(image, 0, 0);
          blob = null;
        }
      } finally {
        image.close();
      }
    } else canvas = await drawSlide(deck, i);
    blob ??= await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.95));
    if (!blob) throw new Error('장 이미지를 만들지 못했습니다.');
    pages.push({
      name: `slide-${String(i + 1).padStart(2, '0')}.png`,
      width: canvas.width,
      height: canvas.height,
      bytes: new Uint8Array(await blob.arrayBuffer()),
    });
  }
  if (Object.hasOwn(channels, type)) return channelPackage(type, pages, copy, deck.design.format);
  return type === 'zip' ? packZip(pages) : packPdf(pages);
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob),
    anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const options = (values, current) =>
  values
    .map(
      ([value, label]) =>
        `<option value="${value}" ${value === current ? 'selected' : ''}>${label}</option>`,
    )
    .join('');

export async function renderCarousels(
  root,
  { api, notify, source, upload, openPost, workspace, downloadMedia, mediaUrl },
) {
  const readOnly = workspace?.role === 'client';
  const reviews = (await api('/api/creative-reviews')).enabled;
  const brand = readOnly ? { terms: [], phrases: [] } : await brandSettings(api),
    terms = brand.terms;
  let deck,
    selected = 0,
    dirty = false,
    drawing = 0,
    listVersion = 0,
    busy = false;
  let pendingCreation, channel, copyByChannel, audioFile;
  function rememberCopy() {
    if (!channel || !$('[data-copy="title"]')) return;
    copyByChannel[channel] = readCopy();
  }
  function readCopy() {
    const copy = {};
    for (const key of ['title', 'caption', 'tags'])
      copy[key] = $('[data-copy="' + key + '"]').value.trim();
    copy.cover = Number($('[data-cover]').value);
    copy.fit = Boolean($('[data-fit]')?.checked);
    return copy;
  }
  function showChecks() {
    if (!$('[data-checks]')) return;
    const copy = readCopy();
    const counts =
      '제목 ' +
      [...copy.title].length +
      '자 · 본문 및 해시태그 ' +
      [...[copy.caption, copy.tags].filter(Boolean).join('\n')].length +
      '자';
    $('[data-checks]').textContent = [counts, ...copyChecks(channel, copy, deck.design.format)].join(
      ' · ',
    );
  }
  function fillCopy() {
    const copy = copyByChannel[channel] || {
      title: deck.title || deck.slides[0].heading,
      caption: deck.slides
        .map((s) => [s.heading, s.body].filter(Boolean).join('\n'))
        .filter(Boolean)
        .join('\n\n'),
      tags: '',
      cover: 0,
      fit: true,
    };
    for (const key of ['title', 'caption', 'tags']) $('[data-copy="' + key + '"]').value = copy[key];
    $('[data-cover]').value = String(Math.min(copy.cover, deck.slides.length - 1));
    $('[data-fit]').checked = copy.fit;
    $('[data-fit-wrap]').hidden = channel !== 'xiaohongshu' || deck.design.format !== 'story';
    showChecks();
  }
  function initializeExport() {
    if (reviews && deck.id) {
      const badge = document.createElement('span');
      badge.setAttribute('aria-live', 'polite');
      $('.ce-header').append(badge);
      void api('/api/creative-reviews/carousel/' + deck.id + '/status', {
        method: 'POST',
        body: { revision: deck.revision },
      })
        .then((r) => {
          if (badge.isConnected)
            badge.textContent = (dirty ? '수정 중 · ' : '') + (reviewStates[r.stage] ?? '');
        })
        .catch(() => {});
    }
    const editions = document.createElement('div');
    editions.className = 'ce-actions';
    $('.ce-header').after(editions);
    editionControls(editions, {
      api,
      kind: 'carousel',
      id: deck.id,
      readonly: readOnly,
      save: async () => {
        if (!readOnly) await persist();
        return deck;
      },
      open: async (id) => {
        edit(await api('/api/carousels/' + id), false);
      },
      notify,
    });
    fillCopy();
    const panel = $('.ce-export');
    panel.ontoggle = () => {
      if (panel.open && panel.isConnected) fillCopy();
    };
  }
  function exportControls() {
    return `${reviews ? '<div class="ce-actions"><a href="#approvals">검토·승인</a>' + (!readOnly ? '<button data-action="request">카드뉴스 승인 요청</button>' : '') + '</div>' : ''}<details class="ce-export"><summary>채널별 ZIP과 슬라이드 영상</summary>
    <div class="ce-export-grid"><section><h2>중국 채널용 ZIP</h2>
    <label>채널<select data-platform>${options(Object.entries(channels), channel)}</select></label>
    <label>제목<input data-copy="title" maxlength="3000"></label>
    <label>본문<textarea rows="3" data-copy="caption" maxlength="20000"></textarea></label>
    <label>해시태그<input data-copy="tags" placeholder="#话题" maxlength="3000"></label>
    <label>표지<select data-cover>${deck.slides.map((_, i) => '<option value="' + i + '">' + (i + 1) + '장</option>').join('')}</select></label>
    <label data-fit-wrap><input type="checkbox" data-fit> 3:4로 재배치해 받기</label>
    <p class="ce-hint" data-checks aria-live="polite"></p>
    <div class="ce-actions">${readOnly ? '' : '<button data-action="channel-ai">AI로 중국어 원고 쓰기</button>'}${reviews && !readOnly ? '<button data-action="request-channel">채널 원고·표지 승인 요청</button>' : ''}<button data-action="channel-zip">채널용 ZIP 받기</button></div></section>
    ${
      readOnly
        ? ''
        : `<section><h2>음악 슬라이드 영상</h2><label>장 길이<select data-seconds>${options(
            [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, n + '초']),
            3,
          )}</select></label>
    <label>장 넘김<select data-transition><option value="cut">바로 넘기기</option><option value="fade">어둡게 전환</option></select></label>
    <label>배경 음악<select data-music><option value="piano">잔잔한 피아노</option><option value="file">MP3·WAV 직접 선택</option><option value="none">음악 없음</option></select></label>
    <label data-music-file hidden>음악 파일 (최대 50MB)<input type="file" accept=".mp3,.wav,audio/mpeg,audio/wav,audio/x-wav" data-audio></label>
    <p class="ce-hint" data-render aria-live="polite">9:16 MP4로 받습니다. 장 이미지와 영상은 미디어에도 저장됩니다.</p>
    <button data-action="video">슬라이드 MP4 만들기</button></section>`
    }
    </div></details>`;
  }
  const $ = (selector) => root.querySelector(selector);
  const showError = (error) => {
    if (!root.isConnected) return;
    const message = error?.message || '요청을 처리하지 못했습니다.';
    const result = $('[data-errors]');
    if (result) result.textContent = message;
    notify(message);
  };
  const refreshPreview = async () => {
    const version = ++drawing;
    const preview = $('[data-preview]');
    try {
      const canvas = await drawSlide(deck, selected);
      if (version !== drawing || !preview.isConnected) return;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute(
        'aria-label',
        `${selected + 1}번째 장 미리보기. ${deck.slides[selected].heading} ${deck.slides[selected].body}`,
      );
      preview.replaceChildren(canvas);
    } catch (err) {
      if (version === drawing && preview.isConnected) preview.textContent = err.message;
    }
  };
  const setDirty = () => {
    dirty = true;
    if ($('[data-status]')) $('[data-status]').textContent = '저장할 변경 사항';
  };
  async function list() {
    const version = ++listVersion;
    const records = await api('/api/carousels');
    if (version !== listVersion || !root.isConnected) return;
    deck = null;
    dirty = false;
    drawing++;
    root.innerHTML = `<section class="ce">
      <header class="ce-header"><h1>카드뉴스</h1></header>
      <section class="ce-start"><h2>새 카드뉴스</h2>
        <label>소재 또는 원문<textarea data-source rows="5" maxlength="12000" placeholder="빈 줄로 단락을 나누면 각 단락이 한 장이 됩니다."></textarea></label>
        <div class="ce-actions"><button class="ce-main" data-action="text">원문으로 시작</button><button data-action="ai">AI로 기획</button>
          <button data-action="blank">빈 카드로 시작</button>
          <label class="ce-file">텍스트 파일 불러오기<input data-source-file type="file" accept="text/plain,text/markdown,.txt,.md"></label></div>
        <p data-errors role="alert"></p>
      </section>
      <section class="ce-collection"><h2>저장한 카드뉴스 <small>${records.length}</small></h2>
      ${
        records.length
          ? '<div class="ce-records">' +
            records
              .map(
                (record) => `<button data-record="${escapeHtml(record.id)}">
        <strong>${escapeHtml(record.title)}</strong><span>${record.slideCount}장 · ${escapeHtml(new Date(record.updatedAt).toLocaleDateString('ko-KR'))}</span></button>`,
              )
              .join('') +
            '</div>'
          : '<p class="ce-empty">저장한 카드뉴스가 없습니다.</p>'
      }</section></section>`;
    if (readOnly) $('.ce-start')?.remove();
  }
  const structure = () => {
    if (readOnly) {
      root.innerHTML = `<section class="ce"><header class="ce-header"><div><button data-action="list">← 카드뉴스 목록</button>
        <h1>${escapeHtml(deck.title)}</h1></div><div class="ce-actions"><button data-action="zip">PNG 묶음 ZIP</button><button data-action="pdf">PDF</button></div></header>
        ${exportControls()}<section class="ce-preview-panel"><div class="ce-preview" data-preview></div><div class="ce-pages" aria-label="장 선택">
        ${deck.slides.map((_, i) => `<button data-page="${i}" aria-pressed="${i === selected}">${i + 1}</button>`).join('')}</div></section><p data-errors role="alert"></p></section>`;
      initializeExport();
      if (deck.slides[selected].stock)
        $('.ce-preview-panel').append(photoCredit(deck.slides[selected].stock));
      void refreshPreview();
      return;
    }
    const slide = deck.slides[selected],
      d = deck.design;
    root.innerHTML = `<section class="ce"><header class="ce-header">
      <div><button class="ce-back" data-action="list">← 카드뉴스 목록</button><h1>카드뉴스 편집</h1></div>
      <div class="ce-actions"><span class="ce-hint" data-status aria-live="polite">${dirty ? '저장할 변경 사항' : '저장됨'}</span>
        <button data-action="compose">게시물로 사용</button><button data-action="zip">PNG 묶음 ZIP</button><button data-action="pdf">PDF</button><button class="ce-main" data-action="save">저장</button></div></header>
      <p data-errors role="alert"></p>
      <div class="banned-box" data-banned role="status" hidden></div>
      <div class="banned-box" data-phrases role="status" hidden></div>
      ${exportControls()}
      <label class="ce-title">카드뉴스 이름<input data-key="title" maxlength="120" value="${escapeHtml(deck.title)}" placeholder="카드뉴스 이름 입력"></label>
      <div class="ce-layout"><section class="ce-preview-panel">
        <div class="ce-preview" data-preview></div>
        <div class="ce-pages" aria-label="장 선택">${deck.slides.map((_, i) => `<button data-page="${i}" aria-label="${i + 1}장" aria-pressed="${i === selected}">${i + 1}</button>`).join('')}
        <button data-action="add" ${deck.slides.length >= 20 ? 'disabled' : ''}>+ 장 추가</button></div></section>
        <div class="ce-controls"><section><div class="ce-tools"><h2>${selected + 1}장 편집</h2>
          <div class="ce-actions"><button data-action="left" ${selected === 0 ? 'disabled' : ''} aria-label="앞으로 이동">←</button>
          <button data-action="right" ${selected === deck.slides.length - 1 ? 'disabled' : ''} aria-label="뒤로 이동">→</button>
          <button data-action="remove" ${deck.slides.length <= 1 ? 'disabled' : ''}>장 삭제</button></div></div>
        <label>제목<textarea rows="2" data-key="heading" maxlength="160">${escapeHtml(slide.heading)}</textarea></label>
        <label>본문<textarea rows="4" data-key="body" maxlength="640">${escapeHtml(slide.body)}</textarea></label>
        <div class="ce-actions"><label class="ce-file">사진 ${slide.image || slide.stock ? '교체' : '추가'}<input type="file" data-image="photo" accept="image/png,image/jpeg,image/webp"></label>
          ${slide.image || slide.stock ? '<button data-action="remove-photo">사진 제거</button>' : ''}</div><div data-stock-credit></div><div data-stock></div></section>
        <details class="ce-export ce-ai" data-ai-panel></details>
        <section><h2>전체 디자인</h2>
        <div class="ce-pair"><label>화면 비율<select data-design="format">${options(
          [
            ['portrait', '4:5 세로'],
            ['tall', '3:4 세로'],
            ['square', '1:1 정사각형'],
            ['story', '9:16 스토리'],
          ],
          d.format,
        )}</select></label>
          <label>글꼴<select data-design="font">${options(
            [
              ['sans', '고딕'],
              ['serif', '명조'],
            ],
            d.font,
          )}</select></label></div>
        <div class="ce-pair"><label>본문 정렬<select data-design="align">${options(
          [
            ['left', '왼쪽'],
            ['center', '가운데'],
            ['right', '오른쪽'],
          ],
          d.align || 'left',
        )}</select></label>
        <label>사진 위치<select data-design="photoPosition">${options(
          [
            ['top', '본문 위'],
            ['bottom', '본문 아래'],
          ],
          d.photoPosition || 'top',
        )}</select></label></div>
        <div class="ce-colors">${[
          ['background', '배경'],
          ['foreground', '글자'],
          ['accent', '강조'],
        ]
          .map(
            ([key, label]) =>
              `<label>${label}<input type="color" data-design="${key}" value="${escapeHtml(d[key])}"></label>`,
          )
          .join('')}</div>
        <label>브랜드 이름<input data-design="brand" maxlength="100" value="${escapeHtml(d.brand)}"></label>
        <label>모든 장 아래쪽 줄<input data-design="footer" maxlength="200" value="${escapeHtml(d.footer ?? '')}" placeholder="필수 문구 등 모든 장에 작게 넣을 글"></label>
        <div class="ce-actions"><label class="ce-file">로고 ${d.logo ? '교체' : '추가'}<input type="file" data-image="logo" accept="image/png,image/jpeg,image/webp"></label>
          ${d.logo ? '<button data-action="remove-logo">로고 제거</button>' : ''}</div></section>
        ${deck.id ? '<button class="ce-danger" data-action="delete">카드뉴스 삭제</button>' : ''}</div>
      </div></section>`;
    initializeExport();
    if (slide.stock) $('[data-stock-credit]').append(photoCredit(slide.stock));
    $('[data-stock]').append(
      stockPicker({ api, workspace, notify, mediaUrl }, async (picture) => {
        const selectedSlide = deck.slides[selected];
        if (selectedSlide !== slide || !root.isConnected) return;
        slide.stock = {
          ...picture,
          image: picture.provider === 'unsplash' ? picture.image : mediaUrl(picture.mediaId),
        };
        slide.image = '';
        setDirty();
        structure();
        notify('선택한 사진을 현재 장에 적용했습니다.');
      }),
    );
    mountCarouselAi($('[data-ai-panel]'), {
      api,
      mediaUrl,
      upload,
      importImage,
      run,
      notify,
      applyImage(image) {
        delete deck.slides[selected].stock;
        deck.slides[selected].image = image;
        setDirty();
        structure();
      },
      applyStyle(style) {
        Object.assign(deck.design, style);
        setDirty();
        structure();
        notify('템플릿을 전체 장에 적용했습니다.');
      },
    });
    audioFile = undefined;
    void refreshPreview();
    showBanned();
  };
  // Each warning line opens the card and selects the text, as Posteady's card editor does.
  function showBanned() {
    const box = $('[data-banned]');
    if (!box || !deck) return;
    const at = (index, selector) => (match) => {
      if (index !== null && index !== selected) {
        selected = index;
        structure();
      }
      selectText($(selector), match);
    };
    // Posteady checks the text on each card. The export copy starts as a copy of the cards, so
    // checking it too would report every word twice.
    const sections = [
      ...deck.slides.flatMap((slide, i) => [
        { label: i + 1 + '장 제목', text: slide.heading, jump: at(i, '[data-key="heading"]') },
        { label: i + 1 + '장 본문', text: slide.body, jump: at(i, '[data-key="body"]') },
      ]),
      { label: '브랜드 이름', text: deck.design.brand ?? '', jump: at(null, '[data-design="brand"]') },
    ];
    paintBanned(box, checkSections(terms, sections), '줄을 누르면 해당 글로 이동합니다. 금칙어가 있어도 저장과 내보내기는 막지 않습니다.');
    paintPhrases($('[data-phrases]'), deckProblems(deck, brand.phrases), (p) => {
      selected = p.index;
      structure();
      $('[data-key="body"]').focus();
    });
  }
  const edit = (record, changed) => {
    selected = 0;
    deck = record;
    dirty = changed;
    pendingCreation = null;
    channel = 'douyin';
    copyByChannel = {};
    structure();
  };
  root.oninput = (event) => {
    const target = event.target;
    if (!deck || !('value' in target) || busy) return;
    const { key, design } = target.dataset;
    if (target.hasAttribute('data-copy')) {
      rememberCopy();
      showChecks();
      return;
    }
    if (key === 'title') deck.title = target.value;
    else if (['heading', 'body'].includes(key)) deck.slides[selected][key] = target.value;
    else if (design) deck.design[design] = target.value;
    else return;
    setDirty();
    showBanned();
    if (key !== 'title') void refreshPreview();
  };
  const run = async (action) => {
    if (busy) return;
    busy = true;
    root.inert = true;
    root.setAttribute('aria-busy', 'true');
    if ($('[data-errors]')) $('[data-errors]').textContent = '';
    try {
      await action();
    } catch (err) {
      showError(err);
    } finally {
      busy = false;
      root.inert = false;
      root.removeAttribute('aria-busy');
    }
  };
  root.onchange = (event) => {
    const target = event.target;
    if (target.hasAttribute('data-platform')) {
      rememberCopy();
      channel = target.value;
      fillCopy();
      return;
    }
    if (target.hasAttribute('data-fit') || target.hasAttribute('data-cover')) {
      rememberCopy();
      showChecks();
      return;
    }
    if (target.hasAttribute('data-music')) {
      $('[data-music-file]').hidden = target.value !== 'file';
      return;
    }
    const file = target.files?.[0];
    if (target.hasAttribute('data-audio')) {
      audioFile = file;
      return;
    }
    if (!file) return;
    void run(async () => {
      if (target.hasAttribute('data-source-file')) {
        if (file.size > 100000) throw new Error('12,000자 이하의 텍스트 파일을 선택하세요.');
        const source = (await file.text()).replace(/^\uFEFF/, '');
        if (source.length > 12000) throw new Error('원문을 12,000자 이하로 나누어 주세요.');
        $('[data-source]').value = source;
      } else if (target.dataset.image) {
        const logo = target.dataset.image === 'logo',
          url = await importImage(file, logo);
        if (logo) deck.design.logo = url;
        else {
          delete deck.slides[selected].stock;
          deck.slides[selected].image = url;
        }
        setDirty();
        structure();
      }
      target.value = '';
    });
  };
  async function persist() {
    if (dirty || !deck.id) {
      const path = '/api/carousels' + (deck.id ? '/' + deck.id : '');
      let payload = deck;
      if (!deck.id) {
        const content = JSON.stringify(deck);
        if (pendingCreation?.content !== content) pendingCreation = { content, id: crypto.randomUUID() };
        payload = { ...deck, requestId: pendingCreation.id };
      }
      deck = await api(path, { method: deck.id ? 'PUT' : 'POST', body: payload });
      pendingCreation = null;
      dirty = false;
    }
  }
  async function savePages(progress, layout = 'base') {
    const media = [];
    const existing = deck.id
      ? (
          await api(
            '/api/creative-reviews/carousel/' +
              deck.id +
              '/pages?layout=' +
              layout +
              '&revision=' +
              deck.revision,
          )
        ).pages
      : [];
    for (let i = 0; i < deck.slides.length; i++) {
      if (!root.isConnected) return null;
      const cached = existing.find((p) => p.slide === i);
      if (cached) {
        media.push({ type: 'image', mediaId: cached.id });
        continue;
      }
      progress.textContent = i + 1 + '/' + deck.slides.length + '장 저장 중';
      const canvas = await drawSlide(
        layout === 'tall' ? { ...deck, design: { ...deck.design, format: 'tall' } } : deck,
        i,
      );
      const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!png) throw new Error(i + 1 + '장의 PNG를 생성하지 못했습니다.');
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await png.arrayBuffer()))]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const name =
        (deck.title || '카드뉴스').replace(/[<>:"/\\|?*]/g, '_') +
        ' - ' +
        String(i + 1).padStart(2, '0') +
        '.png';
      const saved = await upload(
        new File([png], name, { type: 'image/png' }),
        hash,
        deck.id ? { deck: deck.id, revision: deck.revision, slide: i, layout } : undefined,
      );
      media.push({ type: 'image', mediaId: saved.id });
    }
    return media;
  }
  root.onclick = (event) => {
    const button = event.target.closest('button');
    if (!button || !root.contains(button)) return;
    void run(async () => {
      const { action, page, record } = button.dataset;
      let approvedDeck, approvedCopy;
      // Missing required phrases are confirmed before any save, approval, charge or download.
      const output = {
        zip: '그래도 내려받기',
        pdf: '그래도 내려받기',
        'channel-zip': '그래도 내려받기',
        video: '그래도 내려받기',
        compose: '그래도 게시물 만들기',
      }[action];
      if (output && !readOnly && !(await confirmPhrases(deckProblems(deck, brand.phrases), output))) return;
      if (['zip', 'pdf', 'channel-zip', 'request', 'request-channel', 'video'].includes(action)) {
        const enabled = (await api('/api/creative-reviews')).enabled;
        if (enabled || action === 'video') await persist();
        if (['zip', 'pdf', 'channel-zip'].includes(action)) await api('/api/billing/download');
        if (enabled && action !== 'video') {
          const request = action.startsWith('request'),
            localized = action === 'request-channel' || action === 'channel-zip';
          if (request) {
            await savePages(
              $('[data-status]') ?? $('[data-errors]'),
              localized && channel === 'xiaohongshu' && readCopy().fit && deck.design.format === 'story'
                ? 'tall'
                : 'base',
            );
          }
          const args = {
            revision: deck.revision,
            ...(localized && { variant: channel, ...readCopy() }),
          };
          const checked = request
            ? await api('/api/creative-reviews/carousel/' + deck.id + '/request', {
                method: 'POST',
                body: args,
              })
            : await approvedExport(api, 'carousel', deck.id, args);
          if (request) {
            notify('현재 판의 검토·승인을 요청했습니다.');
            return;
          }
          approvedDeck = checked.deck;
          approvedCopy = checked.details;
        }
      }
      if (record) {
        edit(await api('/api/carousels/' + encodeURIComponent(record)), false);
        return;
      }
      if (page !== undefined) {
        selected = Number(page);
        structure();
        return;
      }
      if (action === 'list') {
        if (!dirty || window.confirm('저장하지 않은 수정을 닫고 목록으로 갈까요?')) await list();
        return;
      }
      if (action === 'blank') {
        edit(newDeck(), true);
        return;
      }
      if (action === 'ai' || action === 'text') {
        const source = $('[data-source]').value.trim();
        if (!source) throw new Error('원문 또는 주제를 먼저 입력하세요.');
        edit(
          await api('/api/carousels/generate', { method: 'POST', body: { mode: action, source } }),
          true,
        );
        return;
      }
      if (action === 'channel-ai') {
        const generated = await api('/api/carousels/export-copy', {
          method: 'POST',
          body: {
            channel,
            language: '简体中文',
            slides: deck.slides.map(({ heading, body }) => ({ heading, body })),
          },
        });
        if (!root.isConnected) return;
        copyByChannel[channel] = { ...readCopy(), ...generated };
        fillCopy();
        return;
      }
      if (action === 'channel-zip') {
        const blob = await exportDeck(approvedDeck ?? deck, channel, approvedCopy ?? readCopy());
        if (approvedDeck)
          await api('/api/creative-reviews/carousel/' + deck.id + '/check', {
            method: 'POST',
            body: { revision: deck.revision, variant: channel, ...approvedCopy },
          });
        download(
          blob,
          (deck.title || '카드뉴스').replace(/[<>:"/\\|?*]/g, '_') + '-' + channel + '.zip',
        );
        notify('표지와 원고를 담은 ZIP을 만들었습니다.');
        return;
      }
      if (action === 'video') {
        const progress = $('[data-render]'),
          soundtrack = $('[data-music]').value;
        const body = {
          title: deck.title.trim() || '카드뉴스',
          seconds: Number($('[data-seconds]').value),
          transition: $('[data-transition]').value,
          soundtrack,
        };
        try {
          if (soundtrack === 'file') {
            if (!audioFile || audioFile.size > 50 * 1024 ** 2 || !/\.(mp3|wav)$/iu.test(audioFile.name))
              throw new Error('50MB 이하의 MP3 또는 WAV 파일을 선택하세요.');
            progress.textContent = '배경 음악 저장 중';
            const mime = /\.wav$/iu.test(audioFile.name) ? 'audio/wav' : 'audio/mpeg';
            const hash = [
              ...new Uint8Array(await crypto.subtle.digest('SHA-256', await audioFile.arrayBuffer())),
            ]
              .map((b) => b.toString(16).padStart(2, '0'))
              .join('');
            const audio = await upload(new File([audioFile], audioFile.name, { type: mime }), hash);
            body.audioId = audio.id;
          }
          const media = await savePages(progress);
          if (!media || !root.isConnected) return;
          progress.textContent = '9:16 영상을 만드는 중…';
          const output = await api('/api/carousels/export-video', {
            method: 'POST',
            body: {
              ...body,
              ...(deck.id && { deckId: deck.id, revision: deck.revision }),
              pageIds: media.map((m) => m.mediaId),
            },
          });
          if (!root.isConnected) return;
          if ((await api('/api/creative-reviews')).enabled) {
            await api('/api/creative-reviews/video/' + output.id + '/request', {
              method: 'POST',
              body: {},
            });
            progress.textContent =
              '완성 영상의 승인을 요청했습니다. 검토·승인에서 확인한 뒤 미디어에서 받을 수 있습니다.';
            return;
          }
          downloadMedia(output.id, output.name);
          progress.textContent = '영상이 완성되었습니다. 미디어에서 다시 받을 수 있습니다.';
        } catch (err) {
          progress.textContent = '설정을 확인하고 다시 시도하세요.';
          throw err;
        }
        return;
      }
      if (action === 'save' || action === 'compose') {
        if (!deck.title.trim()) {
          if (action === 'save') throw new Error('카드뉴스 이름을 입력하세요.');
          deck.title = deck.slides[0].heading.trim().slice(0, 120) || '카드뉴스';
        }
        await persist();
        structure();
        if (action === 'save') {
          notify('카드뉴스를 저장했습니다.');
          return;
        }
        const media = await savePages($('[data-status]'));
        if (media && root.isConnected) {
          notify(media.length + '장을 게시물에 첨부했습니다.');
          openPost({
            title: deck.title,
            // Caption phrases go at the end of the post text.
            text: placeInText(deck.slides[0].heading, brand.phrases.filter((p) => p.at === 'caption')),
            targets: [{ channel: 'instagram', media }],
            status: 'draft',
          });
        }
        return;
      }
      if (action === 'delete') {
        if (window.confirm('이 카드뉴스를 삭제할까요?')) {
          await api('/api/carousels/' + deck.id, {
            method: 'DELETE',
            body: { revision: deck.revision },
          });
          await list();
        }
        return;
      }
      if (action === 'zip' || action === 'pdf') {
        const filename = (deck.title.trim() || '카드뉴스').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
        const blob = await exportDeck(approvedDeck ?? deck, action);
        if (approvedDeck)
          await api('/api/creative-reviews/carousel/' + deck.id + '/check', {
            method: 'POST',
            body: { revision: deck.revision },
          });
        download(blob, filename + '.' + action);
        notify('내보낼 파일을 만들었습니다.');
        return;
      }
      if (action === 'add') {
        deck.slides.splice(++selected, 0, blankSlide());
      } else if (action === 'remove') {
        if (!window.confirm(`${selected + 1}장을 삭제할까요?`)) return;
        deck.slides.splice(selected, 1);
        selected = Math.min(selected, deck.slides.length - 1);
      } else if (action === 'left' || action === 'right') {
        const next = selected + (action === 'left' ? -1 : 1);
        [deck.slides[next], deck.slides[selected]] = [deck.slides[selected], deck.slides[next]];
        selected = next;
      } else if (action === 'remove-photo') {
        delete deck.slides[selected].stock;
        deck.slides[selected].image = '';
      } else if (action === 'remove-logo') deck.design.logo = '';
      else return;
      setDirty();
      structure();
    });
  };
  await list();
  if (source && $('[data-source]')) $('[data-source]').value = source.slice(0, 12000);
}
