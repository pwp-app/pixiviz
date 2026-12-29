type Dimensions = { width: number; height: number };

export const ratio = (item: Dimensions) => Math.min(2.45, Math.max(0.57, item.height / item.width));

// Precompute the shortest column at a representative width for each breakpoint.
// Never measure images or reorder DOM nodes. CSS resolves the real position
// from the sum of ratios and the number of captions above this item, even
// before hydration. Appending the next batch cannot reposition earlier works.
export function placements(items: Dimensions[]) {
  const styles = items.map(() => '');
  for (let n = 2; n <= 6; n++) {
    const captions = Array<number>(n).fill(0);
    const images = Array<number>(n).fill(0);
    const heights = Array<number>(n).fill(0);
    const captionRatio = n === 2 ? 69 / 185 : 85 / 240;
    items.forEach((item, i) => {
      const col = heights.indexOf(Math.min(...heights));
      const offset = Number(images[col].toFixed(5));
      styles[i] += `--x${n}:${col + 1};--y${n}:${offset};--n${n}:${captions[col]};`;
      images[col] += ratio(item);
      captions[col]++;
      heights[col] = images[col] + captions[col] * captionRatio;
    });
  }
  return styles;
}
