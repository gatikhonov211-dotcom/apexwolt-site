/* Один лист заказа: первые пять колонок товарной таблицы соответствуют шаблону УТ 11.4. */
(function () {
  function createWorkbook(order, products, XLSX) {
    const text = value => ({ t: 's', v: String(value ?? '') });
    const number = value => ({ t: 'n', v: Number(value) });
    const money = value => ({ t: 'n', v: Number(value), z: '#,##0.00" ₽"' });
    const statuses = { new: 'Новый', work: 'В работе', done: 'Закрыт' };
    const rows = [
      ['Заказ APEXWOLT', order.id], ['Дата', order.createdAt], ['Статус', statuses[order.status] || order.status],
      ['Клиент', order.company.name], ['ИНН', order.company.inn],
      ['Территория', [order.company.region, order.company.locality].filter(Boolean).join(', ')],
      ['Контактное лицо', order.contact.name], ['Телефон', order.contact.phone], ['Email', order.contact.email],
      ['Комментарий', order.comment || ''], [],
      ['Штрихкод', 'Код', 'Артикул', 'Номенклатура', 'Количество', 'Цена, руб.', 'Сумма, руб.', 'Вид цены']
    ].map(row => row.map(text));
    for (const item of order.items) {
      const p = products.find(p => p.sku === item.sku);
      const price = item.partnerPrice ?? item.retail;
      rows.push([text(p?.barcodes?.[0] || ''), text(''), text(item.sku), text(item.title || p?.title || item.sku), number(item.qty),
        price == null ? text('По запросу') : money(price), price == null ? text('По запросу') : money(Math.round(price * item.qty * 100) / 100),
        text(item.partnerPrice != null ? 'Цена партнёра' : item.retail != null ? (item.retailKind || 'Розничная цена') : 'По запросу')]);
    }
    rows.push([], [text('Итого, руб.'), money(order.total)],
      [text('Примечание'), text('Заявка не является документом отгрузки. Позиции «По запросу» не включены в сумму.')],
      [text('Загрузка в 1С'), text('Скопируйте только строки товаров первых пяти колонок (A:E), без заголовка. Цены и суммы из колонок F:G проверьте в заказе 1С отдельно.')]);
    const book = XLSX.utils.book_new(), sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet['!cols'] = [{ wch: 25 }, { wch: 20 }, { wch: 20 }, { wch: 68 }, { wch: 14 }, { wch: 19 }, { wch: 20 }, { wch: 20 }];
    sheet['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 11, c: 0 }, e: { r: 11 + order.items.length, c: 7 } }) };
    sheet['!merges'] = [0,1,2,3,4,5,6,7,8,9].map(r => ({ s: { r, c: 1 }, e: { r, c: 7 } }));
    for (const r of [rows.length - 2, rows.length - 1]) sheet['!merges'].push({ s: { r, c: 1 }, e: { r, c: 7 } });
    XLSX.utils.book_append_sheet(book, sheet, 'Заказ');
    return book;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { createWorkbook };
  else window.ApexOrderExport = { createWorkbook };
})();
