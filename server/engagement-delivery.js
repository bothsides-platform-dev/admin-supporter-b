import { billingAllows } from './billing-store.js';
import { randomUUID } from 'node:crypto';
import { publicBase, transaction } from './common.js';
import { emailRequest } from './engagement-mail.js';
import { metaGraph } from './meta.js';
import {
  day,
  validId,
  accountFor,
  afterFollow,
  afterOpening,
  configured,
  polled,
  enqueue,
} from './engagement-store.js';

function outbound(a, baseUrl) {
  const comment = encodeURIComponent(a.remote),
    channel = a.channel,
    payload = JSON.parse(a.payload);
  if (a.kind === 'public')
    return [comment + (channel === 'instagram' ? '/replies' : '/comments'), { message: payload.text }];
  if (a.kind === 'hide')
    return [comment, channel === 'instagram' ? { hide: true } : { is_hidden: true }];
  const recipient = a.kind === 'private' ? { comment_id: a.remote } : { id: a.person };
  const message = payload.postback
    ? {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: payload.text,
            buttons: [{ type: 'postback', title: payload.title, payload: 'engage:' + payload.postback }],
          },
        },
      }
    : payload.link
      ? {
          attachment: {
            type: 'template',
            payload: {
              template_type: 'button',
              text: payload.text,
              buttons: [
                {
                  type: 'web_url',
                  url: payload.trackLink ? baseUrl + '/r/message/' + a.id : payload.link,
                  title: payload.title,
                },
              ],
            },
          },
        }
      : { text: payload.text };
  return [encodeURIComponent(a.external_id) + '/messages', { recipient, message }];
}

