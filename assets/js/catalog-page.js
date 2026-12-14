(function () {
  const { sections, categories, products } = window.APEX_DATA;
  const { esc, plural } = window.ApexUI;
  const count = keys => products.filter(p => keys.includes(p.category)).length;
  document.getElementById('catalog-lead').textContent =
    `${sections.length} направлений, ${Object.keys(categories).length} категорий и ${products.length} ${plural(products.length, 'позиция', 'позиции', 'позиций')}. Выберите направление или категорию.`;
  document.getElementById('catalog-index').innerHTML = sections.map(s => {
    const n = count(s.categories);
    return `<section class="cat-section" aria-labelledby="sec-${s.key}">
      <a class="cat-section-head" href="category.html?section=${s.key}">
        <img src="assets/img/icons/${s.key}.svg" alt="" width="28" height="28">
        <span><b id="sec-${s.key}">${esc(s.title)}</b><small>${n} ${plural(n, 'товар', 'товара', 'товаров')}</small></span>
      </a>
      <ul>${s.categories.map(c => {
        const k = count([c]);
        return `<li><a href="category.html?category=${c}">${esc(categories[c].title)}<i>${k}</i></a></li>`;
      }).join('')}</ul>
    </section>`;
  }).join('');
})();
