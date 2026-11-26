// All browser modules live beside the app entry point, including the service worker.
const directory = new URL('.', import.meta.url).pathname;
export const appPath = (path) => directory + path.slice(1);
