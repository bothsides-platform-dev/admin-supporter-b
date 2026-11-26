import { affiliateTarget, disclosedTarget } from './coupang.js';
import { isTikTokPhoto, tiktokSettingsIssue } from './tiktok-post.js';

export const channels = {
  threads: { name: 'Threads', chainLimit: 15, limit: 500, icon: '@' },
  linkedin: { name: 'LinkedIn', limit: 3000, icon: 'in' },
  instagram: { name: 'Instagram', limit: 2200, icon: '◎' },
  x: { name: 'X', chainLimit: 25, limit: 280, icon: '𝕏' },
  facebook: { name: 'Facebook', limit: 63206, icon: 'f' },
  tiktok: { name: 'TikTok', limit: 2200, icon: '♪' },
  youtube: { name: 'YouTube', limit: 5000, icon: '▶' },
};

const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });

export const metaTypeNames = { feed: '피드', story: '스토리', reel: '릴스' };
export function collaboratorsIssue(handles,kind,owner) {
  if(handles===undefined) return '';
  if(!Array.isArray(handles) || handles.length>3) return 'Instagram 공동 작업자는 최대 3명까지 초대할 수 있습니다.';
  if(handles.length && kind==='story') return 'Instagram 스토리에는 공동 작업자를 초대할 수 없습니다.';
  if(handles.some(h=>typeof h!=='string'||!/^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9._]{1,30}$/i.test(h))) return '공동 작업자의 Instagram 사용자 이름을 확인해 주세요.';
  const unique=new Set(handles.map(h=>h.toLowerCase()));
  if(unique.size!==handles.length) return '같은 Instagram 공동 작업자를 두 번 지정할 수 없습니다.';
  if(owner && unique.has(owner.toLowerCase())) return '게시하는 계정은 공동 작업자로 초대할 수 없습니다.';
  return '';
}
export function metaType(target) {
  return (
    target.options?.postType ||
    (target.channel === 'instagram' && target.media?.length === 1 && target.media[0].type === 'video'
      ? 'reel'
      : 'feed')
  );
}
export function metaFormatIssue(target) {
  const kind = metaType(target),
    files = target.media ?? [];
  if (!Object.hasOwn(metaTypeNames, kind)) return '채널 게시 유형을 확인해 주세요.';
  if (target.channel==='instagram') {
    const issue=collaboratorsIssue(target.options?.collaborators,kind);
    if(issue) return issue;
  }
  if (kind === 'story' && (files.length !== 1 || !['image', 'video'].includes(files[0].type)))
    return '스토리에는 사진 또는 동영상 한 개를 첨부해 주세요.';
  if (kind === 'reel' && (files.length !== 1 || files[0].type !== 'video'))
    return '릴스에는 동영상 한 개를 첨부해 주세요.';
  return '';
}

// The comment APIs document no length limit, so these are conservative local caps
// (Instagram's caption limit and LinkedIn's in-app comment limit). Stories, private and
// made-for-kids videos cannot receive comments.
export const firstCommentLimits = { instagram: 2200, facebook: 8000, youtube: 10000, linkedin: 1250 };
export function firstCommentIssue(target) {
  const value = target.options?.firstComment;
  if (value === undefined) return '';
  const name = channels[target.channel].name;
  if (!Object.hasOwn(firstCommentLimits, target.channel)) return name + '에는 첫 댓글을 예약할 수 없습니다.';
  if (typeof value !== 'string' || !value.trim()) return '첫 댓글 내용을 입력해 주세요.';
  if (['instagram', 'facebook'].includes(target.channel) && metaType(target) === 'story')
    return '스토리에는 첫 댓글을 달 수 없습니다.';
  if (target.channel === 'youtube' && target.options?.madeForKids === true)
    return '아동용 동영상에는 첫 댓글을 달 수 없습니다.';
  if (target.channel === 'youtube' && target.options?.privacyStatus === 'private')
    return '비공개 동영상에는 첫 댓글을 달 수 없습니다. 공개 또는 일부 공개를 선택하세요.';
  const limit = firstCommentLimits[target.channel];
  if ([...value].length > limit)
    return name + ' 첫 댓글은 ' + limit.toLocaleString('ko-KR') + '자까지 입력할 수 있습니다.';
  return '';
}

