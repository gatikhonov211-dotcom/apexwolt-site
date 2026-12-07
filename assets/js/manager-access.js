/* Управление территориальными менеджерами — только для администратора. */
(function () {
  const auth = window.ApexAuth, { esc } = window.ApexUI;
  const root = document.getElementById('adm-staff');
  if (!root) return;
  let territories = [];
  const key = t => JSON.stringify([t.region.toLowerCase().trim(), t.locality.toLowerCase().trim()]);
  const form = m => `<form class="manager-access-form partner-form">
    <div class="field"><label>Email для входа<input name="email" type="email" required maxlength="254" value="${esc(m?.email || '')}"${m ? ' readonly' : ''}></label></div>
    <div class="field"><label>Имя менеджера<input name="name" maxlength="120" value="${esc(m?.name || '')}"></label></div>
    <fieldset><legend>Разрешённые населённые пункты</legend>
      <p class="hint">Список формируется из проверенных территорий компаний. Добавьте или исправьте территорию в карточке компании, затем обновите страницу.</p>
      <div class="manager-territories">${territories.map((t, i) => `<label class="check"><input type="checkbox" data-territory value="${i}"${m?.territories.some(v => key(v) === key(t)) ? ' checked' : ''}><span>${esc(t.region)} · ${esc(t.locality)}</span></label>`).join('') || '<p class="hint">Проверенных территорий пока нет. Менеджера можно сохранить без назначений — он не увидит заказов.</p>'}</div>
    </fieldset>
    <label class="check"><input name="active" type="checkbox"${!m || m.active ? ' checked' : ''}><span>Доступ включён</span></label>
    <p class="form-msg" role="status"></p>
    <button type="submit" class="button button-dark">${m ? 'Сохранить доступ' : 'Добавить менеджера'}</button>
  </form>`;
  async function load() {
    if (!auth.isAdmin) { root.innerHTML = ''; return; }
    try {
      const data = await auth.api('/api/admin/managers');
      territories = [...new Map([...data.territories, ...data.managers.flatMap(m => m.territories)].map(t => [key(t), t])).values()];
      root.innerHTML = `<p class="hint">Полный доступ: ${data.admins.map(esc).join(', ')}</p>
        ${data.managers.map(m => `<details class="manager-access-card"><summary>${esc(m.name || m.email)} · ${m.active ? 'включён' : 'отключён'} · территорий: ${m.territories.length}</summary>${form(m)}</details>`).join('')}
        <h3>Новый менеджер</h3>${form()}`;
    } catch (err) { root.innerHTML = `<p class="form-msg is-error" role="alert">${esc(err.message)}</p><button type="button" class="button button-ghost" data-staff-retry>Повторить</button>`; }
  }
  root.addEventListener('click', e => { if (e.target.closest('[data-staff-retry]')) load(); });
  root.addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    if (!f.reportValidity()) return;
    const msg = f.querySelector('.form-msg'), button = f.querySelector('[type=submit]');
    const body = { email: f.elements.email.value.trim(), name: f.elements.name.value.trim(), active: f.elements.active.checked,
      territories: [...f.querySelectorAll('[data-territory]:checked')].map(el => territories[Number(el.value)]) };
    button.disabled = true; msg.textContent = 'Сохраняем доступ…';
    try { await auth.api('/api/admin/managers', { method: 'POST', body }); await load(); window.ApexUI.toast('Доступ менеджера сохранён. Вход — по коду из письма.'); }
    catch (err) { msg.textContent = err.message; msg.className = 'form-msg is-error'; button.disabled = false; }
  });
  window.ApexManagerUI = { load };
})();
