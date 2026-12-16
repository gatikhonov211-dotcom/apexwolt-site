'use strict';
const $=id=>document.getElementById(id),el=(tag,text='',cls='')=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e};
const rub=v=>new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:2}).format(v),fmt=v=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(v);
const sum=(a,k)=>a.reduce((s,x)=>s+x[k],0),date=s=>s?.slice(0,10).split('-').reverse().join('.')||'—',fullDate=s=>new Date(s).toLocaleString('ru-RU',{timeZone:'Asia/Krasnoyarsk'});
const tabs=['Клиенты','Динамика','Города','Пополнение','Бренды','Остатки','Долги','Заказы','К сверке'];let lastFilterApplied=false;let current=tabs[0],data=null,focusCode=null,busy=false,last='';
const names=['APEXWOLT','VOLTEXA','SUMO','PROPEL','APEX-KREP'];
const directoryKey='1c-distribution-partners-v1';
let directory={}, serverNames={};
try { directory=JSON.parse(localStorage.getItem(directoryKey)||'{}') || {}; } catch {}
function masked(value){return /\[[A-Z]+-\d+\]/.test(value||'')}
function livePartner(code){
 const row=[...(data?.orders||[]),...(data?.sales||[])].find(x=>x.code===code);
 return row?.name||'';
}
function partnerName(code){
 const name=livePartner(code);
 if(name&&!masked(name))return name;
 return directory[code]?.name || serverNames[code]?.name || name || ('Партнёр '+code);
}
function entityName(x){
 if(x.name&&!masked(x.name))return x.name;
 const entities=directory[x.code]?.entities||serverNames[x.code]?.entities||[];
 return entities.length===1 ? entities[0] : (x.name || 'Не указан');
}
$('save-names').onclick=()=>{
 try {
  const updates=new Map();
  for(const raw of $('name-list').value.trim().split(/\r?\n/)){
   if(!raw.trim()||raw.trim().startsWith('Код партнёра'))continue;
   const cells=raw.trim().split(/\s*\|\s*|\t/).map(x=>x.trim());
   const [code,name,entity]=cells;
   if(cells.length!==3||!code||!name||masked(name)||masked(entity)||!data||
      ![...data.orders,...data.sales,...data.debt,...data.unassigned].some(x=>x.code===code))
     throw Error('Проверьте, что скопирована расшифрованная таблица с тремя колонками и действующими кодами.');
   const saved=updates.get(code)||{name,entities:[]};
   if(saved.name!==name)throw Error('Для одного кода указано несколько названий партнёра.');
   if(entity&&!saved.entities.includes(entity))saved.entities.push(entity);
   updates.set(code,saved);
  }
  if(!updates.size)throw Error('Вставьте строки таблицы из 1С.');
  const next={...directory,...Object.fromEntries(updates)};
  localStorage.setItem(directoryKey,JSON.stringify(next));directory=next;
  $('name-list').value='';$('name-result').textContent='Обновлено партнёров: '+updates.size;render();
 } catch(e){$('name-result').textContent=e.message}
};
function currency(v){return ['RUB','643','РУБ','РУБ.'].includes(v.toUpperCase())?'₽':v}
function moneyOrders(a){const m=new Map();for(const x of a){const c=currency(x.currency);m.set(c,(m.get(c)||0)+x.amount)}return [...m].map(([c,v])=>fmt(v)+' '+c).join(' + ')||'0 ₽'}
const markupDescription='Наценка = (выручка с НДС − себестоимость) / себестоимость × 100%. Себестоимость для наценки — цена «Себестоимость Братск» на дату снимка × количество.';
const markupCoverage='* Есть продажи без рассчитанной себестоимости по цене «Себестоимость Братск».';
function markup(sales){
 const pendingMarkup=sales.some(row=>!Object.hasOwn(row,'bratskCost')||!Number.isFinite(row.revenueWithVat));
 const covered=sales.filter(row=>Number.isFinite(row.bratskCost)&&row.bratskCost!==0);
 const cost=covered.reduce((total,row)=>total+Math.round(row.bratskCost*100),0);
 const missingCost=sales.filter(row=>(!Number.isFinite(row.bratskCost)||row.bratskCost===0)&&(row.revenue!==0||row.revenueWithVat));
 const revenueWithVat=covered.reduce((total,row)=>total+Math.round((row.revenueWithVat??0)*100),0);
 const val=!pendingMarkup&&cost!==0?fmt((revenueWithVat-cost)*100/cost)+' %':'—';
 return {val,pendingMarkup,unknown:!pendingMarkup&&missingCost.length>0,missing:pendingMarkup?null:sum(missingCost,'revenue')};
}
function opt(sel,v,t){sel.add(new Option(t,v))}
function init(){
 if(!lastFilterApplied){
  if(new URLSearchParams(location.search).get('view')==='dynamics')current='Динамика';
  if(new URLSearchParams(location.search).get('view')==='cities')current='Города';
  if(new URLSearchParams(location.search).get('view')==='replenishment')current='Пополнение';
  const code=new URLSearchParams(location.search).get('partner');
  if(code&&[...data.debt,...data.orders,...data.sales,...data.unassigned].some(row=>row.code===code)){
   $('search').value=code;focusCode=code;
  }
  lastFilterApplied=true;
 }
 const old=$('brand').value,period=$('period').value;$('brand').replaceChildren();opt($('brand'),'','Все бренды');
 for(const b of new Set([...names,...data.stock,...data.debt,...data.orders,...data.sales].map(x=>typeof x==='string'?x:x.brand)))opt($('brand'),b,b);
 $('brand').value=old||'';$('period').replaceChildren();opt($('period'),'',data.start.slice(0,4)+' · с начала года');
 for(const m of [...new Set([...data.orders,...data.sales].map(x=>x.date.slice(0,7)))].sort().reverse())opt($('period'),m,new Date(m+'-15').toLocaleDateString('ru-RU',{month:'long',year:'numeric'}));$('period').value=period||'';
}
function render(){
 if(!data)return;
 const brand=$('brand').value,period=$('period').value,bf=x=>!brand||x.brand===brand,pf=x=>bf(x)&&x.date.startsWith(period),late=x=>x.due>'0001-01-01'&&x.due<data.today,ds=data.debt.filter(bf),os=data.orders.filter(pf),ss=data.sales.filter(pf),st=data.stock.filter(bf),mk=markup(ss);
 $('date').textContent='Данные 1С на '+fullDate(data.updatedAt)+' · Красноярск';
 const markupHint=mk.pendingMarkup?'Ожидаем данные из 1С':mk.unknown?'По строкам с себестоимостью Братск':'По себестоимости Братск';
 $('cards').replaceChildren();for(const [label,v,h,cls] of [['Нам должны',rub(sum(ds,'amount')),'По открытым документам',''],['Просрочено',rub(sum(ds.filter(late),'amount')),'По сроку оплаты в 1С','late'],['Заказы клиентов',moneyOrders(os),new Set(os.map(x=>x.doc+'|'+x.date)).size+' заказов за период',''],['Наценка',mk.val,markupHint,'']]){const c=el('article','','card');c.append(el('div',label,'k'),el('div',v,'value '+cls),el('div',h,'hint'));$('cards').append(c)}
 $('tabs').replaceChildren();for(const t of tabs){const b=el('button',t,t===current?'on':'');b.setAttribute('aria-pressed',t===current);b.onclick=()=>{current=t;focusCode=null;$('search').value='';render()};$('tabs').append(b)}
 let heads=[],rows=[],desc='',numeric=[],title=current,customer=false;
 $('replenishment').hidden=current!=='Пополнение';
 if(current!=='Пополнение')$('replenishment').replaceChildren();
 $('period').disabled=current==='Пополнение';
 $('dynamics').hidden=current!=='Динамика'&&current!=='Города';
 $('search').hidden=current==='Динамика';
 if(current!=='Динамика')clearDynamics();
 if(current==='Динамика'){
  const result=renderDynamics(data,brand,period,month=>{$('period').value=month;render()});
  heads=['Месяц','Продажи без НДС','Заказы с НДС, ₽','Рост продаж','Заказов','Наценка'];
  rows=result.rows;numeric=[1,2,3,4,5];
  desc='Графики и таблица показывают год по выбранному бренду. Фильтр месяца подсвечивает месяц на графиках и меняет сводные карточки. Текущий месяц неполный. '+markupDescription+' '+markupCoverage;
  if(result.pendingMarkup)desc+=' Для наценки ожидаем выручку с НДС и себестоимость Братск из 1С.';
  if(result.otherCurrencies)desc+=' Заказы в прочих валютах доступны на вкладке «Заказы».';
 }else if(current==='Города'){
  const result=renderCities(data,brand,period,render);
  heads=['Город доставки','Партнёр','Код','Наши отгрузки','Продажи клиента · оценка','Заказов с отгрузками','Подтверждений по позициям'];
  rows=result.rows;numeric=[3,4,5,6];
  desc='Отгрузки по адресу доставки и оценка продаж клиентов по полностью оплаченным и отгруженным повторным заказам. Фильтры месяца и бренда применяются к обеим сериям. Подробное правило и подтверждающие заказы — ниже.';
 }else if(current==='Пополнение'){
  const result=renderReplenishment(data,brand,render);
  heads=result.heads;rows=result.rows;numeric=[4,5,6,7,8,9,10];
  desc='Отдельный расчёт запасов дистрибуции по фактическим отгрузкам. По умолчанию: средний расход за 90 дней и требуемый запас на 60 дней. Используются остатки на дату снимка, выбранные менеджеры и бренды, ваши исключения клиентов и артикулов.';
 }else if(current==='Клиенты'||current==='Бренды'){
  customer=current==='Клиенты';const k=customer?'code':'brand';const keys=customer?[...new Set([...ds,...os,...ss].map(x=>x[k]))]:[...new Set([...names,...ds.map(x=>x.brand),...ss.map(x=>x.brand),...os.map(x=>x.brand)])].filter(v=>!brand||v===brand);
  heads=[customer?'Партнёр':'Бренд',...(customer?['Код']:[]),'Заказы','Продажи без НДС','Нам должны','Просрочено','Наценка','Выручка без себест.'];numeric=customer?[2,3,4,5,6,7]:[1,2,3,4,5,6];
  rows=keys.map(v=>{const debts=ds.filter(x=>x[k]===v),orders=os.filter(x=>x[k]===v),sales=ss.filter(x=>x[k]===v),m=markup(sales);return {rank:sum(debts,'amount'),cells:[...(customer?[partnerName(v),v]:[v]),moneyOrders(orders),rub(sum(sales,'revenue')),rub(sum(debts,'amount')),rub(sum(debts.filter(late),'amount')),m.val+(m.unknown?' *':''),m.missing===null?'—':rub(m.missing)]}}).sort((a,b)=>b.rank-a.rank).map(x=>x.cells);
  desc='Долги на дату обновления. Заказы включают НДС. Продажи — выручка за выбранный период по заказам трёх менеджеров для выбранных пяти брендов на всех складах с учётом возвратов. '+markupDescription+' '+markupCoverage;
  if(mk.pendingMarkup)desc+=' Для наценки ожидаем выручку с НДС и себестоимость Братск из 1С.';
 }else if(current==='Остатки'){
  const complete=x=>(data.stockCoverage?.[x.sku]||(data.stockLimited?'partial':'complete'))==='complete';heads=['Бренд','Артикул','Позиция','Склад','Ед.','В наличии'];numeric=[5];rows=st.map(x=>[x.brand,x.article,x.item,x.warehouse,x.unit,fmt(x.qty)+(complete(x)?'':' *')]);
  const sku=new Set(st.map(x=>x.sku));for(const x of data.sales.filter(bf)){if(!sku.has(x.sku)){rows.push([x.brand,x.article,x.item,'По всем складам',x.unit,complete(x)?'0':'Нет доступного остатка']);sku.add(x.sku)}}rows.sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1]));desc=data.stockLimited?'Доступные в 1С складские остатки по позициям пяти брендов из заказов выбранных менеджеров и связанных продаж с начала года. Звёздочкой отмечены только позиции с ограниченным доступом; по остальным загружен полный остаток.':'Физические остатки на всех складах по позициям пяти брендов из заказов выбранных менеджеров и связанных продаж с начала года. Добавлены проданные позиции с нулевым запасом.';
 }else if(current==='Долги'||current==='К сверке'){
  const review=current==='К сверке';heads=['Контрагент','Код','Документ','Дата','Срок оплаты',...(review?[]:['Бренд']),'Сумма','Дней просрочки'];numeric=[heads.length-2,heads.length-1];
  rows=(review?data.unassigned:ds).slice().sort((a,b)=>a.due.localeCompare(b.due)).map(x=>[entityName(x),x.code,x.doc,date(x.date),x.due>'0001-01-01'?date(x.due):'Не задан',...(review?[]:[x.brand]),rub(x.amount),late(x)?Math.floor((Date.parse(data.today)-Date.parse(x.due))/86400000):'—']);desc=review?'Полный остаток смешанных или несопоставленных документов. Доля канала требует сверки. Эти суммы исключены из сводки. Здесь показаны все бренды.':'Срок и открытая сумма по данным регистра расчётов с клиентами.';
 }else{
  heads=['Партнёр','Код','Заказ','Дата','Бренд','Сумма с НДС'];numeric=[5];rows=os.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(x=>[partnerName(x.code),x.code,x.doc,date(x.date),x.brand,moneyOrders([x])]);desc='Заказы Тихонова Георгия, Кривенко Валентины и Ильясова Даниила по пяти выбранным брендам на всех складах. Отменённые строки исключены.';
 }
 $('title').textContent=title;$('desc').textContent=desc;const hr=el('tr');heads.forEach((x,i)=>hr.append(el('th',x,numeric.includes(i)?'num':'')));$('head').replaceChildren(hr);$('rows').replaceChildren();
 const needle=$('search').value.trim().toLocaleLowerCase();if(current!=='Пополнение')rows=rows.filter(r=>r.join(' ').toLocaleLowerCase().includes(needle));for(const r of rows){const tr=el('tr');r.forEach((v,i)=>{const td=el('td',String(v),numeric.includes(i)?'num':'');if(customer&&i===0){const btn=el('button',v,'link');btn.onclick=()=>{focusCode=r[1];render();$('detail').scrollIntoView({block:'nearest'})};td.replaceChildren(btn)}tr.append(td)});$('rows').append(tr)}
 $('count').textContent=rows.length?'Строк в таблице: '+rows.length:'Нет строк по выбранным условиям.';
 const det=$('detail');det.hidden=!focusCode;det.replaceChildren();if(focusCode){const close=el('button','Закрыть');close.onclick=()=>{focusCode=null;render()};det.append(close,el('h2',partnerName(focusCode)+' · '+focusCode));const entities=directory[focusCode]?.entities || serverNames[focusCode]?.entities || [...new Set([...data.debt,...data.unassigned].filter(x=>x.code===focusCode).map(x=>x.name))];if(entities.length)det.append(el('p','Контрагенты в 1С: '+entities.join(', ')));for(const [title,a] of [['Открытые долги',ds.filter(x=>x.code===focusCode)],['Заказы за период',os.filter(x=>x.code===focusCode)]]){det.append(el('h3',title));if(!a.length)det.append(el('p','Нет документов'));for(const x of a)det.append(el('div',x.doc+' · '+date(x.date)+' · '+x.brand+' · '+(x.currency?moneyOrders([x]):rub(x.amount)+' · срок '+date(x.due))))}}
}
async function poll(){if(busy)return;busy=true;try{const s=await window.B2BDashboard.load();if(!s)return;serverNames=s.partnerNames||{};
 $('status').textContent=s.running?'Идёт обновление':s.error?(s.data?'Сохранённые данные':'1С недоступна'):s.finished?'Обновлено из 1С':'Последний сохранённый снимок';$('refresh').disabled=s.running;
 $('note').textContent=s.error?'Не удалось обновить данные. '+(s.data?'Показан сохранённый снимок от '+fullDate(s.data.updatedAt)+'. ':'')+s.error:!s.data?'Ожидаем первый ответ 1С…':(s.data.warnings||[]).join(' ');
 if(s.data&&last!==s.data.updatedAt){data=s.data;last=data.updatedAt;init();render()}
 }catch{$('status').textContent='Сервис недоступен';$('note').textContent=data?'Локальный сервис недоступен. Показаны загруженные данные от '+fullDate(data.updatedAt)+'.':'Проверьте, запущен ли локальный сервис дашборда.'}finally{busy=false}}
$('search').oninput=render;for(const id of ['period','brand'])$(id).onchange=()=>{focusCode=null;render()};
$('refresh').onclick=async()=>{try{await window.B2BDashboard.refresh()}finally{poll()}};

window.refreshOverview = poll;
if (window.B2BDashboard.hasAccess()) {
  poll();
  setInterval(() => { if (document.visibilityState === 'visible') poll(); }, 60000);
}
