/** Map selected OFF front revisions to our own proxy. The legacy catalog has no display metadata. */
export function presentation(code: string, locale: string, name: string, data: Record<string, string> | null) {
  if (!data) return {};
  const label = data[locale] ?? data.de ?? data.en;
  const front = [`front_${locale}`, 'front_de', 'front_en', ...Object.keys(data)].find(
    (key) => /^front_[a-z]{2}$/.test(key) && /^\d{1,10}$/.test(data[key] ?? ''),
  );
  const path = code.length > 9 ? code.replace(/^(\d{3})(\d{3})(\d{3})/, '$1/$2/$3/') : code;
  return {
    ...(label && label.toLowerCase() !== name.toLowerCase() ? { designation: label } : {}),
    ...(front && /^\d{8,14}$/.test(code)
      ? { imageUrl: `https://tiles.enduva.de/images/products/${path}/${front}.${data[front]}.200.jpg` }
      : {}),
  };
}
