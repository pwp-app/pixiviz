import { read } from '$app/server';
import { render } from 'svelte/server';
import { initSync, Renderer, type Node } from '@takumi-rs/wasm';
import wasm from '@takumi-rs/wasm/takumi_wasm_bg.wasm';
import stylesheet from '@fontsource-variable/noto-sans-sc/index.css?raw';
import Compass from '@lucide/svelte/icons/compass';
import Chart from '@lucide/svelte/icons/chart-no-axes-column';
import Shield from '@lucide/svelte/icons/shield-check';
import File from '@lucide/svelte/icons/file-text';
import Heart from '@lucide/svelte/icons/heart';
import Search from '@lucide/svelte/icons/search';
import User from '@lucide/svelte/icons/user-round';
import History from '@lucide/svelte/icons/history';
import Picture from '@lucide/svelte/icons/image';
import Pen from '@lucide/svelte/icons/pen-line';
import Lock from '@lucide/svelte/icons/lock';
import Offline from '@lucide/svelte/icons/cloud-off';
import Settings from '@lucide/svelte/icons/settings-2';

// Only load the font ranges used by this card. No titles or author names
// are sent to a font service, and no fonts are imported by the browser.
const files = import.meta.glob<string>('/node_modules/@fontsource-variable/noto-sans-sc/files/*.woff2', {
  eager: true,
  query: '?url',
  import: 'default',
});
const fonts = Array.from(
  stylesheet.matchAll(/url\(\.\/files\/([^)]+)\)[^}]+?unicode-range:\s*([^;]+)/gi),
  ([, file, ranges]) => ({
    name: 'Noto Sans SC',
    key: file,
    data: () => read(files['/node_modules/@fontsource-variable/noto-sans-sc/files/' + file]).arrayBuffer(),
    unicodeRange: ranges.split(',').map((range): [number, number] => {
      const [start, end = start] = range.trim().slice(2).split('-');
      return [parseInt(start, 16), parseInt(end, 16)];
    }),
  }),
);

// Preserve the original spelling when possible. Decorative alphabets can
// normalize to regular letters. Emoji-only names use a readable ID instead.
const coverage = new Uint8Array(0x20000);
for (const { unicodeRange } of fonts) {
  for (const [start, end] of unicodeRange) coverage.fill(1, start, end + 1);
}
export function printable(value: string, fallback: string) {
  const supported = (char: string) => coverage[char.codePointAt(0)!];
  const label = Array.from(value, (char) =>
    supported(char) ? char : Array.from(char.normalize('NFKC')).filter(supported).join(''),
  ).join('');
  return label.trim() || fallback;
}

