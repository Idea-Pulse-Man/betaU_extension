/*
 * betaU 1.9.0, in the Upwork page's own world (manifest: world MAIN, document_start).
 *
 * Upwork's pages ask Upwork's API themselves (POST /api/graphql/v1?alias=userJobSearch for a
 * search, another alias for a job's details), signed in as you. betaU notes each such request
 * and its answer, so a watch can send the same request again from this tab instead of reloading
 * the page or opening the job (watch.js, refresh method "Upwork API"). Nothing is changed: the
 * page's requests go out and come back as before.
 *
 * The notes stay in this page (window[Symbol.for('betaU.gql')]) and go to betaU's own content
 * script (content.js) by window.postMessage, which passes them to betaU's background.
 */
(function () {
  'use strict';
  const KEY = Symbol.for('betaU.gql');
  if (window[KEY]) return;
  const store = { records: {}, hello: false };
  Object.defineProperty(window, KEY, { value: store });

  const GQL = /\/api\/graphql\//;
  /**
   * Every answer is passed on (up to 3 MB): betaU's background tells a search, a job's details and a
   * client's history apart by what they hold, whatever Upwork names them, and keeps only those.
   */
  const MAX_ANSWER = 3_000_000;

  const aliasOf = (url) => {
    try {
      return new URL(url, location.href).searchParams.get('alias') || '';
    } catch {
      return '';
    }
  };

  const headersOf = (h) => {
    const out = {};
    try {
      if (!h) return out;
      if (typeof Headers !== 'undefined' && h instanceof Headers) h.forEach((v, k) => (out[k] = v));
      else if (Array.isArray(h)) for (const [k, v] of h) out[k] = v;
      else for (const k of Object.keys(h)) out[k] = String(h[k]);
    } catch {}
    return out;
  };

  function post(rec, json) {
    try {
      let answer = null;
      if (json) {
        const size = JSON.stringify(json).length;
        if (size <= MAX_ANSWER) answer = json;
      }
      window.postMessage({ betaUGql: 1, rec, json: answer }, location.origin);
    } catch {}
  }

  function noted(rec, status, json) {
    if (!rec.alias) return;
    rec.status = status;
    rec.at = Date.now();
    if (status >= 200 && status < 300 && json && json.data) {
      // The answer too: betaU's content script starts after the page's first requests, and asks for them again.
      store.records[rec.alias] = { ...rec, json };
    }
    post(rec, json);
  }

  // betaU's content script starts later: it asks for what was noted before it.
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.betaUGqlHello !== 1) return;
    for (const r of Object.values(store.records)) {
      const { json, ...rec } = r;
      post(rec, json);
    }
  });

  // ---------------------------------------------------------------- fetch

  const realFetch = window.fetch;
  if (typeof realFetch === 'function') {
    const wrapped = function (input, init) {
      const promise = realFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : input && (input.href || input.url);
        if (url && GQL.test(url)) {
          const isRequest = typeof Request !== 'undefined' && input instanceof Request;
          const rec = {
            alias: aliasOf(url),
            url: new URL(url, location.href).href,
            method: String((init && init.method) || (isRequest && input.method) || 'GET').toUpperCase(),
            headers: { ...headersOf(isRequest ? input.headers : null), ...headersOf(init && init.headers) },
            body: init && typeof init.body === 'string' ? init.body : null,
          };
          const bodyLater = !rec.body && isRequest && rec.method !== 'GET' ? input.clone().text().catch(() => null) : Promise.resolve(rec.body);
          promise
            .then((res) =>
              Promise.all([bodyLater, res.clone().json().catch(() => null)]).then(([body, json]) => {
                rec.body = body;
                noted(rec, res.status, json);
              }),
            )
            .catch(() => undefined);
        }
      } catch {}
      return promise;
    };
    try {
      Object.defineProperty(wrapped, 'toString', { value: () => realFetch.toString() });
    } catch {}
    window.fetch = wrapped;
  }

  // ---------------------------------------------------------------- XMLHttpRequest

  const XHR = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (XHR) {
    const open = XHR.open;
    const setHeader = XHR.setRequestHeader;
    const send = XHR.send;
    const recs = new WeakMap();
    XHR.open = function (method, url) {
      try {
        const href = String(url);
        if (GQL.test(href)) recs.set(this, { alias: aliasOf(href), url: new URL(href, location.href).href, method: String(method || 'GET').toUpperCase(), headers: {}, body: null });
        else recs.delete(this);
      } catch {}
      return open.apply(this, arguments);
    };
    XHR.setRequestHeader = function (name, value) {
      try {
        const rec = recs.get(this);
        if (rec) rec.headers[name] = String(value);
      } catch {}
      return setHeader.apply(this, arguments);
    };
    XHR.send = function (body) {
      try {
        const rec = recs.get(this);
        if (rec) {
          rec.body = typeof body === 'string' ? body : null;
          this.addEventListener('load', () => {
            try {
              const json = this.responseType === 'json' ? this.response : this.responseType === '' || this.responseType === 'text' ? JSON.parse(this.responseText) : null;
              noted(rec, this.status, json);
            } catch {
              noted(rec, this.status, null);
            }
          });
        }
      } catch {}
      return send.apply(this, arguments);
    };
  }
})();
