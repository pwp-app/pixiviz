export function target(input: string, artist = false) {
  const query = input.trim().slice(0, 100);
  if (!query || query === '.' || query === '..') return '';
  const url = query.match(
    /https?:\/\/(?:www\.)?pixiv\.net\/(?:[a-z]{2}\/)?(artworks|users)\/([1-9]\d{0,14})(?=\D|$)/i,
  );
  if (url) return (url[1].toLowerCase() === 'users' ? '/artist/' : '/pic/') + url[2];
  if (/^[1-9]\d{0,14}$/.test(query)) return (artist ? '/artist/' : '/pic/') + query;
  return (artist ? '/usearch/' : '/search/') + encodeURIComponent(query);
}

export function dateString(date: string | number, full = true) {
  if (!date || !Number.isFinite(new Date(date).getTime())) return '';
  // The upstream ranking day follows Japan time, even for UTC timestamps.
  const [year, month, day] = new Date(new Date(date).getTime() + 9 * 3600000)
    .toISOString()
    .slice(0, 10)
    .split('-');
  return (full ? year + ' 年 ' : '') + Number(month) + ' 月 ' + Number(day) + ' 日';
}

export function numberText(n: number) {
  if (n < 10000) return n.toLocaleString('zh-CN');
  return (n / 10000).toFixed(1).replace(/\.0$/, '') + ' 万';
}

// URLs used by the offline page, retry button and migration notice all share
// this allow-list. Search terms may live in the path. Never copy them, raw
// query strings or URL fragments to a replacement site.
export function publicPath(path: string | null) {
  return path && /^\/(?:rank|history|collection|(?:pic|artist)\/[1-9]\d{0,14})?$/.test(path) ? path : '/';
}
