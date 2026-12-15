/** Map selected OFF front revisions to our own proxy. The legacy catalog has no display metadata. */
export function presentation(code: string, locale: string, name: string, data: Record<string, string> | null) {
  if (!data) return {};
  const label = data[locale] ?? data.de ?? data.en;
  const front = [`front_${locale}`, 'front_de', 'front_en', ...Object.keys(data)].find(
    (key) => /^front_[a-z]{2}$/.test(key) && /^\d{1,10}$/.test(data[key] ?? ''),
  );
  const path = code.length > 9 ? code.replace(/^(\d{3})(\d{3})(\d{3})/, '$1/$2/$3/') : code;
  return {
    ...(typeof label === 'string' && label && label.toLowerCase() !== name.toLowerCase() ? { designation: label } : {}),
    ...(front && /^\d{8,14}$/.test(code)
      ? { imageUrl: `https://tiles.enduva.de/images/products/${path}/${front}.${data[front]}.200.jpg` }
      : {}),
  };
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

/** Match the snapshot importer while discarding upstream URLs and unselected image versions. */
export function barcodeDisplay(product: Record<string, unknown>) {
  const display: Record<string, string> = {};
  for (const [tag, code] of [
    ['en:germany', 'DE'],
    ['en:austria', 'AT'],
    ['en:switzerland', 'CH'],
  ] as const) {
    if (Array.isArray(product.countries_tags) && product.countries_tags.includes(tag)) display['market_' + code] = '1';
  }
  const stores = [
    ...(Array.isArray(product.stores_tags) ? product.stores_tags : []),
    ...(typeof product.stores === 'string' ? product.stores.split(',') : []),
  ];
  for (const store of stores.slice(0, 80)) {
    if (typeof store !== 'string') continue;
    const key = store
      .toLowerCase()
      .replace(/^\w\w:/, '')
      .replace(/[^\p{L}\p{N}]/gu, '')
      .replace(/^aldi(nord|süd|sued|sud)$/, 'aldi');
    if (key && key.length <= 40) display['store_' + key] = '1';
  }
  const images = product.images;
  const front = field(field(images, 'selected'), 'front');
  for (const locale of new Set(['de', 'en', product.lang])) {
    if (typeof locale !== 'string' || !/^[a-z]{2}$/.test(locale)) continue;
    const label = product['generic_name_' + locale] || (product.lang === locale && product.generic_name);
    if (typeof label === 'string' && label.trim()) display[locale] = label.trim().slice(0, 180);
    const rev = field(field(front, locale), 'rev') ?? field(field(images, 'front_' + locale), 'rev');
    if ((typeof rev === 'string' || typeof rev === 'number') && /^\d{1,10}$/.test(String(rev)))
      display['front_' + locale] = String(rev);
  }
  return display;
}
