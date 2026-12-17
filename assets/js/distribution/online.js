'use strict';
(function () {
  const auth = window.ApexAuth;
  const section = document.getElementById('dashboard-main');
  const accessPanel = document.getElementById('dashboard-access');
  const message = document.getElementById('dashboard-access-message');
  const link = document.getElementById('dashboard-admin-link');
  const summary = document.getElementById('b2b-summary');
  const rows = document.getElementById('b2b-rows');
  const syncDate = document.getElementById('dashboard-cloud-date');
  const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Krasnoyarsk' });
  const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' });
  const statuses = { new: 'Новая', work: 'В работе', done: 'Закрыта' };
  let cached, version, checkedAt;

  function showBlocked(text) {
    section.hidden = true;
    accessPanel.hidden = false;
    message.textContent = text;
    if (!auth.user) { link.href = 'login.html'; link.textContent = 'Войти в APEXWOLT'; }
    cached = version = undefined;
  }

  function drawRequests(report) {
    if (checkedAt === report.checkedAt) return;
    checkedAt = report.checkedAt;
    summary.textContent = report.orders.length
      ? 'Заявок: ' + report.orders.length + ' · Обновлено ' + date.format(new Date(checkedAt))
      : 'Заявок с сайта пока нет.';
    rows.replaceChildren(...report.orders.map(item => {
      const row = document.createElement('tr');
      const values = [item.id, date.format(new Date(item.createdAt)), statuses[item.status] || '—', item.quantity, money.format(item.total)];
      values.forEach((value, index) => {
        const cell = row.insertCell();
        cell.textContent = String(value);
        if (index > 2) cell.className = 'num';
      });
      return row;
    }));
  }

  async function decode(payload) {
    const bytes = Uint8Array.from(atob(payload), character => character.charCodeAt(0));
    const compressed = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(compressed).json();
  }

  if (auth.user) message.textContent = 'Проверяем доступ владельца…';
  else showBlocked('Войдите под аккаунтом владельца APEXWOLT.');
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && auth.user) window.refreshOverview?.();
  });
  window.B2BDashboard = {
    hasAccess: () => Boolean(auth.user),
    async load() {
      if (!auth.user) { showBlocked('Войдите под аккаунтом владельца APEXWOLT.'); return null; }
      try {
        const response = await auth.api('/api/admin/distribution/overview' + (version ? '?version=' + version : ''));
        if (response.payload) cached = await decode(response.payload);
        version = response.version;
        drawRequests(response);
        window.updateBudget?.(cached?.budget, response.budgetSettings);
        window.ExpenseDashboard?.update(cached?.profitability || { entries: null, sales: [] });
        syncDate.textContent = response.syncedAt
          ? 'Синхронизировано с ПК ' + date.format(new Date(response.syncedAt)) + ' · Красноярск'
          : 'Ожидаем первую синхронизацию с компьютера.';
        accessPanel.hidden = true;
        section.hidden = false;
        return cached || { data: null, partnerNames: {}, error: '' };
      } catch (error) {
        showBlocked(error.status === 401 || error.status === 403
          ? 'Доступ к отчёту есть только у владельца APEXWOLT.'
          : 'Не удалось загрузить отчёт. Проверьте интернет и обновите страницу.');
        return null;
      }
    },
    refresh: () => Promise.resolve()
  };
})();
