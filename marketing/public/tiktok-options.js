import { button, el, field, muted, option } from './ui.js';
import { isTikTokPhoto, tiktokPrivacy } from './tiktok-post.js';

export function clearTikTokConsent(target, root) {
  if (target?.channel !== 'tiktok' || !target.options) return;
  target.options.consent = false;
  for (const box of root?.querySelectorAll('[data-tiktok-consent]') ?? []) {
    if (box.dataset.tiktokConsent === target.accountId) box.checked = false;
  }
}

export function tikTokControls(target, ctx, editable, cache, refresh) {
  const box = el('section', { className: 'post-video-options' });
  const opts = (target.options ??= {}),
    photo = isTikTokPhoto(target);
  const changed = () => {
    clearTikTokConsent(target, box);
    refresh();
  };
  const select = (label, values, value, save) => {
    const input = el(
      'select',
      { className: 'post-control', disabled: !editable, 'aria-label': label },
      values.map(([k, v]) => option(k, v)),
    );
    input.value = value;
    input.onchange = () => {
      save(input.value);
      changed();
    };
    return field(label, input);
  };
  function check(label, checked, update, locked = false) {
    const input = el('input', { type: 'checkbox', checked, disabled: !editable || locked });
    input.onchange = () => {
      update(input.checked);
      changed();
    };
    return el('label', { className: 'post-check' }, input, label);
  }
  box.append(el('h3', {}, photo ? '사진 발행 설정' : '동영상 발행 설정'));
  if (photo) {
    const title = el('input', {
      className: 'post-control',
      maxLength: 90,
      disabled: !editable,
      value: opts.photoTitle || '',
    });
    title.oninput = () => {
      opts.photoTitle = title.value;
      changed();
    };
    box.append(field('TikTok 사진 제목', title));
    if (target.media?.length) {
      box.append(
        select(
          '표지 사진',
          target.media.map((_, i) => [i, i + 1 + '번째 사진']),
          opts.coverIndex ?? 0,
          (v) => {
            opts.coverIndex = Number(v);
          },
        ),
      );
    }
    box.append(
      check('TikTok 추천 음악 자동 추가', opts.autoAddMusic === true, (v) => {
        opts.autoAddMusic = v;
      }),
    );
  }
  if (!target.accountId) {
    box.append(muted('TikTok 계정을 연결하면 이 계정의 공개 범위와 댓글 설정을 선택할 수 있습니다.'));
    return box;
  }
  const details = el('div', { className: 'post-video-options' });
  box.append(details);
  async function load(force) {
    details.replaceChildren(muted('계정의 발행 설정을 불러오는 중입니다.'));
    try {
      if (force || !cache.has(target.accountId))
        cache.set(
          target.accountId,
          ctx.api('/api/accounts/' + encodeURIComponent(target.accountId) + '/video-options'),
        );
      const policy = await cache.get(target.accountId);
      if (editable && policy.commentDisabled && opts.disableComment === false) {
        opts.disableComment = true;
        changed();
      }
      if (editable && opts.privacyLevel && !policy.privacyLevels.includes(opts.privacyLevel)) {
        delete opts.privacyLevel;
        changed();
      }
      function draw() {
        const branded = opts.brandContentToggle === true,
          organic = opts.brandOrganicToggle === true;
        const publicOrFriends = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS'];
        const choices = policy.privacyLevels.filter((v) => !branded || publicOrFriends.includes(v));
        details.replaceChildren(
          el('strong', {}, policy.displayName ?? 'TikTok'),
          select(
            '공개 범위',
            [['', '선택해 주세요'], ...choices.map((v) => [v, tiktokPrivacy[v]])],
            opts.privacyLevel ?? '',
            (v) => {
              if (v) opts.privacyLevel = v;
              else delete opts.privacyLevel;
              draw();
            },
          ),
        );
        const interactions = [['disableComment', 'commentDisabled', '댓글 허용']];
        if (!photo)
          interactions.push(
            ['disableDuet', 'duetDisabled', '듀엣 허용'],
            ['disableStitch', 'stitchDisabled', '이어찍기 허용'],
          );
        for (const [key, lock, label] of interactions)
          details.append(
            check(
              label,
              !policy[lock] && opts[key] === false,
              (v) => {
                opts[key] = !v;
              },
              policy[lock],
            ),
          );
        const disclose = opts.discloseContent ?? (branded || organic);
        details.append(
          check('홍보 콘텐츠 공개', disclose, (v) => {
            opts.discloseContent = v;
            if (!v) {
              opts.brandContentToggle = false;
              opts.brandOrganicToggle = false;
            }
            draw();
          }),
        );
        if (disclose) {
          details.append(
            check('내 브랜드 홍보', organic, (v) => {
              opts.brandOrganicToggle = v;
              draw();
            }),
            check(
              '제3자 브랜드 유료 홍보',
              branded,
              (v) => {
                opts.brandContentToggle = v;
                draw();
              },
              !!opts.privacyLevel && !publicOrFriends.includes(opts.privacyLevel),
            ),
            muted(
              branded
                ? 'TikTok에 유료 파트너십으로 표시됩니다.'
                : organic
                  ? 'TikTok에 홍보 콘텐츠로 표시됩니다.'
                  : '홍보 유형을 한 개 이상 선택하세요. 유료 파트너십은 전체 공개 또는 친구 공개로 게시할 수 있습니다.',
            ),
          );
        }
        details.append(
          check('AI로 생성한 콘텐츠', opts.containsSyntheticMedia === true, (v) => {
            opts.containsSyntheticMedia = v;
          }),
        );
        const legal = (href, name) => el('a', { href, target: '_blank', rel: 'noreferrer' }, name);
        const consent = el('input', {
          type: 'checkbox',
          checked: opts.consent === true,
          disabled: !editable,
          'data-tiktok-consent': target.accountId,
          onchange: (e) => {
            opts.consent = e.target.checked;
            refresh();
          },
        });
        details.append(
          el(
            'label',
            { className: 'post-check' },
            consent,
            '계정 게시 및 ',
            branded
              ? [
                  legal(
                    'https://www.tiktok.com/legal/page/global/bc-policy/en',
                    'TikTok 브랜드 콘텐츠 정책',
                  ),
                  '과 ',
                ]
              : null,
            legal(
              'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en',
              '음악 사용 조건',
            ),
            '에 동의합니다.',
          ),
          muted('발행을 요청하면 TikTok 처리 후 프로필에 표시됩니다. 몇 분 이상 걸릴 수 있습니다.'),
        );
        if (!photo && policy.maxDurationSeconds)
          details.append(muted('계정의 최대 영상 길이 ' + policy.maxDurationSeconds + '초'));
        details.append(button('계정 옵션 새로고침', () => load(true)));
      }
      draw();
    } catch (error) {
      details.replaceChildren(
        el('p', { className: 'post-error' }, error.message),
        button('다시 불러오기', () => load(true)),
      );
    }
  }
  load(false);
  return box;
}