const icons = {
  Compass,
  Chart,
  Shield,
  File,
  Heart,
  Search,
  User,
  History,
  Picture,
  Pen,
  Offline,
  Lock,
  Settings,
};
export type Card = {
  title: string;
  subtitle: string;
  icon: keyof typeof icons;
  section?: string;
  count?: number;
  note?: string;
  preview?: { bytes: Uint8Array; ratio: number };
};
let renderer: Renderer | undefined;
const rose = '#c5375d';
type Style = NonNullable<Node['style']>;
const box = (style: Style, ...children: Node[]): Node => ({
  type: 'container',
  style: { display: 'flex', ...style },
  children,
});
const text = (text: string, style: Style): Node => ({ type: 'text', text, style });
const symbol = (icon: Card['icon'], size: number, color = rose): Node => ({
  type: 'image',
  src: new TextEncoder().encode(render(icons[icon], { props: { size, color, strokeWidth: 1.8 } }).body),
  width: size,
  height: size,
});
const row = { alignItems: 'center' } as const;
const single = { overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' } as const;

function framedArt(card: Card, wide: boolean) {
  const picture = card.preview;
  const ratio = picture ? Math.max(0.62, Math.min(picture.ratio, 3)) : 1;
  const width = wide
    ? Math.round(Math.min(390 * ratio, 1072))
    : picture
      ? Math.round(Math.min(520 * ratio, 574))
      : 356;
  const height = Math.round(width / ratio);
  const radius = picture ? 29 : 64;
  const art = picture
    ? ({
        type: 'image',
        src: picture.bytes,
        style: { width, height, objectFit: 'cover', borderRadius: radius - 10 },
      } as Node)
    : box(
        {
          width,
          height,
          ...row,
          justifyContent: 'center',
          borderRadius: radius - 10,
          background: 'linear-gradient(140deg, #fff5f6, #ffd9e3)',
        },
        symbol(card.icon, 164),
      );
  const frame = { width: width + 20, height: height + 20, borderRadius: radius };
  return box(
    {
      width: wide ? 1200 : 600,
      height: wide ? 466 : 630,
      position: 'relative',
      ...row,
      justifyContent: 'center',
    },
    box({
      ...frame,
      position: 'absolute',
      transform: wide ? 'rotate(1.5deg)' : 'rotate(4deg)',
      backgroundColor: '#f7bdcd',
    }),
    box(
      {
        ...frame,
        position: 'relative',
        zIndex: 1,
        padding: 10,
        backgroundColor: '#ffffff',
        boxShadow: '0 12px 42px #61313d24, 0 2px 6px #5a30400a',
      },
      art,
    ),
  );
}

export async function renderCard(card: Card) {
  if (!renderer) {
    initSync({ module: wasm });
    renderer = new Renderer({ cache: { maxBytes: 6 * 1024 * 1024, images: 'none' } });
  }
  const { title, subtitle, section, note, icon } = card;
  // A panorama would shrink to a narrow strip in a half-width column.
  const wide = !!card.preview && card.preview.ratio >= 2;
  const brand = box(
    { ...row, gap: 20 },
    text('Pixiviz', { fontSize: 48, letterSpacing: -2, fontWeight: 800, color: rose }),
    ...(section
      ? [
          box({ width: 2, height: 31, backgroundColor: '#ddd9de' }),
          text(section, { fontSize: 29, fontWeight: 600, color: '#656773' }),
        ]
      : []),
  );
  const label = box(
    { flexDirection: 'column', gap: wide ? 10 : 24 },
    text(title, {
      fontSize: wide ? 52 : title.length > 6 ? 58 : 76,
      fontWeight: 760,
      lineHeight: 1.22,
      lineClamp: wide ? 1 : 2,
      maxWidth: wide ? 618 : 492,
      textWrap: 'balance',
      overflow: 'hidden',
      overflowWrap: 'anywhere',
    }),
    box(
      { ...row, gap: 13 },
      ...(section ? [symbol(icon === 'User' ? 'User' : 'Pen', 34)] : []),
      text(subtitle, {
        ...single,
        fontSize: section ? 34 : 31,
        fontWeight: 500,
        color: '#575561',
        maxWidth: card.count ? 280 : section ? 444 : 492,
      }),
      ...(card.count
        ? [
            text('·  ' + card.count + ' 件作品', {
              fontSize: 25,
              color: '#777481',
              fontWeight: 500,
              ...single,
            }),
          ]
        : []),
    ),
  );
  const footer = box(
    { ...row, gap: 18 },
    box({ width: 48, height: 4, borderRadius: 2, backgroundColor: rose }),
    text(note || 'Pixiviz', { ...single, fontSize: 25, fontWeight: 500, color: '#777481', maxWidth: 422 }),
  );
  const canvas = {
    width: '100%',
    height: '100%',
    ...row,
    background: 'linear-gradient(114deg, #ffffff 20%, #fffafb 62%, #ffe6eb 100%)',
    color: '#212027',
  } as const;
  const art = framedArt(card, wide);
  const node = wide
    ? box(
        { ...canvas, flexDirection: 'column' },
        art,
        box(
          { width: 1072, ...row, justifyContent: 'space-between' },
          label,
          box({ flexDirection: 'column', alignItems: 'flex-end', gap: 12 }, brand, footer),
        ),
      )
    : box(
        { ...canvas, padding: '0 44px 0 64px' },
        box(
          { flexDirection: 'column', justifyContent: 'space-between', width: 492, height: note ? 510 : 336 },
          brand,
          label,
          ...(note ? [footer] : []),
        ),
        art,
      );
  return renderer.render(node, {
    width: 1200,
    height: 630,
    format: 'png',
    lang: 'zh-CN',
    fonts,
    loadFallbacks: () => [],
  });
}
