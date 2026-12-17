'use strict';
(() => {
  const panel = document.getElementById('budget');
  const dateOf = day => new Date((day - 25569) * 86400000);
  const iso = day => dateOf(day).toISOString().slice(0,10);
  const date = day => iso(day).split('-').reverse().join('.');
  const money = value => value == null ? '—' : value.toLocaleString('ru-RU', {maximumFractionDigits:2}) + ' ₽';
  const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] ?? 0), 0);

  function forecast(data, inputs) {
    const {asOf, days} = data;
    const {shipment, cny} = inputs;
    const horizon = Math.min(asOf + 183, days.at(-1).day);
    const months = data.months.map((plan, i) => {
      const end = (data.months[i+1]?.start ?? days.at(-1).day+1)-1;
      const rows = days.filter(d => d.day >= plan.start && d.day <= end);
      const future = rows.filter(d => d.day > asOf);
      return {...plan, end, future, actual:plan.start<=asOf ? sum(rows,'sales') : null,
        paid:plan.start<=asOf ? sum(rows,'paid') : null, scheduled:sum(future,'scheduled')};
    });
    const closed = months.filter(m => m.end <= asOf && m.start >= days[0].day && m.sales > 0);
    const ratio = closed.length ? Math.max(0,sum(closed,'actual')/sum(closed,'sales')) : 1;
    const expected = new Map();
    for (const m of months) {
      if (m.end <= asOf || m.sales == null) continue;
      const due = m.end + (m.delay ?? inputs.delay);
      const amount = Math.max(0,m.sales*ratio-(m.actual ?? 0));
      expected.set(due,(expected.get(due) ?? 0)+amount);
    }
    const calendar = [];
    for (const m of months) {
      const unpaid = Math.max(0,(m.receipts ?? 0)-(m.paid ?? 0));
      m.projected = m.paid ?? 0;
      for (const row of m.future) {
        const receipts = (row.due ?? 0)+(expected.get(row.day) ?? 0);
        m.projected += receipts;
        if (row.day > horizon) continue;
        const planned = (m.scheduled ? Math.min(unpaid,m.scheduled)*row.scheduled/m.scheduled : 0)
          + (row.day===m.end ? Math.max(0,unpaid-m.scheduled) : 0);
        const net = (row.extra ?? 0)-(row.payout ?? 0)-(row.day===shipment ? cny*inputs.rate : 0);
        calendar.push({day:row.day,planned,receipts,net});
      }
    }
    function scenario(plan, withdrawal) {
      let balance=inputs.opening, minimum=balance, first=null, peak=null, gap=0;
      for (const row of calendar) {
        balance += row.net + (plan ? row.planned : row.receipts) - (row.day===inputs.date ? withdrawal : 0);
        minimum = Math.min(minimum,balance);
        const deficit = Math.round((inputs.reserve-balance)*100)/100;
        if (deficit>gap) {
          first ??= row.day;
          peak=row.day;
          gap=deficit;
        }
      }
      const available = Math.max(0,minimum-inputs.reserve);
      return {first,peak,gap,additional:Math.max(0,gap-inputs.credit),balance,available,
        capacity:inputs.funding>0 ? available*100/inputs.funding : null};
    }
    const ready = inputs.opening!=null && inputs.reserve>=0 && inputs.credit>=0 &&
      (!cny || shipment>horizon || (shipment!=null && (shipment<=asOf || inputs.rate>0)));
    const valid = inputs.withdrawal===0 || (inputs.withdrawal>0 && inputs.date>asOf && inputs.date<=horizon);
    return {months,horizon,ratio,ready,valid,results:ready ?
      [scenario(true,0),scenario(false,0),valid?scenario(false,inputs.withdrawal):null] : []};
  }

  const settingsFields = {
    opening:'Остаток на дату факта, ₽', rate:'Курс ₽ за CNY', reserve:'Резерв, ₽',
    credit:'Кредитный лимит, ₽', delay:'Отсрочка новых продаж, дней', funding:'Доля средств на отгрузку, %',
    withdrawal:'Изъятие учредителем, ₽', date:'Дата изъятия',
    cny:'Остаток к оплате за партию, CNY', shipment:'Дата оплаты партии'
  };
  const monthFields = {sales:'Продажи, ₽', receipts:'Оплаты, ₽', delay:'Отсрочка, дней'};
  const dayFields = {extra:'Прочие поступления, ₽', payout:'Прочие расходы, ₽'};
  const dateFields = new Set(['date', 'shipment']);
  const form = panel.querySelector('form');
  const message = panel.querySelector('#budget-body > [role=status]');
  const saveMessage = panel.querySelector('#budget-save-status');
  const save = form.querySelector('[type=submit]');
  const reset = panel.querySelector('#budget-reset');
  const month = panel.querySelector('#budget-month-select');
  const day = panel.querySelector('#budget-day-select');
  const monthTitle = new Intl.DateTimeFormat('ru-RU', {month:'long',year:'numeric',timeZone:'UTC'});
  const savedTime = new Intl.DateTimeFormat('ru-RU', {
    dateStyle:'short', timeStyle:'short', timeZone:'Asia/Krasnoyarsk'
  });
  const serial = value => Date.parse(value) / 86400000 + 25569;
  const groupFields = {};
  let current, currentSettings, latest, draft, saving = false, selectedMonth, selectedDay;
  let invalidField = false;
  const changes = () => ({values:{}, months:{}, days:{}});
  const revision = settings => settings?.revision ?? 0;
  const edited = () => draft && Object.values(draft).some(group => Object.keys(group).length);
  const conflict = () => latest && (revision(latest.settings) !== revision(currentSettings) ||
    (Object.hasOwn(draft.values, 'opening') && latest.data.asOf !== current.asOf));

  function setStatus(text, saved = false) {
    saveMessage.textContent = text;
    saveMessage.toggleAttribute('data-saved', saved);
  }

  function addFields(group, parent, fields) {
    groupFields[group] = Object.entries(fields).map(([key, title]) => {
      const label = document.createElement('label');
      label.textContent = title;
      const input = document.createElement('input');
      input.type = dateFields.has(key) ? 'date' : 'number';
      if (input.type === 'date') {
        input.min = '2000-01-01';
        input.max = '2100-12-31';
      } else {
        input.inputMode = key === 'delay' ? 'numeric' : 'decimal';
        input.step = key === 'delay' ? '1' : 'any';
        input.min = key === 'opening' ? '-1000000000000' : ['rate','funding'].includes(key) ? '0.000001' : '0';
        input.max = String(({delay:365, funding:100, rate:1e6})[key] ?? 1e12);
        input.required = group === 'values' && ['delay','reserve','credit','withdrawal','cny'].includes(key);
      }
      input.addEventListener('input', () => edit(group, key, input));
      label.append(input);
      parent.append(label);
      return [key,input];
    });
  }
  addFields('values', panel.querySelector('#budget-settings'), settingsFields);
  addFields('months', panel.querySelector('#budget-month-editor'), monthFields);
  addFields('days', panel.querySelector('#budget-day-editor'), dayFields);

  const period = group => group === 'months' ? selectedMonth : selectedDay;
  function baseline(group, key) {
    if (group === 'values') return current[key] ?? null;
    const property = group === 'months' ? 'start' : 'day';
    return current[group].find(row => row[property] === period(group))?.[key] ?? null;
  }
  function groupDraft(group) {
    return group === 'values' ? draft.values : draft[group][period(group)] ?? {};
  }
  function setFields(group) {
    const values = groupDraft(group);
    for (const [key,input] of groupFields[group]) {
      const value = Object.hasOwn(values,key) ? values[key] : baseline(group,key);
      input.value = value == null ? '' : dateFields.has(key) ? iso(value) : value;
    }
  }
  function edit(group, key, input) {
    if (!current) return;
    if (input.validity.valid) {
      const value = input.value === '' ? null : input.type === 'date' ? serial(input.value) : input.valueAsNumber;
      const values = groupDraft(group);
      if (value === baseline(group,key)) delete values[key];
      else values[key] = value;
      if (group !== 'values') {
        if (Object.keys(values).length) draft[group][period(group)] = values;
        else delete draft[group][period(group)];
      }
    }
    invalidField = !form.checkValidity();
    setStatus(conflict() ? 'Есть более свежие данные. Нажмите «Вернуть сохранённые», чтобы их загрузить.' :
      edited() || invalidField ? 'Есть несохранённые изменения.' : '');
    render();
  }
  function selectPeriod(group, picker, value) {
    if (!current) return;
    const badInput = groupFields[group].find(([, input]) => !input.validity.valid)?.[1];
    if (badInput) {
      picker.value = group === 'months' ? selectedMonth : iso(selectedDay);
      badInput.reportValidity();
      return;
    }
    if (group === 'months') selectedMonth = value;
    else {
      if (!current.days.some(row => row.day === value && row.day > current.asOf)) {
        picker.value = iso(selectedDay);
        setStatus('Выберите дату в пределах прогноза.');
        return;
      }
      selectedDay = value;
    }
    setFields(group);
  }
  month.addEventListener('change', () => selectPeriod('months',month,Number(month.value)));
  day.addEventListener('change', () => selectPeriod('days',day,serial(day.value)));

  function table(id, rows) {
    panel.querySelector(id).replaceChildren(...rows.map(values=>{
      const row=document.createElement('tr');
      values.forEach((value,index)=>{
        const cell=row.insertCell();
        if (index) cell.className='num';
        cell.textContent=value;
      });
      return row;
    }));
  }

  function render() {
    if (!current) return;
    save.disabled = saving || !edited() || invalidField || conflict();
    const values = {...current, ...draft.values};
    const scenario = {...current,
      months: current.months.map(row => ({...row, ...draft.months[row.start]})),
      days: current.days.map(row => ({...row, ...draft.days[row.day]}))
    };
    const incomplete=['delay','credit','reserve','withdrawal'].some(key=>values[key]==null);
    const invalid=incomplete || invalidField;
    const {months,horizon,ratio,ready,valid,results}=forecast(scenario,values);
    panel.querySelector('#budget-date').textContent='Факт по '+date(current.asOf)+' · Прогноз до '+date(horizon)+
      ' · Вся дистрибуция · Коэффициент к плану продаж '+(ratio*100).toFixed(1)+'%';
    message.textContent=invalid?'Проверьте сумму изъятия, отсрочку, резерв и кредитный лимит.':
      !ready?'Для расчёта укажите остаток на '+date(current.asOf)+'. При оплате партии проверьте дату и курс CNY.':
      !valid?'Выберите дату изъятия после даты факта и до конца прогноза включительно.':'';
    const metrics={first:'Первый разрыв',peak:'Пик разрыва',gap:'Нужно финансирования',additional:'Сверх кредитного лимита',
      balance:'Остаток на конец периода',available:'Можно реинвестировать',capacity:'Возможные отгрузки'};
    const signed=(v,isDate)=>v===null?'—':(v>0?'+':'')+(isDate?v+' дн.':money(v));
    table('#budget-results',Object.entries(metrics).map(([key,label])=>{
      const isDate=key==='first'||key==='peak';
      const cells=[0,1,2].map(i=>invalid?null:results[i]?.[key]??null);
      const diff=i=>cells[i]==null||cells[i-1]==null?null:cells[i]-cells[i-1];
      return [label,...cells.map((v,i)=>isDate ? v?date(v):!invalid&&results[i]?'Нет разрыва':'—':money(v)),
        signed(diff(1),isDate),signed(diff(2),isDate)];
    }));
    table('#budget-months',months.filter(m=>m.start<=horizon).map(m=>[
      iso(m.start).slice(0,7), money(m.sales),money(m.actual),money(m.receipts),money(m.paid),
      String(m.delay??values.delay??'—'),invalid?'—':money(m.projected),
      invalid||m.receipts==null?'—':money(m.projected-m.receipts)
    ]));
    panel.querySelector('#budget-info').textContent='Без согласованной даты оплаты — '+money(current.overdue)+
      '. К распределению — '+money(current.review)+'. '+(months.some(m=>m.end>current.asOf&&m.start<=horizon&&m.sales==null)?
      'План продаж заполнен частично. В месяцах без плана учитываются только известные поступления.':'');
  }

  function applyLatest() {
    if (!latest) return;
    const {data, settings} = latest;
    const values = {...settings?.values};
    if (settings?.openingAsOf !== data.asOf) delete values.opening;
    current = {...data, cny: data.cny ?? 0, ...values,
      months: data.months.map(row => ({...row, ...settings?.months?.[row.start]})),
      days: data.days.map(row => ({...row, ...settings?.days?.[row.day]}))
    };
    currentSettings = settings;
    draft = changes();
    invalidField = false;
    selectedMonth = current.months.some(row => row.start === selectedMonth) ? selectedMonth :
      current.months.find((row,i) => (current.months[i+1]?.start ?? Infinity) > current.asOf)?.start;
    month.replaceChildren(...current.months.map(row => new Option(monthTitle.format(dateOf(row.start)),row.start)));
    month.value = selectedMonth;
    day.min = iso(current.asOf+1);
    day.max = iso(current.days.at(-1).day);
    if (!(selectedDay > current.asOf && selectedDay <= current.days.at(-1).day)) selectedDay = current.asOf+1;
    day.value = iso(selectedDay);
    for (const group of Object.keys(groupFields)) setFields(group);
    const time = settings?.savedAt && savedTime.format(new Date(settings.savedAt));
    setStatus(time ? 'Сохранено ' + time + ' по Красноярску.' : '', Boolean(time));
    render();
  }

  reset.addEventListener('click', async () => {
    if (saving) return;
    if (!edited() && !invalidField) await window.refreshOverview?.();
    applyLatest();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled || !form.reportValidity()) return;
    saving = true;
    for (const fieldset of form.querySelectorAll('fieldset')) fieldset.disabled = true;
    reset.disabled = true;
    render();
    setStatus('Сохраняем…');
    try {
      const response = await window.ApexAuth.api('/api/admin/distribution/budget', {
        method:'PUT', body:{revision:revision(currentSettings), asOf:current.asOf, ...draft}
      });
      if (revision(latest.settings) < revision(response.budgetSettings)) latest.settings = response.budgetSettings;
      applyLatest();
    } catch (error) {
      if (error.status === 409) await window.refreshOverview?.();
      setStatus(error.message || 'Не удалось сохранить бюджет. Повторите попытку.');
    } finally {
      saving = false;
      reset.disabled = false;
      for (const fieldset of form.querySelectorAll('fieldset')) fieldset.disabled = false;
      render();
    }
  });

  window.updateBudget = (data, settings) => {
    const available = Boolean(data?.days?.length && data.months?.length);
    panel.querySelector('#budget-body').hidden = !available;
    panel.querySelector('#budget-empty').hidden = available;
    if (!available) return;
    if (revision(settings) < revision(latest?.settings)) settings = latest.settings;
    if (latest?.data === data && revision(latest.settings) === revision(settings)) return;
    latest = {data, settings};
    if (saving || edited() || invalidField) {
      if (conflict() && !saving) setStatus('Есть более свежие данные. Нажмите «Вернуть сохранённые», чтобы их загрузить.');
      render();
      return;
    }
    applyLatest();
  };
})();
