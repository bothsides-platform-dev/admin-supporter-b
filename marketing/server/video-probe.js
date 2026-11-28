import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const safeInput = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm'];
export const supportedVideoSource = (row) =>
  ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska', 'video/x-m4v'].includes(row.mime) ||
  (row.mime === 'application/octet-stream' && /\.(mp4|mov|m4v|webm|mkv)$/i.test(row.name));

export async function probeVideo(path) {
  let info;
  try {
    const { stdout } = await execute(
      'ffprobe',
      [
        '-v',
        'error',
        '-max_alloc',
        '268435456',
        ...safeInput,
        '-show_entries',
        'format=duration:stream=index,codec_name,codec_type,width,height,duration,avg_frame_rate:stream_side_data=rotation:stream_disposition=attached_pic',
        '-of',
        'json',
        path,
      ],
      { timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 512 * 1024 },
    );
    info = JSON.parse(stdout);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('서버에 FFprobe가 설치되어 있지 않습니다.');
    throw new Error('원본 영상을 읽을 수 없습니다. MP4, MOV, WebM, MKV 파일인지 확인하세요.');
  }
  const video = info.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const duration = Number(video?.duration) || Number(info.format?.duration);
  if (
    !video ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > 10800.05 ||
    video.width * video.height > 40_000_000
  ) {
    throw new Error('최대 3시간·4,000만 화소 이내의 영상 트랙을 선택하세요.');
  }
  const subtitle = info.streams.find(
    (s) =>
      s.codec_type === 'subtitle' &&
      ['mov_text', 'subrip', 'webvtt', 'ass', 'ssa', 'text'].includes(s.codec_name),
  );
  const rotated = video.side_data_list?.some((s) => Math.abs(s.rotation) % 180 === 90);
  const [frames, seconds] = String(video.avg_frame_rate || '')
    .split('/')
    .map(Number);
  return {
    duration,
    width: rotated ? video.height : video.width,
    height: rotated ? video.width : video.height,
    fps: seconds ? frames / seconds : null,
    codec: video.codec_name,
    stream: video.index,
    audio: info.streams.some((s) => s.codec_type === 'audio'),
    subtitle: subtitle?.index,
  };
}
