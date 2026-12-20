// A popstate listener mounted by an editor can run after the App Router on soft navigation.
// Let the active editor keep its inputs before the router replaces that screen.
window.addEventListener('popstate', (event) => {
  if (!document.dispatchEvent(new Event('admin:history-traversal', { cancelable: true }))) {
    event.stopImmediatePropagation();
  }
});
