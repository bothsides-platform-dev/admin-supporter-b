import { excerpt, findExpressions } from './expressions.js';

export const brandSettings = (api) =>
  api('/api/personas')
    .then((r) => ({ terms: r.settings?.terms ?? [], phrases: r.settings?.phrases ?? [] }))
    .catch(() => ({ terms: [], phrases: [] }));
export const bannedTerms = (api) => brandSettings(api).then((s) => s.terms);

// Sections are {label, text, jump?(match)}. A jump moves the person to the text, as in Posteady.
export function checkSections(terms, sections) {
  const report = findExpressions(terms, sections);
  return {
    total: report.total,
    items: report.matches.map((m) => {
      const section = sections[m.section];
      return {
        label: m.label,
        term: m.term,
        excerpt: excerpt(section.text, m),
        jump: section.jump && (() => section.jump(m)),
      };
    }),
  };
}

export function paintBanned(box, { total, items }, note, limit = 10) {
  box.hidden = !total;
  if (!total) return box.replaceChildren();
  const list = document.createElement('ul');
  for (const item of items.slice(0, limit)) {
    const row = document.createElement('li'),
      text = item.label + ' · ' + item.term + ' — ' + item.excerpt;
    if (item.jump) {
      const go = document.createElement('button');
      go.type = 'button';
      go.textContent = text;
      go.onclick = item.jump;
      row.append(go);
    } else row.textContent = text;
    list.append(row);
  }
  const head = document.createElement('strong'),
    small = document.createElement('small');
  head.textContent = '금칙어 ' + total + '곳';
  small.textContent = (total > limit ? '먼저 나온 ' + limit + '곳을 표시했습니다. ' : '') + note;
  box.replaceChildren(head, list, small);
}

export function selectText(field, match) {
  if (!field) return;
  field.focus();
  field.setSelectionRange?.(match.start, match.end);
  field.scrollIntoView?.({ block: 'center' });
}
