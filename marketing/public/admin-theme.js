// Applies the console's theme choice (next-themes, key "admin-theme") before the first paint.
(() => {
  const system = matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    let choice;
    try {
      choice = localStorage.getItem('admin-theme');
    } catch {}
    document.documentElement.classList.toggle('dark', choice === 'dark' || (choice !== 'light' && system.matches));
  };
  apply();
  system.addEventListener('change', apply);
  addEventListener('storage', (event) => event.key === 'admin-theme' && apply());
})();
