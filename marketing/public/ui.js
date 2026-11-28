export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'className') node.className = value;
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) if (child != null) node.append(child);
  return node;
}
export const panel = (...nodes) => el('section', { className: 'panel stack' }, ...nodes);
export const heading = (text) => el('div', { className: 'view-head' }, el('h1', {}, text));
export const field = (label, input) => el('label', { className: 'field' }, label, input);
export const option = (value, text) => el('option', { value }, text);
export const button = (text, action, primary = false) =>
  el('button', { type: 'button', className: primary ? 'primary' : '', onclick: action }, text);
export const link = (text, view) => el('a', { className: 'button', href: '#' + view }, text);
export const muted = (text) => el('p', { className: 'muted' }, text);
export const record = (title, detail, ...actions) =>
  el(
    'div',
    { className: 'record' },
    el('div', {}, el('strong', {}, title), detail ? el('small', {}, detail) : null),
    el('div', { className: 'actions' }, ...actions),
  );
export function form(submitText, fields, action) {
  const error = el('p', { className: 'error', role: 'alert' });
  const submit = el('button', { className: 'primary', type: 'submit' }, submitText);
  const f = el('form', { className: 'form-stack' }, ...fields, submit, error);
  f.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    try {
      await action(new FormData(f), f);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });
  return f;
}
export function actionButton(label, task, notify) {
  return button(label, async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      await task();
    } catch (err) {
      notify(err.message);
    } finally {
      b.disabled = false;
    }
  });
}
// Canvas drawings take their text and rule colours from the page's theme.
export const themeColor = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue('--' + name).trim();
