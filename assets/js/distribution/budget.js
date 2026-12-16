'use strict';
(() => {
  const panel = document.getElementById('budget');
  const dateOf = day => new Date((day - 25569) * 86400000);
  const iso = day => dateOf(day).toISOString().slice(0,10);
  const date = day => iso(day).split('-').reverse().join('.');
  const money = value => value == null ? '—' : value.toLocaleString('ru-RU', {maximumFractionDigits:2}) + ' ₽';
  const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] ?? 0), 0);

  function forecast(data, inputs) {
    const {asOf, days, shipment} = data;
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
        const net = (row.extra ?? 0)-(row.payout ?? 0)-(row.day===shipment ? data.cny*inputs.rate : 0);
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
      (shipment<=asOf || shipment>horizon || inputs.rate>0);
    const valid = inputs.withdrawal===0 || (inputs.withdrawal>0 && inputs.date>asOf && inputs.date<=horizon);
    return {months,horizon,ratio,ready,valid,results:ready ?
      [scenario(true,0),scenario(false,0),valid?scenario(false,inputs.withdrawal):null] : []};
  }

  const fields = {opening:'Остаток на дату факта, ₽',rate:'Курс ₽ за CNY',reserve:'Резерв, ₽',credit:'Кредитный лимит, ₽',
    delay:'Отсрочка новых продаж, дней',funding:'Доля средств на отгрузку, %',withdrawal:'Изъятие учредителем, ₽',date:'Дата изъятия'};
  let current;
  const form = panel.querySelector('form');
  const message = panel.querySelector('[role=status]');
  const field = key => form.elements.namedItem(key);
  for (const [key,title] of Object.entries(fields)) {
    const label = document.createElement('label');
    label.textContent=title;
    const input = document.createElement('input');
    input.name=key;
    input.type=key==='date'?'date':'number';
    if (key!=='date') {
      input.step=key==='delay'?'1':'any';
      if (key!=='opening') input.min='0';
      if (key==='delay') input.max='365';
    }
    label.append(input);
    form.insertBefore(label,form.lastElementChild);
  }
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
    const values={};
    for (const key of Object.keys(fields)) {
      const input=field(key);
      values[key]=input.value===''?null:key==='date'?Date.parse(input.value)/86400000+25569:input.valueAsNumber;
    }
    const incomplete=['delay','credit','reserve','withdrawal'].some(key=>values[key]==null);
    const invalid=incomplete || !form.checkValidity();
    const {months,horizon,ratio,ready,valid,results}=forecast(current,values);
    panel.querySelector('#budget-date').textContent='Факт по '+date(current.asOf)+' · Прогноз до '+date(horizon)+
      ' · Вся дистрибуция · Коэффициент к плану продаж '+(ratio*100).toFixed(1)+'%';
    message.textContent=invalid?'Проверьте сумму изъятия, отсрочку, резерв и кредитный лимит.':
      !ready?'Для расчёта укажите остаток на '+date(current.asOf)+(current.shipment>current.asOf && current.shipment<=horizon?' и курс CNY для партии № 3.':'.'):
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
  function reset() {
    for (const key of Object.keys(fields)) field(key).value=key==='date'&&current.date?iso(current.date):current[key]??'';
    render();
  }
  form.addEventListener('input',render);
  form.addEventListener('submit',event=>event.preventDefault());
  form.querySelector('button').addEventListener('click',reset);
  window.updateBudget = data => {
    const available=Boolean(data?.days?.length && data.months?.length);
    panel.querySelector('#budget-body').hidden=!available;
    panel.querySelector('#budget-empty').hidden=available;
    if (!available) {current=null;return;}
    if (current?.mtimeMs===data.mtimeMs) return;
    current=data;
    reset();
  };
})();