export async function runEngagementQueue(ctx) {
  const { db } = ctx;
  db.prepare(
    "UPDATE engagement_actions SET state='unknown',detail='전송 결과 확인 필요' WHERE state='sending' AND updated<?",
  ).run(Date.now() - 120000);
  if (ctx.env.SOCIAL_MESSAGING !== '1' && ctx.env.SOCIAL_INBOX !== '1') return false;
  const claim = transaction(db, () => {
    const a = db
      .prepare(
        `SELECT j.*,e.account,e.person,e.remote,e.kind AS source,s.channel,s.external_id,s.workspace_id
      FROM engagement_actions j JOIN engagement_events e ON e.id=j.event JOIN social_accounts s ON s.id=e.account
      WHERE j.state='queued' AND j.due<=? ORDER BY j.updated,j.rowid LIMIT 1`,
      )
      .get(Date.now());
    if (a)
      db.prepare(
        "UPDATE engagement_actions SET state='sending',attempts=attempts+1,updated=? WHERE id=?",
      ).run(Date.now(), a.id);
    return a;
  });
  if (!claim) return false;
  let submitted = false;
  const result = (state, detail) =>
    db
      .prepare('UPDATE engagement_actions SET state=?,detail=?,updated=? WHERE id=?')
      .run(state, detail, Date.now(), claim.id);
  try {
    const a = accountFor({ ...ctx, workspaceId: claim.workspace_id }, claim.account);
    if (!configured(ctx.env, a.channel)) {
      result('failed', '채널 설정이 필요합니다.');
      return true;
    }
    let url, headers, body;
    if (claim.kind === 'email') ({ url, headers, body } = await emailRequest(ctx, claim));
    else {
      const token = await ctx.accountToken(a, polled(a.channel) ? 'inbox' : 'messaging');
      headers = { Authorization: 'Bearer ' + token };
      if (claim.kind === 'follow') {
        const item =
          db.prepare(`SELECT p.stamp,r.config FROM engagement_prompts p JOIN engagement_rules r ON r.id=p.rule
          JOIN engagement_accounts a ON a.account=p.account WHERE a.enabled=1 AND r.enabled=1 AND p.account=? AND p.person=?
          AND p.rule=? AND p.stage='follow' AND p.stamp=? AND p.expires>?`);
        const args = [a.id, claim.person, claim.rule, JSON.parse(claim.payload).stamp, Date.now()];
        if (!item.get(...args) || claim.expires <= Date.now()) {
          result('cancelled', '팔로우 확인 요청이 종료되었습니다.');
          return true;
        }
        const res = await ctx.request(
          metaGraph + '/' + encodeURIComponent(claim.person) + '?fields=is_user_follow_business',
          { headers, redirect: 'error', signal: AbortSignal.timeout(20000) },
        );
        const follows = res.ok && (await res.json()).is_user_follow_business;
        if (!res.ok || typeof follows !== 'boolean') {
          result('failed', '팔로우 여부를 확인할 수 없습니다.');
          return true;
        }
        transaction(db, () => {
          const prompt = item.get(...args);
          if (!prompt) {
            result('cancelled', '팔로우 확인 요청이 종료되었습니다.');
            return;
          }
          const c = JSON.parse(prompt.config);
          db.prepare('DELETE FROM engagement_prompts WHERE account=? AND person=?').run(
            a.id,
            claim.person,
          );
          enqueue(
            db,
            { id: claim.event },
            claim.rule,
            'dm',
            'follow-result',
            follows ? afterFollow(c) : afterOpening(c, claim.rule),
            claim.expires,
          );
          result('checked', follows ? '팔로워 확인' : '팔로우 요청');
        });
        return true;
      }
      if (a.channel === 'youtube') {
        url = 'https://www.googleapis.com/youtube/v3/comments?part=snippet';
        body = { snippet: { parentId: claim.remote, textOriginal: JSON.parse(claim.payload).text } };
      } else {
        const [path, fields] = outbound(claim, publicBase(ctx));
        url = metaGraph + '/' + path;
        body = fields;
      }
    }
    const active = db
      .prepare('SELECT enabled FROM engagement_accounts WHERE account=?')
      .get(a.id)?.enabled;
    if (
      !active ||
      (claim.rule &&
        !db
          .prepare('SELECT 1 FROM engagement_rules WHERE id=? AND enabled=1 AND revision=?')
          .get(claim.rule, claim.rule_version))
    ) {
      result('cancelled', '수신 또는 규칙이 중지되었습니다.');
      return true;
    }
    if (claim.expires <= Date.now()) {
      result('expired', '응답 가능 시간이 지났습니다.');
      return true;
    }
    if (!billingAllows(db, claim.workspace_id, claim.kind === 'email' ? 'pro' : 'publish')) {
      result('cancelled', '현재 플랜에서 이용할 수 없는 자동 응답입니다.');
      return true;
    }
    submitted = true;
    const res = await ctx.request(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      if (res.status === 429 && claim.attempts < 5) {
        const header = res.headers.get('Retry-After');
        const delay =
          header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header || '') - Date.now();
        const due =
          Date.now() + Math.max(1000, Number.isFinite(delay) ? delay : 60000 * 2 ** claim.attempts);
        if (due < claim.expires) {
          db.prepare(
            "UPDATE engagement_actions SET state='queued',detail='호출 한도 대기',due=?,updated=? WHERE id=?",
          ).run(due, Date.now(), claim.id);
          return true;
        }
      }
      result(
        res.status >= 500 || res.status === 408 ? 'unknown' : 'failed',
        '공급자 응답 HTTP ' + res.status,
      );
      return true;
    }
    const data = await res.json();
    const receipt =
      claim.kind === 'hide'
        ? data.success === true && claim.remote
        : ['public', 'email'].includes(claim.kind)
          ? data.id
          : data.message_id;
    if (!validId(receipt)) {
      result('unknown', '응답에 처리 ID가 없습니다.');
      return true;
    }
    transaction(db, () => {
      db.prepare("UPDATE engagement_actions SET state='sent',receipt=?,updated=? WHERE id=?").run(
        receipt,
        Date.now(),
        claim.id,
      );
      if (claim.channel === 'youtube')
        db.prepare(
          `INSERT OR IGNORE INTO inbox_replies
        SELECT ?,c.id,?,?,'sent',?,? FROM inbox_comments c WHERE c.account_id=? AND c.remote=?`,
        ).run(
          randomUUID(),
          'automation:' + claim.id,
          JSON.parse(claim.payload).text,
          receipt,
          Date.now(),
          a.id,
          claim.remote,
        );
      if (
        JSON.parse(claim.payload).prompt &&
        db.prepare('SELECT enabled FROM engagement_accounts WHERE account=?').get(a.id)?.enabled &&
        db
          .prepare('SELECT 1 FROM engagement_rules WHERE id=? AND enabled=1 AND revision=?')
          .get(claim.rule, claim.rule_version)
      ) {
        const person = validId(data.recipient_id) ? data.recipient_id : claim.person;
        const stamp = Date.now();
        db.prepare(
          `INSERT INTO engagement_prompts(account,person,rule,stamp,expires,stage) VALUES(?,?,?,?,?,?) ON CONFLICT(account,person)
          DO UPDATE SET rule=excluded.rule, stamp=excluded.stamp, expires=excluded.expires,stage=excluded.stage`,
        ).run(
          a.id,
          person,
          claim.rule,
          stamp,
          stamp + 7 * day,
          JSON.parse(claim.payload).prompt === true ? 'email' : JSON.parse(claim.payload).prompt,
        );
      }
    });
  } catch (err) {
    result(
      submitted ? 'unknown' : 'failed',
      submitted ? '전송 결과 확인 필요' : err.status ? err.message : '계정 연결을 확인하세요.',
    );
  }
  return true;
}
