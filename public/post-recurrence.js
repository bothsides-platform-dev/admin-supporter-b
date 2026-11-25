// A UTC Date represents a wall clock in the chosen time zone during calendar arithmetic.
function civilTime(instant, format) {
  const data = Object.fromEntries(
    format
      .formatToParts(instant)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  );
  return new Date(Date.UTC(data.year, data.month - 1, data.day, data.hour, data.minute, data.second));
}

function instantFor(wall, format, first) {
  let guess = wall.getTime() + (first.getTime() - civilTime(first, format).getTime());
  for (let tries = 0; tries < 4; tries++) {
    const difference = wall.getTime() - civilTime(guess, format).getTime();
    if (difference === 0) return new Date(guess).toISOString();
    guess += difference;
  }
  throw new Error(
    '일광 절약 시간 전환으로 존재하지 않는 예약 시각이 있습니다. 다른 시각을 선택해 주세요.',
  );
}

export function recurringDates(firstISO, rule, now = new Date()) {
  const first = new Date(firstISO);
  if (!Number.isFinite(first.getTime())) throw new Error('첫 예약 시각을 선택해 주세요.');
  if (
    !rule ||
    !['day', 'week', 'month'].includes(rule.unit) ||
    !Number.isInteger(rule.interval) ||
    rule.interval < 1 ||
    rule.interval > 12
  ) {
    throw new Error('반복 주기는 1~12일, 주 또는 개월로 지정해 주세요.');
  }
  const hasCount = rule.count !== undefined;
  if (hasCount === (rule.until !== undefined)) throw new Error('반복 횟수 또는 종료일을 선택해 주세요.');
  if (hasCount && (!Number.isInteger(rule.count) || rule.count < 1 || rule.count > 60))
    throw new Error('반복 횟수는 1~60회로 지정해 주세요.');
  if (
    !hasCount &&
    !(
      typeof rule.until === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(rule.until) &&
      Date.parse(rule.until) &&
      new Date(rule.until).toISOString().slice(0, 10) === rule.until
    )
  )
    throw new Error('올바른 반복 종료일을 지정해 주세요.');
  if (typeof rule.timeZone !== 'string' || !rule.timeZone || rule.timeZone.length > 100)
    throw new Error('반복 예약 시간대를 확인해 주세요.');
  let format;
  try {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone: rule.timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    });
  } catch {
    throw new Error('반복 예약 시간대를 확인해 주세요.');
  }
  const start = civilTime(first, format);
  const date = new Date(start);
  const selected = rule.weekdays ?? [start.getUTCDay()];
  if (
    rule.unit === 'week' &&
    (!Array.isArray(selected) ||
      !selected.length ||
      selected.length > 7 ||
      selected.some((day) => !Number.isInteger(day) || day < 0 || day > 6))
  ) {
    throw new Error('반복할 요일을 선택해 주세요.');
  }
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() + 1);
  const latestDay = civilTime(cutoff, format).toISOString().slice(0, 10);
  if (!hasCount && rule.until > latestDay)
    throw new Error('반복 종료일은 현재부터 1년 이내로 지정해 주세요.');
  const dates = [];
  for (let days = 0; days <= 367; days++, date.setUTCDate(date.getUTCDate() + 1)) {
    const day = date.toISOString().slice(0, 10);
    if (!hasCount && day > rule.until) break;
    const months =
      (date.getUTCFullYear() - start.getUTCFullYear()) * 12 + date.getUTCMonth() - start.getUTCMonth();
    const monthEnd = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    const include =
      rule.unit === 'day'
        ? days % rule.interval === 0
        : rule.unit === 'week'
          ? Math.floor((days + start.getUTCDay()) / 7) % rule.interval === 0 &&
            selected.includes(date.getUTCDay())
          : months % rule.interval === 0 && date.getUTCDate() === Math.min(start.getUTCDate(), monthEnd);
    if (!include) continue;
    const instant = days === 0 ? first.toISOString() : instantFor(date, format, first);
    if (new Date(instant) > cutoff) throw new Error('모든 반복 회차는 현재부터 1년 이내여야 합니다.');
    dates.push(instant);
    if (dates.length > 60) throw new Error('한 시리즈에 최대 60회까지 예약할 수 있습니다.');
    if (hasCount && dates.length === rule.count) break;
  }
  if (!dates.length) throw new Error('선택한 기간에 예약할 회차가 없습니다.');
  if (hasCount && dates.length !== rule.count) throw new Error('반복 횟수 또는 기간을 줄여 주세요.');
  return dates;
}

export function localScheduleClock(timeZone) {
  let formatter;
  try {
    if (typeof timeZone !== 'string' || !timeZone || timeZone.length > 100) throw Error();
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    });
  } catch {
    throw new Error('시간대를 확인해 주세요.');
  }
  return {
    localDate: (instant) => civilTime(instant, formatter).toISOString().slice(0, 10),
    localMinute: (instant) => civilTime(instant, formatter).toISOString().slice(0, 16),
    toInstant(value) {
      const text = value.replace(' ', 'T');
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text))
        throw new Error('예약 시각은 YYYY-MM-DD HH:mm 형식으로 입력해 주세요.');
      const wall = new Date(text + ':00Z');
      if (!Number.isFinite(wall.getTime()) || wall.toISOString().slice(0, 16) !== text)
        throw new Error('올바른 날짜와 시각을 입력해 주세요.');
      return instantFor(wall, formatter, wall);
    },
  };
}
