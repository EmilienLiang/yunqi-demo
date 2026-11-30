// 下载重试：失败后最多再试 2 次（间隔 0.6 秒、2 秒）；小文件（贴图、JSON、配音）单次 20 秒超时。
// 成功路径不变：第一次请求照旧立即发出，并发数不变。
export const RETRY_GAPS = [600, 2000];
export const RETRY_TIMEOUT = 20000;
const sleepMs = ms => new Promise(r => setTimeout(r, ms));

/** 取一个小文件并读出内容（read：'arrayBuffer' | 'json' | 'text'）。断网、超时、5xx/408/429 重试；其余 4xx 不重试。全失败时抛出最后的原因 */
export async function fetchRetry(url, read = 'arrayBuffer', init = {}) {
  let last = null;
  for (let i = 0; i <= RETRY_GAPS.length; i++) {
    if (i) await sleepMs(RETRY_GAPS[i - 1]);
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), RETRY_TIMEOUT) : 0;
    try {
      const r = await fetch(url, ac ? Object.assign({}, init, { signal: ac.signal }) : init);
      if (!r.ok) {
        last = 'HTTP ' + r.status;
        if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) break;
        continue;
      }
      return await r[read]();
    } catch (e) {
      last = e && e.name === 'AbortError' ? 'timeout' : (e && e.message) || String(e);
    } finally { clearTimeout(timer); }
  }
  throw new Error(last || 'failed');
}

