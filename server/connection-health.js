import { randomUUID } from 'node:crypto';

export function initConnectionHealth(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS connection_problems(
    account TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
    workspace TEXT NOT NULL,incident TEXT NOT NULL,detected INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS connection_restored AFTER UPDATE OF workspace_id,credentials ON social_accounts
      WHEN OLD.workspace_id IS NOT NEW.workspace_id OR OLD.credentials<>NEW.credentials BEGIN
      DELETE FROM connection_problems WHERE account=NEW.id; END;`);
}

export function markDisconnected(ctx,account,encoded) {
  if (!account.workspace_id) return;
  ctx.db.prepare(`INSERT OR IGNORE INTO connection_problems(account,workspace,incident,detected)
    SELECT id,workspace_id,?,? FROM social_accounts WHERE id=? AND workspace_id=? AND credentials=?`)
    .run(randomUUID(),Date.now(),account.id,account.workspace_id,encoded);
}

// Token exchanges can fail for operator configuration or temporary network errors. Only definitive
// user-token expiry/revocation opens an incident. Never keep provider error bodies or credentials.
export function observeTokenExchange(ctx,account,encoded) {
  return {...ctx,request:async(url,options)=>{
    const response=await ctx.request(url,options);
    if ([400,401,403].includes(response.status)) {
      const body=await response.clone().json().catch(()=>null);
      const error=body?.error;
      if (error==='invalid_grant' || error?.code==='invalid_grant' || error?.code===190 ||
          error?.code==='invalid_refresh_token' || error==='invalid_refresh_token')
        markDisconnected(ctx,account,encoded);
    }
    return response;
  }};
}

const apiHosts=new Set(['graph.facebook.com','graph.instagram.com','graph.threads.net','graph.threads.com',
  'api.linkedin.com','api.x.com','www.googleapis.com','open.tiktokapis.com']);

export function observeAuthenticatedRequest(ctx,access,onInvalid) {
  return {...ctx,request:async(raw,options={})=>{
    const response=await ctx.request(raw,options);
    const url=new URL(raw);
    if (!apiHosts.has(url.hostname) || ![400,401,403].includes(response.status)) return response;
    const header=new Headers(options.headers).get('authorization');
    if (header!=='Bearer '+access && url.searchParams.get('access_token')!==access &&
        (!(options.body instanceof URLSearchParams)||options.body.get('access_token')!==access)) return response;
    if (response.status===401) onInvalid();
    else {
      const body=await response.clone().json().catch(()=>null);
      if(body?.error?.code===190 || body?.error?.code==='access_token_invalid') onInvalid();
    }
    return response;
  }};
}