export function characterCount(channel, value) {
  if (channel === 'youtube') return new TextEncoder().encode(value).length;
  if (channel === 'tiktok') return value.length;
  if (channel !== 'x') return [...value].length;
  // URLs are shortened by X. Count CJK and emoji using their weighted length.
  const withoutLinks = value
    .normalize('NFC')
    .replace(/https?:\/\/[^\s<>"']*[^\s<>"'.,!?;:)]/giu, 'a'.repeat(23));
  let length = 0;
  for (const { segment } of graphemes.segment(withoutLinks)) {
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(segment)) {
      length += 2;
      continue;
    }
    for (const char of segment) {
      const point = char.codePointAt(0);
      const single =
        point <= 0x10ff ||
        (point >= 0x2000 && point <= 0x200d) ||
        (point >= 0x2010 && point <= 0x201f) ||
        (point >= 0x2032 && point <= 0x2037);
      length += single ? 1 : 2;
    }
  }
  return length;
}

export const xMediaTypes = {
  'image/jpeg': 'image',
  'image/png': 'image',
  'image/webp': 'image',
  'image/gif': 'gif',
  'video/mp4': 'video',
  'video/quicktime': 'video',
  'video/webm': 'video',
};

export function xMediaIssue(files = []) {
  if (files.some((file) => !file.mediaId || !['image', 'gif', 'video'].includes(file.type)))
    return '워크스페이스 라이브러리에서 사진, GIF 또는 동영상을 선택해 주세요.';
  if (files.length > 4 || (files.length > 1 && files.some((file) => file.type !== 'image')))
    return '사진 최대 4장, GIF 한 개 또는 동영상 한 개를 첨부해 주세요.';
  if (new Set(files.map((file) => file.mediaId)).size !== files.length)
    return '같은 파일을 한 글에 두 번 첨부할 수 없습니다.';
  return '';
}

export function targetIssue(target, sharedText, disclosureMode) {
  if (!(target.text ?? sharedText).trim() && !target.media?.length)
    return channels[target.channel].name + ' 원고나 미디어를 입력해 주세요.';
  if (
    disclosureMode &&
    ['instagram', 'facebook'].includes(target.channel) &&
    metaType(target) === 'story' &&
    affiliateTarget(target, sharedText)
  )
    return '스토리에는 원고가 표시되지 않습니다. 쿠팡 파트너스 링크와 대가성 문구는 피드 또는 릴스에서 게시하세요.';
  target = disclosedTarget(target, sharedText, disclosureMode);
  const commentIssue = firstCommentIssue(target);
  if (commentIssue) return commentIssue;
  const { name } = channels[target.channel];
  const limit = isTikTokPhoto(target) ? 4000 : channels[target.channel].limit;
  const text = target.text ?? sharedText;
  const meta = ['facebook', 'instagram'].includes(target.channel);
  if (meta) {
    const issue = metaFormatIssue(target);
    if (issue) return issue;
  }
  if (!(meta && metaType(target) === 'story') && characterCount(target.channel, text) > limit)
    return (
      name +
      ' 원고가 ' +
      limit.toLocaleString('ko-KR') +
      (target.channel === 'youtube' ? '바이트' : '자') +
      ' 한도를 넘었습니다.'
    );
  for (const [index, part] of (target.options?.replies ?? []).entries()) {
    if (!part.text.trim() && !part.media?.length)
      return name + ' ' + (index + 2) + '번째 글에 원고나 미디어를 입력해 주세요.';
    if (characterCount(target.channel, part.text) > limit)
      return name + ' ' + (index + 2) + '번째 원고가 ' + limit + '자 한도를 넘었습니다.';
  }
  if (target.channel === 'x') {
    for (const [i, part] of [target, ...(target.options?.replies ?? [])].entries()) {
      const issue = xMediaIssue(part.media);
      if (issue) return 'X ' + (i + 1) + '번째 글 · ' + issue;
    }
  }
  if (target.channel === 'linkedin' && target.media?.length) {
    const files = target.media;
    if (files.some((f) => !f.mediaId || !['image', 'gif', 'document','video'].includes(f.type)))
      return 'LinkedIn 첨부 파일은 라이브러리에서 사진, MP4 영상 또는 PDF를 선택해 주세요.';
    if (files.length > 20 || (files.length > 1 && files.some((f) => ['document','video'].includes(f.type))))
      return 'LinkedIn에는 이미지 최대 20개, MP4 영상 한 개 또는 PDF 한 개를 첨부해 주세요.';
  }
  if (['instagram', 'tiktok', 'youtube'].includes(target.channel) && !target.media?.length) {
    return name + ' 발행에는 미디어가 필요합니다.';
  }
  if (target.channel === 'tiktok') return tiktokSettingsIssue(target);
  if (target.channel === 'youtube' && (target.media.length !== 1 || target.media[0].type !== 'video')) {
    return 'YouTube에는 영상 한 개를 첨부해 주세요.';
  }
  return '';
}
