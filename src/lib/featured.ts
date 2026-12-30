import type { Artwork } from '#core/contracts.ts';

export const landscape = (item: Artwork) =>
  item.width / item.height >= 1.36 && item.type === 'illust' && item.illust_ai_type !== 2;

const scenery = /^(風景|风景|景色|背景(画|美術)?|遠景|街並み|landscape|scenery|environment|cityscape)$/i;
function weight(item: Artwork) {
  const subject = item.tags.some((tag) => scenery.test(tag.name) || scenery.test(tag.translated_name || ''));
  const untitled = /^(無題|无题|untitled|[0-9# ]+)$/i.test(item.title.trim());
  return (
    (subject ? 2 : 0) +
    Math.min(2.65, item.width / item.height) -
    (untitled ? 1 : 0) -
    (item.title.length > 20 ? 0.35 : 0) -
    (item.page_count > 1 ? 0.4 : 0)
  );
}

export const panoramic = (items: Artwork[]) => items.filter(landscape).sort((a, b) => weight(b) - weight(a));

// Favor panoramic pieces from different creators. The seed is selected from
// the current ranking, so neither the cover nor the recommendation is pinned.
export function covers(recommended: Artwork[], ranked: Artwork[] = []) {
  const seen = new Set<number>();
  const authors = new Set<number>();
  const picks: Artwork[] = [];
  for (const source of [recommended, ranked]) {
    const sorted = panoramic(source);
    for (const item of sorted) {
      if (seen.has(item.id) || authors.has(item.user.id)) continue;
      seen.add(item.id);
      authors.add(item.user.id);
      picks.push(item);
      if (picks.length === 5) break;
    }
    if (picks.length === 5) break;
  }
  return picks;
}

export function featured(recommended: Artwork[], ranked: Artwork[]) {
  return covers(recommended, ranked).map((item) => {
    const original = item.meta_single_page.original_image_url || item.meta_pages[0]?.image_urls.original;
    return {
      id: item.id,
      title: item.title,
      artist: item.user.name,
      userId: item.user.id,
      src: item.image_urls.large,
      thumbnail: item.image_urls.medium,
      blurhash: item.image_urls.blurhash,
      ...(original && item.width > 1200 && item.width * item.height <= 20_000_000 ? { original } : {}),
    };
  });
}
