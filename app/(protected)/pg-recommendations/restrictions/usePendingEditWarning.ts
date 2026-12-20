import { useEffect, type RefObject } from 'react';

export function usePendingEditWarning(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const dirty = () => !!root.current?.querySelector('[data-pending-edit]');
    const confirmLeave = () => window.confirm('저장하지 않은 내용이 사라져요. 다른 화면으로 이동할까요?');
    const warn = (e: BeforeUnloadEvent) => {
      if (!dirty()) return;
      e.preventDefault();
      e.returnValue = true;
    };
    const navigate = (e: MouseEvent) => {
      if (
        e.defaultPrevented ||
        e.button !== 0 ||
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        !(e.target instanceof Element)
      )
        return;
      const a = e.target.closest('a[href]');
      if (
        !(a instanceof HTMLAnchorElement) ||
        a.target === '_blank' ||
        a.hasAttribute('download') ||
        !dirty()
      )
        return;
      const url = new URL(a.href, window.location.href);
      if (
        !['https:', 'http:'].includes(url.protocol) ||
        (url.origin === location.origin &&
          url.pathname === location.pathname &&
          url.search === location.search)
      )
        return;
      if (!confirmLeave()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    // A same-document history traversal has already changed the URL at popstate.
    // Run before the router and return to the editor's entry on cancellation.
    const editor = new URL(window.location.href);
    const editorState = window.history.state;
    const editorIndex = window.navigation?.currentEntry?.index;
    let restoring = false;
    const traverse = (event: Event) => {
      const samePage = location.pathname === editor.pathname && location.search === editor.search;
      if (samePage) {
        if (restoring) event.preventDefault();
        restoring = false;
        return;
      }
      if (!dirty() || confirmLeave()) return;
      event.preventDefault();
      const index = window.navigation?.currentEntry?.index;
      if (editorIndex != null && index != null && editorIndex >= 0 && index >= 0 && editorIndex !== index) {
        restoring = true;
        window.history.go(editorIndex - index);
      } else {
        // Older browsers expose no entry index. Restore the saved route and router state.
        window.history.pushState(editorState, '', editor.href);
      }
    };
    document.addEventListener('admin:history-traversal', traverse);
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', navigate, true);
    return () => {
      document.removeEventListener('admin:history-traversal', traverse);
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', navigate, true);
    };
  }, [root]);
}
