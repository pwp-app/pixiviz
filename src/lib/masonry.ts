type Dimensions = { width: number; height: number };

export const ratio = (item: Dimensions) => Math.min(2.45, Math.max(0.57, item.height / item.width));

// Precompute the shortest column at a representative width for each breakpoint.
// CSS resolves the real position from the sum of ratios and caption counts,
// even before hydration. Never measure images or reorder DOM nodes.
function breakpoint(n: number) {
  const captions = Array<number>(n).fill(0);
  const images = Array<number>(n).fill(0);
  const heights = Array<number>(n).fill(0);
  const captionRatio = n === 2 ? 69 / 185 : 85 / 240;
  return (aspect: number) => {
    let col = 0;
    for (let i = 1; i < n; i++) if (heights[i] < heights[col]) col = i;
    const offset = Number(images[col].toFixed(5));
    const style = `--x${n}:${col + 1};--y${n}:${offset};--n${n}:${captions[col]};`;
    images[col] += aspect;
    captions[col]++;
    heights[col] = images[col] + captions[col] * captionRatio;
    return style;
  };
}

// One cache per gallery, including on the server. Pagination retains the
// original tile objects. Restoring a snapshot replaces them. Keep dimensions
// separately to catch edits even when they happen in place.
export function createPlacements() {
  const prefix: { tile: Dimensions; width: number; height: number }[] = [];
  const start = () => [2, 3, 4, 5, 6].map(breakpoint);
  let columns = start();
  let styles: string[] = [];

  return (items: readonly Dimensions[]) => {
    for (let i = 0; i < prefix.length; i++) {
      const { tile, width, height } = prefix[i];
      if (tile !== items[i] || tile.width !== width || tile.height !== height) {
        prefix.length = 0;
        columns = start();
        styles = [];
        break;
      }
    }
    if (prefix.length === items.length) return styles;
    // Existing snapshots stay immutable. Only new CSS strings are calculated.
    const next = styles.slice();
    for (let i = prefix.length; i < items.length; i++) {
      const tile = items[i];
      prefix.push({ tile, width: tile.width, height: tile.height });
      const aspect = ratio(tile);
      let style = '';
      for (const place of columns) style += place(aspect);
      next.push(style);
    }
    styles = next;
    return styles;
  };
}

export function placements(items: readonly Dimensions[]) {
  return createPlacements()(items);
}
