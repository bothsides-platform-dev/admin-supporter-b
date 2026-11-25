// Status list and confirmation dialog for missing required phrases, as in Posteady's editors.
const line = (p) => '"' + p.text + '" · ' + p.place + '에서 빠졌어요';

export function paintPhrases(box, problems, jump) {
  box.hidden = !problems.length;
  if (!problems.length) return box.replaceChildren();
  const list = document.createElement('ul');
  for (const p of problems) {
    const row = document.createElement('li');
    if (jump && p.index !== null) {
      const go = document.createElement('button');
      go.type = 'button';
      go.textContent = line(p);
      go.onclick = () => jump(p);
      row.append(go);
    } else row.textContent = line(p);
    list.append(row);
  }
  const head = document.createElement('strong');
  head.textContent = '필수 문구 ' + problems.length + '개를 확인하세요';
  box.replaceChildren(head, list);
}

// Resolves true to continue anyway. "돌아가서 고치기" only closes the dialog.
export function confirmPhrases(problems, continueLabel) {
  if (!problems.length) return Promise.resolve(true);
  const dialog = document.createElement('dialog');
  dialog.className = 'phrase-dialog';
  dialog.setAttribute('aria-labelledby', 'phrase-dialog-title');
  const title = document.createElement('h2');
  title.id = 'phrase-dialog-title';
  title.textContent = '필수 문구를 확인해 주세요';
  const list = document.createElement('ul');
  for (const p of problems) list.append(Object.assign(document.createElement('li'), { textContent: line(p) }));
  const back = Object.assign(document.createElement('button'), { type: 'button', textContent: '돌아가서 고치기' });
  const go = Object.assign(document.createElement('button'), {
    type: 'button',
    textContent: continueLabel,
    className: 'primary',
  });
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.append(back, go);
  dialog.append(title, list, actions);
  document.body.append(dialog);
  return new Promise((resolve) => {
    const close = (value) => {
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    back.onclick = () => close(false);
    go.onclick = () => close(true);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close(false);
    });
    dialog.showModal();
    back.focus();
  });
}
