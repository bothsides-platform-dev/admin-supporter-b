import { openAsBlob } from 'node:fs';
import { join } from 'node:path';
import { fail } from './common.js';
import { linkedinVideoSize,publishLinkedInVideo } from './linkedin-video.js';

const rest = 'https://api.linkedin.com/rest/';
const roles = new Set([
  'ADMINISTRATOR',
  'CONTENT_ADMINISTRATOR',
  'CONTENT_ADMIN',
  'DIRECT_SPONSORED_CONTENT_POSTER',
]);
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/gif']);

export function organizationSelector(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  const url = URL.parse(value);
  if (/^[\w-]{1,120}$/.test(value)) return value;
  const path =
    url?.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    /^(?:[a-z]{2,3}\.)?linkedin\.com$/.test(url.hostname) &&
    /^\/company\/([\w-]{1,120})(?:\/.*)?$/.exec(url.pathname);
  if (!path) fail(400, 'LinkedIn 회사 페이지 주소 또는 회사 ID를 입력해 주세요.');
  return path[1];
}

export function linkedinHeaders(ctx, token) {
  return {
    Authorization: 'Bearer ' + token,
    'Linkedin-Version': ctx.env.LINKEDIN_VERSION || '202611',
    'X-Restli-Protocol-Version': '2.0.0',
  };
}

async function request(ctx, url, options, label, publishing = false) {
  const result = await ctx.request(url, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(120000),
  });
  if (!result.ok)
    fail(
      publishing && result.status >= 500 ? 502 : 409,
      'LinkedIn ' + label + ' 요청이 거절되었습니다 (HTTP ' + result.status + ').',
    );
  return result;
}

export async function organizationProfile(ctx, data, selector) {
  if (ctx.env.LINKEDIN_ORGANIZATIONS !== '1') fail(403, '회사 페이지 연결이 활성화되지 않았습니다.');
  if (typeof data.access_token !== 'string' || !data.access_token)
    fail(502, 'LinkedIn 액세스 토큰을 받지 못했습니다.');
  if (typeof data.scope === 'string') {
    const granted = new Set(data.scope.split(/[ ,]+/));
    if (!granted.has('rw_organization_admin') || !granted.has('w_organization_social'))
      fail(403, 'LinkedIn 회사 페이지 조회와 게시 권한을 함께 승인해 주세요.');
  }
  const opts = { headers: linkedinHeaders(ctx, data.access_token) };
  const numeric = /^\d+$/.test(selector);
  const lookup = numeric
    ? 'organizationsLookup?ids=List(' + selector + ')'
    : 'organizations?q=vanityName&vanityName=' + encodeURIComponent(selector);
  const response = await (await request(ctx, rest + lookup, opts, '회사 조회')).json();
  const org = numeric
    ? response.results?.[selector]
    : response.elements?.find((e) => e.vanityName?.toLowerCase() === selector.toLowerCase());
  if (!org || !/^\d+$/.test(String(org.id)) || (numeric && String(org.id) !== selector))
    fail(404, 'LinkedIn에서 선택한 회사를 찾을 수 없습니다.');
  const id = 'urn:li:organization:' + org.id;
  let start = 0;
  for (;;) {
    const page = await (
      await request(
        ctx,
        rest + 'organizationAcls?q=roleAssignee&state=APPROVED&count=100&start=' + start,
        opts,
        '페이지 권한 조회',
      )
    ).json();
    if (
      page.elements?.some(
        (row) => row.organizationTarget === id && row.state === 'APPROVED' && roles.has(row.role),
      )
    )
      return { id, name: org.localizedName || org.vanityName || String(org.id), token: data };
    if (!page.paging?.links?.some((link) => link.rel === 'next')) break;
    const count = Number(page.paging.count);
    if (!Number.isSafeInteger(count) || count < 1 || Number(page.paging.start) !== start)
      fail(502, 'LinkedIn 페이지 권한 목록을 확인할 수 없습니다.');
    start += count;
  }
  fail(403, '선택한 LinkedIn 회사 페이지에서 게시할 권한이 없습니다.');
}

