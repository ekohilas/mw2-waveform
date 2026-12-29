// A small WebDriver client for real iPhones on BrowserStack. No dependencies,
// so that nothing else runs next to the access key.
const { BROWSERSTACK_USERNAME: USER, BROWSERSTACK_ACCESS_KEY: KEY } = process.env;
const HUB = 'https://hub-cloud.browserstack.com/wd/hub';
const API = 'https://api.browserstack.com/automate';

async function call(url, { method = 'GET', body, timeout = 120_000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${USER}:${KEY}`).toString('base64')}`,
      'content-type': 'application/json',
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* reported below */ }
  if (!res.ok || !json) {
    const why = json?.value?.message || json?.message || text;
    // GitHub masks the secrets too; this also covers local runs.
    throw new Error(`BrowserStack ${res.status}: ${String(why).slice(0, 500).replaceAll(KEY, '***').replaceAll(USER, '***')}`);
  }
  return json;
}

/** Plan name and how many phones may run at once. Uses no testing time. */
export async function plan() {
  if (!USER || !KEY) throw new Error('BROWSERSTACK_USERNAME and BROWSERSTACK_ACCESS_KEY are not set');
  const p = await call(`${API}/plan.json`);
  return { name: p.automate_plan, parallel: p.parallel_sessions_max_allowed, running: p.parallel_sessions_running };
}

/** Real iPhones on offer, as { device, os_version }. Uses no testing time. */
export async function iphones() {
  const all = await call(`${API}/browsers.json`);
  return all.filter((b) => b.browser === 'iphone' && String(b.real_mobile) === 'true')
    .map(({ device, os_version }) => ({ device, os_version }));
}

/** Open Safari on a phone, run fn({ go, run, shoot }), and always hand the phone back. */
export async function withPhone({ device, os_version, network }, name, fn) {
  const { value } = await call(`${HUB}/session`, {
    method: 'POST',
    timeout: 300_000,
    body: { capabilities: { alwaysMatch: {
      browserName: 'safari',
      'bstack:options': {
        deviceName: device, osVersion: os_version, realMobile: 'true',
        projectName: 'mw2-waveform', sessionName: name,
        // Recording the screen could slow down what is being measured.
        video: 'false', debug: 'false', networkLogs: 'false', consoleLogs: 'disable',
        ...(network && { networkProfile: network }),
      },
    } } },
  });
  const at = `${HUB}/session/${value.sessionId}`;
  try {
    return await fn({
      go: (url) => call(`${at}/url`, { method: 'POST', body: { url } }),
      /** Run a function in the page; its arguments and result must be JSON. */
      run: async (f, ...args) => (await call(`${at}/execute/sync`, {
        method: 'POST', body: { script: `return (${f}).apply(null, arguments)`, args },
      })).value,
      /** Photograph the screen. Gives a PNG. */
      shoot: async () => Buffer.from((await call(`${at}/screenshot`)).value, 'base64'),
    });
  } finally {
    await call(at, { method: 'DELETE' }).catch((e) => console.error(`Closing the session failed: ${e.message}`));
  }
}
