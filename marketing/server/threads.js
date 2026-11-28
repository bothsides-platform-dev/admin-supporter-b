import { setTimeout as wait } from 'node:timers/promises';
import { fail } from './common.js';

const api = 'https://graph.threads.net/v1.0';
export function threadsTargetIssue(target) {
  const media = target.media || [];
  if (media.length > 20 || media.some((f) => !['image', 'video'].includes(f.type)))
    return 'Threads에는 사진 또는 영상을 최대 20개 첨부할 수 있습니다.';
  return null;
}
export async function threadsPublish(ctx, access, target, text, replyTo) {
  const request = async (path, body) => {
    const response = await ctx.request(api + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + access },
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      body: body ? new URLSearchParams(body) : undefined,
    });
    if (!response.ok) fail(502, 'Threads 요청에 실패했습니다 (HTTP ' + response.status + ').');
    return response.json();
  };
  const create = async (fields, check) => {
    const { id } = await request('/me/threads', fields);
    if (!id) fail(502, 'Threads 미디어 컨테이너를 받지 못했습니다.');
    if (check) {
      for (let i = 0; i < 12; i++) {
        const result = await request('/' + encodeURIComponent(id) + '?fields=status');
        if (result.status === 'FINISHED') return String(id);
        if (['ERROR', 'EXPIRED'].includes(result.status))
          fail(422, 'Threads에서 미디어를 처리할 수 없습니다.');
        await wait(5000);
      }
      fail(502, 'Threads 미디어 처리가 완료되지 않았습니다.');
    }
    return String(id);
  };
  const postFields = {};
  if (replyTo) postFields.reply_to_id = replyTo;
  if (target.options?.topicTag) postFields.topic_tag = target.options.topicTag;
  const files = target.media || [];
  let creation;
  if (!files.length) creation = await create({ media_type: 'TEXT', text, ...postFields }, false);
  else {
    const ids = [];
    for (const f of files) {
      const fields =
        f.type === 'video'
          ? { media_type: 'VIDEO', video_url: f.url }
          : { media_type: 'IMAGE', image_url: f.url };
      if (files.length === 1) Object.assign(fields, { text, ...postFields });
      else fields.is_carousel_item = 'true';
      ids.push(await create(fields, true));
    }
    creation =
      files.length === 1
        ? ids[0]
        : await create({ media_type: 'CAROUSEL', children: ids.join(','), text, ...postFields }, true);
  }
  return (await request('/me/threads_publish', { creation_id: creation })).id;
}
