/* Кабинет партнёра: организация, статус доступа, сколько позиций с партнёрской ценой, выход. */
(function () {
  const auth = window.ApexAuth;
  const { esc, money, productCard } = window.ApexUI;
  const { products } = window.APEX_DATA;
  const root = document.getElementById('account-root');

  if (auth.isManager) { location.replace('admin.html'); return; }
  if (!auth.isPartner) { location.replace('login.html?back=account.html'); return; }

  function companyPicker(user) {
    const active = user.company;
    const companies = user.companies || [active];
    const pending = user.applications || [];
    return `<section class="company-picker" id="companies" aria-labelledby="company-picker-title">
      <div class="company-title">
        <h2 id="company-picker-title">Мои организации</h2>
        <a class="button button-dark" href="partner.html">Добавить организацию</a>
      </div>
      ${companies.length > 1 ? '<p class="hint">У каждой организации свои цены, корзина и заявки.</p>' : ''}
      <div class="company-list">
        ${companies.map(c => `<button type="button" class="company-choice" data-company="${esc(c.key)}"
          aria-pressed="${active.key === c.key}" ${active.key === c.key ? 'disabled' : ''}>
          <span><b>${esc(c.name)}</b><small>ИНН ${esc(c.inn)}</small></span>
          <strong>${active.key === c.key ? 'Выбрана' : 'Выбрать'}</strong>
        </button>`).join('')}
        ${pending.map(c => `<div class="company-choice is-pending">
          <span><b>${esc(c.name)}</b><small>ИНН ${esc(c.inn)}</small></span><strong>На проверке</strong>
        </div>`).join('')}
      </div>
      <p class="form-msg" id="company-msg" role="status"></p>
    </section>`;
  }

  async function loadOrders(key) {
    const box = document.getElementById('recent-orders');
    if (!key) return;
    const statuses = { new: 'Новая', work: 'В работе', done: 'Закрыта' };
    box.innerHTML = '<h2>Последние заявки</h2><p class="hint">Загружаем заявки…</p>';
    try {
      const result = await auth.api('/api/account/orders?companyKey=' + encodeURIComponent(key));
      if (auth.user?.company.key !== key || result.companyKey !== key) return;
      box.innerHTML = '<h2>Последние заявки</h2>' + (result.orders.length ? result.orders.map(order =>
        `<details class="account-order"><summary>
          <b>${esc(order.id)}</b><span>${new Date(order.createdAt).toLocaleDateString('ru-RU')}</span>
          <span>${esc(statuses[order.status] || order.status)}</span>
          <b>${order.total ? money(order.total) : 'По запросу'}</b>
        </summary><ul>${order.items.map(item => `<li>${esc(item.title || item.sku)} · ${esc(item.qty)} шт.</li>`).join('')}</ul></details>`
      ).join('') : '<p class="hint">У этой организации пока нет недавних заявок.</p>');
    } catch (err) {
      box.innerHTML = '<h2>Последние заявки</h2><p class="hint">Не удалось загрузить заявки.</p><button type="button" class="button button-ghost">Повторить</button>';
      box.querySelector('button').addEventListener('click', () => loadOrders(key));
    }
  }

  const render = (user, prices) => {
    const c = user.company;
    const priced = prices ? products.filter(p => prices[p.sku]) : [];
    const sample = priced.filter(p => p.image).slice(0, 4);
    root.innerHTML = `
      ${companyPicker(user)}
      <div class="account-head">
        <div>
          <p class="pdp-kicker">Кабинет партнёра</p>
          <h1>${esc(c.name)}</h1>
          <p class="category-lead">ИНН ${esc(c.inn)} · ${esc(c.contact)} · ${esc(user.email)}</p>
        </div>
        <button type="button" class="button button-ghost" id="logout">Выйти</button>
      </div>
      <p class="hint">Фактическое расположение: ${esc([c.region, c.locality].filter(Boolean).join(', ') || 'не указано — сообщите менеджеру')}${c.locality ? (c.locationVerified ? ' · проверено менеджером' : ' · ожидает проверки') : ''}</p>
      <div class="account-grid">
        <article class="account-tile"><span>Доступ</span><b class="is-ok">Открыт</b><small>Заявка ${esc(c.id)}</small></article>
        <article class="account-tile"><span>Позиции с вашей ценой</span><b>${prices ? priced.length : '—'}</b><small>${prices ? (priced.length ? 'Цена показана в каталоге и карточках товаров' : 'Менеджер ещё готовит цены — позиции появятся здесь') : 'Не удалось загрузить цены. Обновите страницу.'}</small></article>
        <article class="account-tile"><span>Менеджер</span><b>+7 (933) 023-88-43</b><small><a class="link" href="mailto:idea@apexwolt.ru">idea@apexwolt.ru</a></small></article>
      </div>
      <section id="recent-orders"></section>
      ${sample.length ? `<section class="account-sample"><div class="block-head"><h2>Ваши цены в каталоге</h2><a class="link" href="catalog.html">Весь каталог</a></div>
        <div class="products is-grid">${sample.map(p => productCard(p)).join('')}</div></section>` : ''}
      <p class="hint">Цены партнёра действуют для вашей организации и подтверждаются менеджером в ответ на заявку. Заявка — не оплата и не договор.</p>`;
    const choices = root.querySelectorAll('button[data-company]');
    for (const button of choices) button.addEventListener('click', async () => {
      const status = root.querySelector('#company-msg');
      choices.forEach(el => { el.disabled = true; });
      status.textContent = 'Переключаем организацию…';
      try {
        await auth.chooseCompany(button.dataset.company);
      } catch (error) {
        if (error.status === 401) { location.replace('login.html'); return; }
        status.textContent = error.message;
        choices.forEach(el => { el.disabled = el.getAttribute('aria-pressed') === 'true'; });
      }
    });
    document.getElementById('logout').addEventListener('click', () => auth.logout());
  };

  auth.api('/api/me')
    .then(json => { auth.updateUser(json.user); return auth.loadPrices(); })
    .then(prices => {
      if (auth.isPartner) {
        render(auth.user, prices);
        loadOrders(auth.user.company.key);
        if (location.hash === '#companies') document.getElementById('companies').scrollIntoView({block:'start'});
      }
      else location.replace('login.html?back=account.html');
    })
    .catch(err => {
      if (err.status === 401) { location.replace('login.html?back=account.html'); return; }
      root.innerHTML = `<div class="empty empty-wide"><b>Кабинет временно недоступен</b><span>${esc(err.message)}</span><button type="button" class="button button-dark" id="account-reload">Обновить</button></div>`;
      document.getElementById('account-reload').addEventListener('click', () => location.reload());
    });
})();