function selectedAssets(db, workspaceId, target) {
  const media = target.media ?? [];
  const assets = media.map((file) => {
    if (!file.mediaId) fail(409, 'LinkedIn 첨부 파일은 워크스페이스 라이브러리에서 선택해 주세요.');
    const row = db
      .prepare('SELECT id,mime,name,size FROM media WHERE workspace_id=? AND id=?')
      .get(workspaceId, file.mediaId);
    if (!row) fail(409, 'LinkedIn 첨부 파일을 라이브러리에서 찾을 수 없습니다.');
    const document = row.mime === 'application/pdf' && file.type === 'document';
    const video = row.mime==='video/mp4' && file.type==='video';
    if (
      !document && !video &&
      !(imageTypes.has(row.mime) && file.type === (row.mime === 'image/gif' ? 'gif' : 'image'))
    )
      fail(409, 'LinkedIn 첨부 파일은 JPG, PNG, GIF, MP4 또는 PDF를 선택해 주세요.');
    if(video && !linkedinVideoSize(row.size))fail(409,'LinkedIn MP4는 75KB~5GB 파일을 선택하세요.');
    if (document && row.size > 100 * 1024 * 1024) fail(409, 'LinkedIn PDF는 최대 100MB입니다.');
    return { ...row, kind: video?'video':document ? 'document' : 'image' };
  });
  if (assets.length > 20 || (assets.length > 1 && assets.some((a) => a.kind !== 'image')))
    fail(409, 'LinkedIn에는 이미지 최대 20개, MP4 한 개 또는 PDF 한 개를 첨부해 주세요.');
  return assets;
}

export function linkedinTargetIssue(db, workspaceId, target, text) {
  try {
    const assets = selectedAssets(db, workspaceId, target);
    if (!assets.length && !(target.text ?? text)?.trim())
      return 'LinkedIn 원고나 미디어를 입력해 주세요.';
    return '';
  } catch (error) {
    if (error.status) return error.message;
    throw error;
  }
}

async function upload(ctx, item, author, auth) {
  const file = await openAsBlob(join(ctx.dataDir, 'media', item.id), { type: item.mime });
  const head = Buffer.from(await file.slice(0, 8).arrayBuffer());
  const signatures = {
    'image/png': '89504e470d0a1a0a',
    'image/jpeg': 'ffd8ff',
    'image/gif': '47494638',
    'application/pdf': '255044462d',
  };
  if (file.size !== item.size || !head.toString('hex').startsWith(signatures[item.mime]))
    fail(409, 'LinkedIn 첨부 파일의 내용과 파일 형식이 일치하지 않습니다.');
  const init = await request(
    ctx,
    rest + item.kind + 's?action=initializeUpload',
    {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
    },
    '첨부 등록',
  );
  const { value } = await init.json();
  const id = value?.[item.kind],
    url = URL.parse(value?.uploadUrl ?? '');
  if (
    typeof id !== 'string' ||
    !new RegExp('^urn:li:' + item.kind + ':[A-Za-z0-9_-]+$').test(id) ||
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/^(?:[\w-]+\.)*linkedin\.com$/.test(url.hostname)
  )
    fail(409, 'LinkedIn에서 유효한 첨부 업로드 주소를 받지 못했습니다.');
  await request(
    ctx,
    url,
    {
      method: 'PUT',
      headers: { Authorization: auth.Authorization, 'Content-Type': item.mime },
      body: file,
    },
    '파일 업로드',
  );
  return { id, ...(item.kind === 'document' ? { title: item.name } : {}) };
}

export async function publishLinkedIn(ctx, account, token, target, text) {
  const organization = /^urn:li:organization:\d+$/.test(account.external_id);
  if (organization && ctx.env.LINKEDIN_ORGANIZATIONS !== '1')
    fail(409, 'LinkedIn 회사 페이지 발행이 비활성화되었습니다.');
  const author = organization ? account.external_id : 'urn:li:person:' + account.external_id;
  const media = selectedAssets(ctx.db, account.workspace_id, target);
  const auth = linkedinHeaders(ctx, token);
  if (!organization && !media.length) {
    const res = await request(
      ctx,
      'https://api.linkedin.com/v2/ugcPosts',
      {
        method: 'POST',
        headers: {
          Authorization: auth.Authorization,
          'X-Restli-Protocol-Version': '2.0.0',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          author,
          lifecycleState: 'PUBLISHED',
          specificContent: {
            'com.linkedin.ugc.ShareContent': { shareCommentary: { text }, shareMediaCategory: 'NONE' },
          },
          visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
        }),
      },
      '개인 게시물 발행',
      true,
    );
    return res.headers.get('x-restli-id');
  }
  const commentary = text.replace(/[|{}@[\]()<>#\\*_~]/g, (char) => '\\' + char);
  const payload={
        author,
        commentary,
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
  };
  if(media[0]?.kind==='video')return publishLinkedInVideo(ctx,account,auth,author,media[0],payload);
  const images=[];
  for(const item of media)images.push(await upload(ctx,item,author,auth));
  const content=images.length>1?{multiImage:{images}}:images.length?{media:images[0]}:undefined;
  const result=await request(ctx,rest+'posts',{
    method:'POST',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({...payload,content}),
    },
    '게시물 발행',
    true,
  );
  return result.headers.get('x-restli-id');
}
