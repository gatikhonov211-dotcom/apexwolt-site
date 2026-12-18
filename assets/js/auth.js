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

  function withSelection(user) {
    if (user?.role !== 'partner' || session?.user.email !== user.email) return user;
    const active = session.user.company;
    const company = user.companies?.find(c => active?.key ? c.key === active.key : c.inn === active?.inn);
    return company ? { ...user, company } : user;
  }

  // Выбор хранится в текущей вкладке, поэтому две вкладки могут работать с разными ИНН.
  async function chooseCompany(key) {
    const token = session?.token;
    const { user } = await api('/api/me');
    const company = user.companies?.find(c => c.key === key);
    if (!company || !token || token !== session?.token) throw new Error('Доступ изменился. Обновите кабинет.');
    saveSession({ ...session, user: { ...user, company } });
    prices = null;
    priceRequest = null;
    location.reload();
  }

  function setSession(token, user, expiresAt) {
    user = withSelection(user);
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
    const key = session.user.company?.key;
    const stillCurrent = () => session?.token === token && session.user.company?.key === key;
    priceRequest = api('/api/prices' + (key ? '?companyKey=' + encodeURIComponent(key) : '')).then(json => {
      if (!stillCurrent()) return null;
      if (key && key !== json.companyKey) throw new Error('Обновите кабинет');
      prices = json.ready ? json.prices : {};
      return prices;
    }).catch(() => {
      if (stillCurrent()) pricesFailed = true;
      return null;
    }).finally(() => {
      if (stillCurrent()) {
        priceRequest = null;
        priceEvent();
      }
    });
    return priceRequest;
  }

  window.ApexAuth = {
    api, setSession, logout, loadPrices, chooseCompany,
    updateUser(user) {
      if (!session) return;
      const next = withSelection(user);
      const changed = session.user.company?.key !== next.company?.key;
      saveSession({ ...session, user: next });
      if (changed) location.reload();
    },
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
