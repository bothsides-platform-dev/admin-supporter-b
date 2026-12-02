import {videoPlan,videoEstimate,sceneSpec,registerVideo,reserveVideo,speechKey,producedSpeech} from './video-billing.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fail, stringField, transaction } from './common.js';
import { blockedMedia, checkNewMedia } from './media-sources.js';
import { sceneLimit, sceneLineLimit, sceneTextLimit, sceneTextLines } from '../public/required-phrases.js';

const execute = promisify(execFile);
const voices = ['alloy', 'echo', 'nova', 'onyx', 'shimmer'];
const imageCodecs = new Map([
  ['image/jpeg', 'mjpeg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);
const maxAudioBytes = 4 * 1024 * 1024;
const runOptions = { timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 160000 };
const held = " WHERE id=? AND status='running' AND attempt_id=?";
export function ttsConfig(env = {}) {
  const base = (env.VIDEO_TTS_BASE_URL || env.AI_BASE_URL || 'https://api.openai.com/v1').replace(
    /\/+$/,
    '',
  );
  let shared = false;
  try {
    shared = new URL(base).origin === new URL(env.AI_BASE_URL || 'https://api.openai.com/v1').origin;
  } catch {
    return null;
  }
  const key = env.VIDEO_TTS_API_KEY || (shared && env.AI_API_KEY);
  return env.VIDEO_TTS_MODEL && key ? { base, key, model: env.VIDEO_TTS_MODEL } : null;
}
export function initSceneProjects(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS video_projects(
    id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),request_id TEXT NOT NULL,
    title TEXT NOT NULL,voice TEXT NOT NULL,scenes TEXT NOT NULL,version INTEGER NOT NULL,updated TEXT NOT NULL,
    UNIQUE(workspace_id,request_id));
  CREATE TABLE IF NOT EXISTS video_project_phrase_requirements(
    project_id TEXT PRIMARY KEY REFERENCES video_projects(id) ON DELETE CASCADE,requirements TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS video_scene_jobs(
    id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),project_id TEXT NOT NULL REFERENCES video_projects(id),
    request_id TEXT NOT NULL,version INTEGER NOT NULL,title TEXT NOT NULL,voice TEXT NOT NULL,scenes TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',progress INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '',speech_receipt TEXT,
    timings TEXT NOT NULL DEFAULT '[]',attempt_id TEXT,lease_until INTEGER,result_id TEXT REFERENCES media(id) ON DELETE SET NULL,
    output_duration REAL,created TEXT NOT NULL,UNIQUE(workspace_id,request_id),UNIQUE(project_id,version));
  CREATE INDEX IF NOT EXISTS video_scene_jobs_queue ON video_scene_jobs(status,created);
  CREATE TABLE IF NOT EXISTS video_speech_cache(
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),hash TEXT NOT NULL,audio BLOB,
    created TEXT NOT NULL,PRIMARY KEY(workspace_id,hash));`);
}
function imageFor(db, workspaceId, id) {
  const row = db
    .prepare('SELECT id,mime,size FROM media WHERE workspace_id=? AND id=?')
    .get(workspaceId, id);
  if (!row) fail(404, '이 워크스페이스에서 장면 이미지를 찾을 수 없습니다.');
  if (!imageCodecs.has(row.mime) || row.size > 16 * 1024 * 1024)
    fail(400, '장면 이미지는 16MiB 이하 JPG, PNG, WebP를 사용하세요.');
  return row;
}
function validTime(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}
function normalize({ db, workspaceId, body }) {
  const title = stringField(body.title, '영상 제목', 120);
  if (!['none', ...voices].includes(body.voice)) fail(400, '목록에서 내레이션 음성을 선택하세요.');
  if (!Array.isArray(body.scenes) || !body.scenes.length || body.scenes.length > sceneLimit)
    fail(400, '장면을 1~16개 구성하세요.');
  const scenes = body.scenes.map((s) => {
    if (!s || typeof s !== 'object') fail(400, '장면 정보를 확인하세요.');
    const imageId = stringField(s.imageId ?? '', '장면 이미지', 100, false);
    if (imageId) imageFor(db, workspaceId, imageId);
    const text = stringField(s.text ?? '', '화면 문구', sceneTextLimit, false),
      script = stringField(s.script ?? '', '내레이션 대본', 600, false);
    const { duration = null, speechAt = 0, textAt = 0, textEnd = null, background = '#182d27' } = s;
    if (
      !/^#[0-9a-f]{6}$/i.test(background) ||
      (duration !== null && !validTime(duration, 0.5, 60)) ||
      !validTime(speechAt, 0, 59) ||
      !validTime(textAt, 0, 59) ||
      (textEnd !== null && (!validTime(textEnd, 0, 60) || textEnd <= textAt)) ||
      (duration !== null &&
        ((script && speechAt >= duration) ||
          (text && (textAt >= duration || (textEnd !== null && textEnd > duration)))))
    )
      fail(400, '장면 길이와 문구·음성의 시작 및 끝 시각을 확인하세요.');
    return {
      imageId,
      text,
      script,
      duration,
      speechAt,
      textAt,
      textEnd,
      background: background.toLowerCase(),
    };
  });
  if (
    scenes.reduce((sum, s) => sum + (s.duration || 0), 0) > 180 ||
    scenes.reduce((sum, s) => sum + s.script.length, 0) > 4000
  )
    fail(400, '전체 영상은 180초, 내레이션 대본은 총 4,000자까지 사용할 수 있습니다.');
  return { title, voice: body.voice, scenes: JSON.stringify(scenes) };
}
function phraseRequirements(body, saved = {}) {
  const { phraseLanguage = saved.phraseLanguage ?? '', requestedPhrases = saved.requestedPhrases ?? [] } = body;
  const language = stringField(phraseLanguage, '기획 언어', 80, false);
  if (!Array.isArray(requestedPhrases) || requestedPhrases.length > 4)
    fail(400, '대본에 지정한 필수 문구와 마무리 CTA를 확인하세요.');
  const phrases = requestedPhrases.map((p) => {
    if (p?.source !== 'plan' || !['cover', 'closing', 'any'].includes(p.at))
      fail(400, '대본에 지정한 문구와 위치를 확인하세요.');
    // A 70-character CTA can expand to 100 characters per original character after name correction.
    return { text: stringField(p.text, '대본 지정 문구', 7000), at: p.at, source: 'plan' };
  });
  return {
    ...(language && { phraseLanguage: language }),
    ...(phrases.length && { requestedPhrases: phrases }),
  };
}
function savePhraseRequirements(db, id, requirements) {
  db.prepare(
    `INSERT INTO video_project_phrase_requirements(project_id,requirements) VALUES(?,?)
     ON CONFLICT(project_id) DO UPDATE SET requirements=excluded.requirements`,
  ).run(id, JSON.stringify(requirements));
}
function getProject(ctx, id) {
  const p = ctx.db
    .prepare(
      `SELECT p.id,p.title,p.voice,p.scenes,p.version,p.updated,r.requirements
       FROM video_projects p LEFT JOIN video_project_phrase_requirements r ON r.project_id=p.id
       WHERE p.workspace_id=? AND p.id=?`,
    )
    .get(ctx.workspaceId, id);
  if (!p) fail(404, '영상 편집본을 찾을 수 없습니다.');
  const { requirements, ...project } = p;
  return { ...project, scenes: JSON.parse(project.scenes), ...JSON.parse(requirements ?? '{}') };
}
function queueRoom(ctx) {
  if (
    ctx.db
      .prepare(
        "SELECT count(*) AS n FROM video_scene_jobs WHERE workspace_id=? AND status IN ('queued','running')",
      )
      .get(ctx.workspaceId).n >= 5
  )
    fail(429, '영상 대기열이 가득 찼습니다. 작업이 끝난 뒤 다시 시도하세요.');
}
function reuseRender(ctx, row) {
  if (row.status === 'done' && !row.result_id) {
    queueRoom(ctx);
    reserveVideo(ctx,row.id);
    ctx.db
      .prepare("UPDATE video_scene_jobs SET status='queued',progress=0,error='' WHERE id=?")
      .run(row.id);
  }
  return row.id;
}
export function sceneRoute(ctx) {
  const { db, workspaceId, method, pathname, body, send } = ctx,
    prefix = '/api/videos/scenes';
  if (pathname !== prefix && !pathname.startsWith(prefix + '/')) return false;
  if (method !== 'GET' && ctx.role === 'client') fail(403, '영상 편집에는 멤버 권한이 필요합니다.');
  if (pathname === prefix && method === 'GET') {
    const projects = db
      .prepare(
        'SELECT id,title,version,updated FROM video_projects WHERE workspace_id=? ORDER BY updated DESC',
      )
      .all(workspaceId);
    const jobs = db
      .prepare(
        `SELECT id,title,project_id AS projectId,version,status,progress,error,result_id AS resultId,
      output_duration AS duration,timings,speech_receipt IS NOT NULL AS uncertain FROM video_scene_jobs WHERE workspace_id=? ORDER BY created DESC`,
      )
      .all(workspaceId)
      .map((j) => ({ ...j, timings: JSON.parse(j.timings) }));
    const images = db
      .prepare(
        "SELECT id,name FROM media WHERE workspace_id=? AND mime IN ('image/jpeg','image/png','image/webp') AND size<=? ORDER BY created DESC",
      )
      .all(workspaceId, 16 * 1024 * 1024);
    // Images from a source turned off in the brand rules stay in saved scenes but cannot be added.
    const blocked = new Set(blockedMedia(db, workspaceId));
    for (const image of images) image.blocked = blocked.has(image.id);
    send(200, { managedCredits:!!videoPlan(ctx)?.enrolled,projects, jobs, images, voices, canNarrate: Boolean(ttsConfig(ctx.env)) });
    return true;
  }
  if (pathname === prefix && method === 'POST') {
    const requestId = stringField(body.requestId, '요청 ID', 100);
    const row = transaction(db, () => {
      const old = db
        .prepare('SELECT id FROM video_projects WHERE workspace_id=? AND request_id=?')
        .get(workspaceId, requestId);
      if (old) return getProject(ctx, old.id);
      const p = normalize(ctx),
        id = randomUUID();
      const requirements = phraseRequirements(body);
      checkNewMedia(db, workspaceId, JSON.parse(p.scenes).map((s) => s.imageId));
      db.prepare(
        'INSERT INTO video_projects(id,workspace_id,request_id,title,voice,scenes,version,updated) VALUES(?,?,?,?,?,?,1,?)',
      ).run(
        id,
        workspaceId,
        requestId,
        p.title,
        p.voice,
        p.scenes,
        new Date().toISOString(),
      );
      if (requirements.phraseLanguage || requirements.requestedPhrases) savePhraseRequirements(db, id, requirements);
      return getProject(ctx, id);
    });
    send(201, row);
    return true;
  }
  if(pathname===prefix+'/quote' && method==='POST'){
    const saved=body.projectId?getProject(ctx,body.projectId):null;
    const edited=body.scenes?normalize(ctx):null;
    if(!saved && !edited)fail(400,'비용을 확인할 장면을 입력하세요.');
    const p=edited?{...saved,id:saved?.id||'',version:saved?.version||0,...edited,scenes:JSON.parse(edited.scenes)}:saved;
    send(200,videoEstimate(ctx,'scenes',sceneSpec(ctx,p,ttsConfig(ctx.env))));
    return true;
  }
  const match = /^\/api\/videos\/scenes\/([\w-]+)(\/render)?$/.exec(pathname);
  if (match) {
    const p = getProject(ctx, match[1]);
    if (!match[2] && method === 'GET') {
      send(200, p);
      return true;
    }
    if (!match[2] && method === 'PUT') {
      const v = normalize(ctx);
      const requirements = phraseRequirements(body, p);
      checkNewMedia(
        db,
        workspaceId,
        JSON.parse(v.scenes).map((s) => s.imageId),
        p.scenes.map((s) => s.imageId),
      );
      const sameRequirements =
        p.phraseLanguage === requirements.phraseLanguage &&
        JSON.stringify(p.requestedPhrases) === JSON.stringify(requirements.requestedPhrases);
      if (p.title === v.title && p.voice === v.voice && JSON.stringify(p.scenes) === v.scenes && sameRequirements) {
        send(200, p);
        return true;
      }
      const updated = transaction(db, () => {
        const result = db.prepare(
          'UPDATE video_projects SET title=?,voice=?,scenes=?,version=version+1,updated=? WHERE id=? AND workspace_id=? AND version=?',
        ).run(v.title, v.voice, v.scenes, new Date().toISOString(), p.id, workspaceId, body.version ?? -1);
        if (!result.changes) fail(409, '다른 곳에서 편집본을 수정했습니다. 다시 열어 주세요.');
        if (!sameRequirements) savePhraseRequirements(db, p.id, requirements);
        return getProject(ctx, p.id);
      });
      send(200, updated);
      return true;
    }
    if (match[2] && method === 'POST') {
      const req = stringField(body.requestId, '요청 ID', 100);
      const id = transaction(db, () => {
        const old = db
          .prepare(
            'SELECT id,project_id,version,status,result_id FROM video_scene_jobs WHERE workspace_id=? AND request_id=?',
          )
          .get(workspaceId, req);
        if (old) {
          if (old.project_id !== p.id || old.version !== body.version)
            fail(409, '이미 다른 내보내기에 사용한 요청 ID입니다.');
          return reuseRender(ctx, old);
        }
        if (body.version !== p.version) fail(409, '최신 편집본을 다시 열어 주세요.');
        const prior = db
          .prepare('SELECT id,status,result_id FROM video_scene_jobs WHERE project_id=? AND version=?')
          .get(p.id, p.version);
        if (prior) return reuseRender(ctx, prior);
        if (p.voice !== 'none' && p.scenes.some((s) => s.script) && !ttsConfig(ctx.env))
          fail(503, '음성 모델과 키를 설정하거나 내레이션 없음을 선택하세요.');
        queueRoom(ctx);
        const id = randomUUID();
        db.prepare(
          `INSERT INTO video_scene_jobs(id,workspace_id,project_id,request_id,version,title,voice,scenes,created)
          VALUES(?,?,?,?,?,?,?,?,?)`,
        ).run(
          id,
          workspaceId,
          p.id,
          req,
          p.version,
          p.title,
          p.voice,
          JSON.stringify(p.scenes),
          new Date().toISOString(),
        );
        registerVideo(ctx,'scenes',id,sceneSpec(ctx,p,ttsConfig(ctx.env)));
        return id;
      });
      send(202, { id });
      return true;
    }
  }
  const retry = /^\/api\/videos\/scenes\/jobs\/([\w-]+)\/retry$/.exec(pathname);
  if (retry && method === 'POST') {
    transaction(db, () => {
      const j = db
        .prepare('SELECT * FROM video_scene_jobs WHERE workspace_id=? AND id=?')
        .get(workspaceId, retry[1]);
      if (!j) fail(404, '영상 작업을 찾을 수 없습니다.');
      if (!['failed','cancelled'].includes(j.status)) fail(409, '실패한 작업만 다시 시도할 수 있습니다.');
      queueRoom(ctx);
      if (j.speech_receipt) {
        if (body.allowNewSpeech !== true)
          fail(409, '이전 음성 요청 결과가 확인되지 않았습니다. 새 합성 요청을 승인해 주세요.');
        if (
          db
            .prepare(
              "SELECT 1 FROM video_scene_jobs WHERE workspace_id=? AND status='running' AND lease_until>? AND speech_receipt=?",
            )
            .get(workspaceId, Date.now(), j.speech_receipt)
        )
          fail(409, '해당 음성 요청이 처리 중입니다. 처리가 끝난 뒤 다시 시도하세요.');
        db.prepare(
          'DELETE FROM video_speech_cache WHERE workspace_id=? AND hash=? AND audio IS NULL',
        ).run(workspaceId, j.speech_receipt);
      }
      reserveVideo(ctx,j.id);
      db.prepare(
        "UPDATE video_scene_jobs SET status='queued',error='',speech_receipt=NULL WHERE id=?",
      ).run(j.id);
    });
    send(202, { id: retry[1] });
    return true;
  }
  return false;
}

function svgText(text) {
  const lines = sceneTextLines(text);
  if (lines.length > sceneLineLimit) fail(400, '화면 문구는 장면당 12줄까지 표시할 수 있습니다.');
  const y = 1740 - lines.length * 72;
  const escape = (s) =>
    s
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920">' +
    '<rect x="44" y="' +
    y +
    '" width="992" height="' +
    (lines.length * 72 + 44) +
    '" rx="20" fill="#101714" fill-opacity=".84"/>' +
    '<text text-anchor="middle" fill="white" font-size="54" font-family="sans-serif" font-weight="bold">' +
    lines
      .map((s, i) => '<tspan x="540" y="' + (y + 70 + i * 72) + '">' + escape(s) + '</tspan>')
      .join('') +
    '</text></svg>'
  );
}
async function narration(ctx, job, attempt, script, dir) {
  const config = ttsConfig(ctx.env);
  if (!config) fail(503, 'VIDEO_TTS_MODEL과 음성 서비스 키를 확인하세요.');
  const hash = speechKey(job.workspace_id,config,job.voice,script);
  const { db } = ctx;
  const path = join(dir, 'narration.mp3');
  const cached = db
    .prepare('SELECT audio FROM video_speech_cache WHERE workspace_id=? AND hash=?')
    .get(job.workspace_id, hash);
  const markUncertain = () => {
    db.prepare('UPDATE video_scene_jobs SET speech_receipt=?' + held).run(hash, job.id, attempt);
    fail(502, '이전 음성 합성 결과를 확인할 수 없습니다. 새 요청은 요금이 다시 발생할 수 있습니다.');
  };
  if (cached && !cached.audio) markUncertain();
  if (cached) {
    await writeFile(path, cached.audio);
    return path;
  }
  transaction(db, () => {
    if (
      !db.prepare('UPDATE video_scene_jobs SET speech_receipt=?' + held).run(hash, job.id, attempt)
        .changes
    )
      fail(409, '영상 작업자가 변경됐습니다.');
    db.prepare('INSERT INTO video_speech_cache VALUES(?,?,NULL,?)').run(
      job.workspace_id,
      hash,
      new Date().toISOString(),
    );
  });
  try {
    const response = await ctx.request(config.base + '/audio/speech', {
      method: 'POST',
      redirect: 'error',
      signal: ctx.videoSignal?AbortSignal.any([ctx.videoSignal,AbortSignal.timeout(90000)]):AbortSignal.timeout(90000),
      headers: {
        Authorization: 'Bearer ' + config.key,
        'Content-Type': 'application/json',
        'Idempotency-Key': hash,
      },
      body: JSON.stringify({
        model: config.model,
        input: script,
        voice: job.voice,
        response_format: 'mp3',
      }),
    });
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      db.prepare('DELETE FROM video_speech_cache WHERE workspace_id=? AND hash=? AND audio IS NULL').run(
        job.workspace_id,
        hash,
      );
      db.prepare('UPDATE video_scene_jobs SET speech_receipt=NULL' + held).run(job.id, attempt);
      fail(422, '음성 서비스에서 요청을 거절했습니다 (HTTP ' + response.status + ').');
    }
    if (!response.ok) markUncertain();
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxAudioBytes) markUncertain();
      chunks.push(chunk);
    }
    const audio = Buffer.concat(chunks);
    if (!audio.length) markUncertain();
    await writeFile(path, audio);
    await audioLength(path);
    transaction(db, () => {
      db.prepare(
        'UPDATE video_speech_cache SET audio=? WHERE workspace_id=? AND hash=? AND audio IS NULL',
      ).run(audio, job.workspace_id, hash);
      producedSpeech(db,job.id,attempt,hash);
      db.prepare('UPDATE video_scene_jobs SET speech_receipt=NULL' + held).run(job.id, attempt);
    });
    return path;
  } catch (error) {
    if (error.status === 422) throw error;
    markUncertain();
  }
}
async function audioLength(path) {
  const { stdout } = await execute(
    'ffprobe',
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-f',
      'mp3',
      '-show_entries',
      'format=duration',
      '-of',
      'default=nw=1:nk=1',
      path,
    ],
    runOptions,
  );
  const duration = Number(stdout);
  if (!Number.isFinite(duration) || duration <= 0) fail(502, '합성 음성의 길이를 확인할 수 없습니다.');
  return duration;
}
export async function renderScenes(ctx, job, attempt, output, progress) {
  const { db, dataDir } = ctx,
    scenes = JSON.parse(job.scenes),
    base = join(dataDir, 'scene-renders'),
    dir = join(base, attempt);
  if (job.attempt_id) await rm(join(base, job.attempt_id), { recursive: true, force: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await execute('ffprobe', ['-version'], runOptions);
    const ffmpeg = (args) =>
      execute(
        'ffmpeg',
        [
          '-v',
          'error',
          '-nostdin',
          '-y',
          '-max_alloc',
          '268435456',
          '-filter_complex_threads',
          '2',
          ...args,
        ],
        { ...runOptions, cwd: dir,signal:ctx.videoSignal },
      );
    const images = [];
    // Prepare every image and its Korean captions before any billable speech request.
    for (const [i, s] of scenes.entries()) {
      const bg = 'image-' + i + '.png';
      if (s.imageId) {
        const m = imageFor(db, job.workspace_id, s.imageId);
        await ffmpeg([
          '-threads',
          '2',
          '-max_pixels',
          '40000000',
          '-protocol_whitelist',
          'file',
          '-f',
          'image2',
          '-pattern_type',
          'none',
          '-c:v',
          imageCodecs.get(m.mime),
          '-i',
          join(dataDir, 'media', m.id),
          '-frames:v',
          '1',
          '-vf',
          'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1',
          '-threads',
          '2',
          bg,
        ]);
      } else {
        await ffmpeg([
          '-f',
          'lavfi',
          '-i',
          'color=c=0x' + s.background.slice(1) + ':s=1080x1920',
          '-frames:v',
          '1',
          '-threads',
          '2',
          bg,
        ]);
      }
      let overlay;
      if (s.text) {
        const svg = join(dir, 'caption-' + i + '.svg');
        overlay = 'caption-' + i + '.png';
        await writeFile(svg, svgText(s.text));
        try {
          await execute('rsvg-convert', ['-o', join(dir, overlay), svg], runOptions);
        } catch {
          fail(503, '화면 문구를 그리려면 서버에 librsvg의 rsvg-convert와 한글 글꼴이 필요합니다.');
        }
      }
      images.push({ bg, overlay });
    }
    const timings = [];
    let total = 0;
    for (const [i, s] of scenes.entries()) {
      const audio =
        job.voice !== 'none' && s.script ? await narration(ctx, job, attempt, s.script, dir) : null;
      const spoken = audio ? await audioLength(audio) : 0;
      const duration =
        Math.ceil(
          (s.duration ?? Math.max(2, s.speechAt + spoken + 0.1, s.textEnd || s.textAt + 1)) * 30 - 1e-8,
        ) / 30;
      if (
        duration > 60 ||
        total + duration > 180.001 ||
        (audio && s.speechAt + spoken > duration + 0.04)
      )
        fail(
          422,
          i +
            1 +
            '번 장면의 길이를 확인하세요. 음성에 필요한 길이는 ' +
            (s.speechAt + spoken).toFixed(2) +
            '초이며 전체 영상은 180초까지입니다.',
        );
      const { bg, overlay } = images[i];
      const args = ['-loop', '1', '-framerate', '1', '-protocol_whitelist', 'file', '-i', bg];
      if (overlay) args.push('-protocol_whitelist', 'file', '-i', overlay);
      if (audio) args.push('-protocol_whitelist', 'file', '-f', 'mp3', '-i', audio);
      else args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
      const graph = overlay
        ? "[0:v]fps=30[b];[b][1:v]overlay=enable='gte(t," +
          s.textAt +
          ')*lt(t,' +
          (s.textEnd ?? duration) +
          ")',format=yuv420p[v]"
        : '[0:v]fps=30,format=yuv420p[v]';
      args.push(
        '-filter_complex',
        graph,
        '-map',
        '[v]',
        '-map',
        (overlay ? 2 : 1) + ':a:0',
        '-af',
        'adelay=' + Math.round((audio ? s.speechAt : 0) * 1000) + ':all=1,apad',
        '-t',
        String(duration),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-tune',
        'stillimage',
        '-pix_fmt',
        'yuv420p',
        '-crf',
        '22',
        '-threads',
        '2',
        '-c:a',
        'pcm_s16le',
        '-ac',
        '2',
        '-ar',
        '48000',
        'scene-' + i + '.mkv',
      );
      await ffmpeg(args);
      timings.push({ start: total, end: total + duration, speechDuration: spoken });
      total += duration;
      progress(Math.floor((95 * (i + 1)) / scenes.length));
    }
    await writeFile(
      join(dir, 'list.txt'),
      scenes.map((_, i) => "file 'scene-" + i + ".mkv'").join('\n') + '\n',
    );
    await ffmpeg([
      '-protocol_whitelist',
      'file',
      '-f',
      'concat',
      '-safe',
      '1',
      '-i',
      'list.txt',
      '-map',
      '0:v',
      '-map',
      '0:a',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      '-f',
      'mp4',
      output,
    ]);
    db.prepare('UPDATE video_scene_jobs SET timings=?' + held).run(
      JSON.stringify(timings),
      job.id,
      attempt,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
