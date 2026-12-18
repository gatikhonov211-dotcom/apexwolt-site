/* Страница «Стать партнёром»: автозаполнение реквизитов по ИНН (через backend → DaData) и отправка заявки. */
(function () {
  const API = window.APEX_API;
  const form = document.getElementById('partner-form');
  const f = name => form.elements[name];
  const innMsg = document.getElementById('pf-inn-msg');
  const formMsg = document.getElementById('pf-msg');
  const findBtn = document.getElementById('pf-find');
  const submitBtn = document.getElementById('pf-submit');
  const auth = window.ApexAuth;
  const adding = auth?.isPartner;
  if (adding) {
    const company = auth.user.company;
    document.querySelector('.partner-intro h1').textContent = 'Добавить организацию';
    document.querySelector('.partner-intro .category-lead').textContent =
      'Укажите новый ИНН. После одобрения вы сможете выбирать организацию в кабинете. Для каждой компании действуют свои цены.';
    document.querySelector('.breadcrumbs [aria-current]').textContent = 'Добавить организацию';
    f('email').value = auth.user.email;
    f('email').readOnly = true;
    f('contactName').value = company.contact || '';
    f('phone').value = company.phone || '';
    f('position').value = company.position || '';
    const back = document.querySelector('#partner-done a');
    back.href = 'account.html#companies';
    back.textContent = 'Вернуться в кабинет';
  }
  const cardInput = f('companyCard');
  const cardName = document.getElementById('pf-card-name');
  const cardRemove = document.getElementById('pf-card-remove');
  const showCard = () => {
    const file = cardInput.files[0];
    cardName.textContent = file?.name || '';
    cardName.hidden = cardRemove.hidden = !file;
  };
  cardInput.addEventListener('change', showCard);
  cardRemove.addEventListener('click', () => { cardInput.value = ''; showCard(); cardInput.focus(); });

  function readCard(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(new Error('Не удалось прочитать скан. Выберите файл повторно.'));
      reader.readAsDataURL(file);
    });
  }

  // Та же проверка контрольных цифр, что и на сервере (backend/inn.mjs) — без лишних запросов.
  const isValidInn = s => {
    if (!/^\d{10}(\d{2})?$/.test(s)) return false;
    const d = [...s].map(Number);
    const c = w => w.reduce((sum, k, i) => sum + k * d[i], 0) % 11 % 10;
    if (d.length === 10) return c([2, 4, 10, 3, 5, 9, 4, 6, 8]) === d[9];
    return c([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === d[10] && c([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === d[11];
  };
  const setMsg = (el, text, kind = 'error') => { el.textContent = text; el.className = `${el.id === 'pf-msg' ? 'form-msg' : 'field-msg'} is-${kind}`; };

  if (!API) {
    setMsg(formMsg, 'Онлайн-регистрация скоро заработает. Пока оставьте заявку менеджеру по телефону +7 (933) 023-88-43 или на idea@apexwolt.ru.', 'info');
    findBtn.disabled = true;
    submitBtn.disabled = true;
  } else {
    fetch(`${API}/api/health`, { cache: 'no-store', signal: AbortSignal.timeout(5000) })
      .then(res => res.ok ? res.json() : null)
      .then(status => {
        if (status?.features?.companyCard !== true) return;
        const fieldset = document.getElementById('pf-card-fieldset');
        fieldset.hidden = fieldset.disabled = false;
      })
      .catch(() => { /* Регистрация без скана остаётся доступной. */ });
  }

  for (const name of ['region', 'locality']) f(name).addEventListener('input', () => { f('locationConfirmed').checked = false; });

  f('inn').addEventListener('input', () => {
    f('region').value = ''; f('locality').value = ''; f('locationConfirmed').checked = false;
    f('inn').value = f('inn').value.replace(/\D/g, '').slice(0, 12);
    f('inn').classList.remove('is-invalid');
    innMsg.textContent = '';
  });

  const lookup = async () => {
    const inn = f('inn').value.trim();
    if (!isValidInn(inn)) { f('inn').classList.add('is-invalid'); setMsg(innMsg, 'Проверьте ИНН: 10 цифр для организации или 12 для ИП'); f('inn').focus(); return; }
    findBtn.disabled = true;
    setMsg(innMsg, 'Ищем организацию…', 'info');
    try {
      const res = await fetch(`${API}/api/company?inn=${encodeURIComponent(inn)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) { setMsg(innMsg, json.error || 'Не удалось найти организацию, заполните реквизиты вручную'); return; }
      if (f('inn').value.trim() !== inn) return;
      const c = json.company;
      f('companyName').value = c.name;
      f('kpp').value = c.kpp;
      f('ogrn').value = c.ogrn;
      f('address').value = c.address;
      f('region').value = c.region || '';
      f('locality').value = c.locality || '';
      f('locationConfirmed').checked = false;
      setMsg(innMsg, c.active ? `Найдено: ${c.name}` : `Внимание: организация ${c.statusText || 'не действует'}. Заявку могут отклонить.`, c.active ? 'ok' : 'error');
      f(c.locality ? 'locationConfirmed' : 'locality').focus();
    } catch {
      setMsg(innMsg, 'Сервис поиска недоступен, заполните реквизиты вручную');
    } finally {
      findBtn.disabled = !API;
    }
  };
  findBtn.addEventListener('click', lookup);
  f('inn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); lookup(); } });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!API) return;
    form.querySelectorAll('.is-invalid').forEach(el => el.classList.remove('is-invalid'));
    const bad = [...form.elements].find(el => el.willValidate && !el.checkValidity());
    if (bad || !isValidInn(f('inn').value)) {
      const target = bad || f('inn');
      target.classList.add('is-invalid');
      setMsg(formMsg, target.name === 'consent' ? 'Нужно согласие на обработку персональных данных.' : target.name === 'inn' ? 'Проверьте ИНН.' : target.name === 'locationConfirmed' ? 'Подтвердите фактический населённый пункт компании.' : 'Заполните обязательные поля.');
      target.focus();
      return;
    }
    const card = cardInput.files[0];
    if (card && (!/\.(pdf|jpe?g|png)$/i.test(card.name) || !card.size || card.size > 1024 * 1024)) {
      setMsg(formMsg, 'Выберите PDF, JPG или PNG размером до 1 МБ.');
      cardInput.focus();
      return;
    }
    const payload = Object.fromEntries(['inn', 'companyName', 'kpp', 'ogrn', 'address', 'region', 'locality', 'contactName', 'position', 'email', 'phone', 'comment'].map(k => [k, f(k).value.trim()]));
    payload.consent = f('consent').checked;
    payload.locationConfirmed = f('locationConfirmed').checked;
    submitBtn.disabled = true;
    setMsg(formMsg, 'Отправляем…', 'info');
    try {
      if (card) {
        try { payload.companyCard = await readCard(card); }
        catch (error) { setMsg(formMsg, error.message); return; }
      }
      let json;
      if (adding) {
        if (!auth.isPartner) throw new Error('Войдите в кабинет заново.');
        json = await auth.api('/api/register', { method: 'POST', body: payload });
      } else {
        const res = await fetch(`${API}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw Object.assign(new Error(json.error || 'Не удалось отправить заявку'), { data: json });
      }
      document.getElementById('pf-id').textContent = json.id;
      form.hidden = true;
      const done = document.getElementById('partner-done');
      done.hidden = false;
      done.focus();
    } catch (err) {
      const errors = err.data?.errors;
      if (errors) {
        for (const key of Object.keys(errors)) f(key)?.classList.add('is-invalid');
        setMsg(formMsg, Object.values(errors)[0]);
      } else setMsg(formMsg, err.message || 'Сервер недоступен. Попробуйте позже или позвоните менеджеру: +7 (933) 023-88-43.');
    } finally {
      submitBtn.disabled = false;
    }
  });
})();
