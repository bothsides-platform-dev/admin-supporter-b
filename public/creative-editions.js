import { el, field, actionButton, option } from './ui.js';
const labels = new Intl.DisplayNames('ko', { type: 'language' });
export const editionName = (l) => (!l || l === 'und' ? '원본' : labels.of(l));
export function editionControls(node, { api, kind, id, readonly, save, open, notify }) {
  if (!node || !id) return;
  node.dataset.edition = id;
  const route = '/api/creative-editions/' + kind + '/' + id;
  void api(route)
    .then(({ editions }) => {
      if (!node.isConnected || node.dataset.edition !== id) return;
      const select = el(
        'select',
        { 'aria-label': '언어판 선택' },
        ...editions.map((e) => option(e.id, editionName(e.language))),
      );
      select.value = id;
      select.onchange = async () => {
        try {
          await save();
          await open(select.value);
        } catch (e) {
          notify(e.message);
          select.value = id;
        }
      };
      node.replaceChildren(field('언어판', select));
      if (!readonly) {
        const langs = el(
          'select',
          { 'aria-label': '추가할 언어' },
          ...['ko', 'en', 'ja', 'zh-Hans', 'zh-Hant', 'es', 'fr', 'de', 'vi', 'id', 'th', 'pt'].map(
            (l) => option(l, editionName(l)),
          ),
        );
        node.append(
          el(
            'details',
            {},
            el('summary', {}, '언어판 추가'),
            langs,
            actionButton(
              '이 언어의 편집본 열기',
              async () => {
                const src = await save();
                const r = await api(route, {
                  method: 'POST',
                  body: { language: langs.value, revision: src.revision ?? src.version },
                });
                await open(r.id);
              },
              notify,
            ),
          ),
        );
      }
    })
    .catch((e) => {
      if (node.isConnected) notify(e.message);
    });
}
