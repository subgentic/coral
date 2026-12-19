// A node test that imports the dashboard's real modules must end when its checks are done, not when the page's long timers fire (task #27576, goal #460).
// Some modules start a long timer as they load or start: render.js's "Still loading your agents" notice (30 s, #26921), notifications.js's pinned-bar watch (12 s),
// overload.js's 30 s polls. In a browser that is right; in node a ref'd timer keeps the process alive after the last assertion: 32 test:cloud checks sat 30 s each
// (test:cloud 1323 s, 986 s of it idle, task #27566). This preload un-refs intervals and timeouts of LONG_MS or more when the page's own code (coral-go/pkg/frontend/static) starts
// it, so node exits once nothing else is pending. The timer still fires if the test is still running. A timer the test itself starts is left as it is: a test that
// waits on its own long timer keeps waiting.
// Loaded by helpers/jsdom_env.mjs, and by every test:cloud check through NODE_OPTIONS (run_cloud_checks.mjs), so a test with its own stand-in window gets it too.
// #27886: the default Teams list now reaches the Hub join display clock (1 s).
// Page-owned intervals may tick while tests run, but must never keep Node alive after assertions.
export const LONG_MS = 10000;

// A stack frame in the page's source: a file URL or a path (either slash) under pkg/frontend/static.
const APP_FRAME = /[\\/]pkg[\\/]frontend[\\/]static[\\/]/;

/** Whether the frame that called setTimeout/setInterval (the first one after the wrapper) is the page's own code. */
export function calledFromApp(stack) {
  const frames = String(stack || '').split('\n').filter(l => /^\s+at /.test(l));
  return APP_FRAME.test(frames[1] || ''); // frames[0] is the wrapper below
}

function wrap(name) {
  const original = globalThis[name];
  if (typeof original !== 'function' || original.__coralUnrefLong) return;
  const wrapped = function (fn, ms, ...args) {
    const t = original.call(this, fn, ms, ...args);
    if ((name === 'setInterval' || Number(ms) >= LONG_MS) && typeof t?.unref === 'function' && calledFromApp(new Error().stack)) t.unref();
    return t;
  };
  Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original)); // util.promisify.custom and the rest
  Object.defineProperty(wrapped, '__coralUnrefLong', { value: true });
  globalThis[name] = wrapped;
}

wrap('setTimeout');
wrap('setInterval');
