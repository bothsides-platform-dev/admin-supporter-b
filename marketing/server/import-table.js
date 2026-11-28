import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fail } from './common.js';

export function csvRows(text, { delimiter = ',', maxRows = 1000 } = {}) {
  text = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [],
    field = '',
    quoted = false,
    closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === '"') {
      if (closed || field) fail(400, 'CSV 따옴표를 확인하세요.');
      quoted = true;
    } else if (c === delimiter) {
      row.push(field);
      field = '';
      closed = false;
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      closed = false;
      if (rows.length > maxRows + 1)
        fail(400, '한 번에 최대 ' + maxRows.toLocaleString('ko-KR') + '행을 등록할 수 있습니다.');
    } else {
      if (closed) fail(400, 'CSV 필드 구분자를 확인하세요.');
      field += c;
    }
  }
  if (quoted) fail(400, '닫히지 않은 CSV 따옴표가 있습니다.');
  if (field || row.length || closed) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function cellValue(cell, includeDate) {
  const v = cell.value;
  if (v == null) return '';
  if (cell.formula || (typeof v === 'object' && ('formula' in v || 'sharedFormula' in v)))
    throw Error('수식은 값으로 변환한 뒤 등록하세요.');
  if (v instanceof Date)
    return includeDate ? v.toISOString().slice(0, 16).replace('T', ' ') : v.toISOString().slice(11, 16);
  if (typeof v === 'number' && v >= 0 && v < 1 && /h/i.test(cell.numFmt || '')) {
    const minutes = Math.round(v * 1440) % 1440;
    return (
      String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
    );
  }
  if (v.hyperlink) return String(v.hyperlink);
  return cell.text;
}
async function parseWorkbook(buffer, { maxRows = 1000, includeDate = false } = {}) {
  const { default: Excel } = await import('exceljs');
  const wb = new Excel.Workbook();
  await wb.xlsx.load(buffer, {
    ignoreNodes: ['drawing', 'picture', 'dataValidations', 'conditionalFormatting'],
  });
  const sheet = wb.worksheets[0];
  if (!sheet || sheet.rowCount > maxRows + 1 || sheet.columnCount > 30)
    throw Error('첫 시트에 제목 행과 ' + maxRows.toLocaleString('ko-KR') + '개 이하의 행을 입력하세요.');
  const rows = [];
  sheet.eachRow((row) => {
    const data = [];
    row.eachCell((cell, col) => {
      data[col - 1] = cellValue(cell, includeDate);
    });
    rows.push(data);
  });
  return rows;
}

if (!isMainThread && workerData?.job === 'import-xlsx') {
  try {
    parentPort.postMessage({ rows: await parseWorkbook(workerData.data, workerData.options) });
  } catch (error) {
    parentPort.postMessage({ error: error.message });
  }
}

// Workbook inflation and XML parsing run outside the HTTP event loop with a bounded heap and deadline.
export async function readWorkbook(buffer, options = {}) {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { job: 'import-xlsx', data: buffer, options },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
  });
  return new Promise((resolve, reject) => {
    const error = (message) => reject(Object.assign(new Error(message), { status: 400 }));
    const timeout = setTimeout(() => {
      error('엑셀 파일이 너무 크거나 복잡합니다.');
      void worker.terminate();
    }, 10000);
    worker.once('message', (result) => {
      clearTimeout(timeout);
      if (result.error)
        error('엑셀 파일의 첫 시트와 입력값을 확인하세요. ' + result.error.slice(0, 150));
      else resolve(result.rows);
    });
    worker.once('error', () => {
      clearTimeout(timeout);
      error('엑셀 파일 처리 한도를 초과했습니다.');
    });
    worker.once('exit', () => {
      clearTimeout(timeout);
      error('엑셀 파일을 읽지 못했습니다.');
    });
  });
}
