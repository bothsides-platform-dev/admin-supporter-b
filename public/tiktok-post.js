export const tiktokPrivacy = {
  SELF_ONLY: '나만 보기',
  MUTUAL_FOLLOW_FRIENDS: '서로 팔로우하는 친구',
  FOLLOWER_OF_CREATOR: '팔로워',
  PUBLIC_TO_EVERYONE: '전체 공개',
};

export function isTikTokPhoto(target) {
  return (
    target?.channel === 'tiktok' &&
    (target.options?.postType
      ? target.options.postType === 'photo'
      : target.media?.[0]?.type === 'image')
  );
}

export function tiktokSettingsIssue(target) {
  const files = target.media ?? [],
    o = target.options ?? {};
  if (isTikTokPhoto(target)) {
    if (!files.length || files.length > 35 || files.some((f) => f.type !== 'image'))
      return 'TikTok 사진 게시물에는 JPEG 또는 WebP 사진 1~35장을 첨부해 주세요.';
    const cover = o.coverIndex ?? 0;
    if (!Number.isInteger(cover) || cover < 0 || cover >= files.length)
      return '첨부한 사진 중 표지를 선택해 주세요.';
    if ((o.photoTitle ?? '').length > 90) return 'TikTok 사진 제목은 90자까지 입력할 수 있습니다.';
  } else if (files.length !== 1 || !files[0].mediaId || files[0].type !== 'video') {
    return 'TikTok 동영상은 라이브러리에서 한 개를 선택해 주세요.';
  }
  if (o.discloseContent && !o.brandContentToggle && !o.brandOrganicToggle)
    return '홍보 콘텐츠 유형을 선택해 주세요.';
  if (o.brandContentToggle && !['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS'].includes(o.privacyLevel))
    return '유료 파트너십은 전체 공개 또는 서로 팔로우하는 친구에게 게시할 수 있습니다.';
  if (!Object.hasOwn(tiktokPrivacy, o.privacyLevel ?? '') || o.consent !== true)
    return 'TikTok 공개 범위를 선택하고 게시에 동의해 주세요.';
  return '';
}
