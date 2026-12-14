/* Session credentials are scoped to this tab. Prices stay in memory. */
(function () {
  const API = window.APEX_API || '';
  const KEY = 'apex.auth.session.v2';
  const clear = (storage, keys) => {
    try { for (const key of keys) storage.removeItem(key); } catch { /* restricted browser storage */ }
  };
  clear(localStorage, ['apex.auth.token', 'apex.auth.user', 'apex.auth.lastEmail']);
  clear(sessionStorage, ['apex.partner.prices', 'apex.auth.me']);

  let session;
  try { session = JSON.parse(sessionStorage.getItem(KEY)); } catch { /* restricted browser storage */ }
  if (!(session?.token && session.expiresAt > Date.now())) session = null;
  let prices = null;
  let priceRequest = null;
  let pricesFailed = false;
  let timer;

  function saveSession(value) {
    session = value;
    try {
      if (value) sessionStorage.setItem(KEY, JSON.stringify(value));
      else sessionStorage.removeItem(KEY);
    } catch { /* restricted browser storage */ }
    clearTimeout(timer);
    if (value) timer = setTimeout(() => {
      expireSession();
      if (/(?:^|\/)(account|admin)\.html$/.test(location.pathname)) location.replace('login.html');
    }, Math.max(0, value.expiresAt - Date.now()));
  }

  function priceEvent() {
    document.dispatchEvent(new CustomEvent('apex:prices', { detail: prices }));
  }

  function setSession(token, user, expiresAt) {
    saveSession(token && user && expiresAt > Date.now() ? { token, user, expiresAt } : null);
    prices = null;
    priceRequest = null;
    pricesFailed = false;
  }

  function expireSession() {
    setSession(null, null, 0);
    priceEvent();
  }

  async function api(path, { method = 'GET', body } = {}) {
    if (!API) throw new Error('Кабинет пока недоступен');
    if (session && session.expiresAt <= Date.now()) expireSession();
    const token = session?.token;
    let res;
    try {
      res = await fetch(`${API}${path}`, {
        method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(25_000)
      });
    } catch { throw new Error('Нет связи с сервером — проверьте интернет и попробуйте ещё раз'); }
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 && token && session?.token === token) expireSession();
    if (!res.ok || json.ok === false) throw Object.assign(new Error(json.error || 'Сервис временно недоступен'), { status: res.status, data: json });
    return json;
  }

  async function logout(redirect = true) {
    try {
      if (session) await api('/api/auth/logout', { method: 'POST', body: {} });
    } catch {
      if (!redirect) throw new Error('Не удалось завершить сессию на сервере. Проверьте связь и повторите.');
      expireSession();
      location.replace('login.html?logout=local');
      return;
    }
    expireSession();
    if (redirect) location.replace('index.html');
  }

  async function loadPrices() {
    if (!session || session.user?.role !== 'partner') return null;
    if (prices) return prices;
    if (priceRequest) return priceRequest;
    const token = session.token;
    priceRequest = api('/api/prices').then(json => {
      if (session?.token !== token) return null;
      prices = json.ready ? json.prices : {};
      return prices;
    }).catch(() => {
      if (session?.token === token) pricesFailed = true;
      return null;
    }).finally(() => {
      if (session?.token === token) {
        priceRequest = null;
        priceEvent();
      }
    });
    return priceRequest;
  }

  window.ApexAuth = {
    api, setSession, logout, loadPrices,
    updateUser(user) { if (session) saveSession({ ...session, user }); },
    get user() { return session?.user; },
    get isPartner() { return session?.user?.role === 'partner'; },
    get isManager() { return ['manager', 'admin'].includes(session?.user?.role); },
    get isAdmin() { return session?.user?.role === 'admin'; },
    partnerPrice(sku) {
      if (!this.isPartner) return undefined;
      if (!prices) return pricesFailed ? false : null;
      return Object.hasOwn(prices, sku) ? prices[sku] : false;
    },
    homeUrl() { return this.isManager ? 'admin.html' : this.isPartner ? 'account.html' : 'login.html'; }
  };

  saveSession(session);
  window.addEventListener('pageshow', event => { if (event.persisted && session) location.reload(); });
  if (window.ApexAuth.isPartner) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', loadPrices);
    else loadPrices();
  }
})();
