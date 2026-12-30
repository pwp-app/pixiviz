import { expect, test } from '@playwright/test';

test('SSR supplies distinct share cards, clean URLs and a public sitemap before hydration', async ({
  request,
  page,
  baseURL,
}) => {
  const paths = [
    ['/?mode=day&utm_source=private', 'home/day/42000', '/'],
    ['/rank?mode=day', 'rank/day', '/rank'],
    [
      '/rank?date=2025-05-17&mode=week_rookie&utm_source=private',
      'rank/week_rookie/2025-05-17',
      '/rank?mode=week_rookie&date=2025-05-17',
    ],
    ['/pic/41000?page=2&mobileDownload=true', 'pic/41000', '/pic/41000'],
    ['/artist/51000', 'artist/51000', '/artist/51000'],
    ['/about', 'about', '/about'],
    ['/privacy', 'privacy', '/privacy'],
    ['/tos', 'tos', '/tos'],
    ['/history', 'history', '/history'],
    ['/collection', 'collection', '/collection'],
    ['/offline?from=private', 'offline', '/offline'],
    ['/sponsor?all=1', 'supporters', '/sponsor?all=1'],
    ['/sponsor', 'sponsor', '/sponsor'],
    ['/search/lake', 'search'],
    ['/usearch/lake', 'usearch'],
    ['/anti-share', 'restricted'],
    ['/not-a-route', 'error'],
  ];
  const titles = new Set<string>();
  for (const [path, card, canonical] of paths) {
    const response = await request.get(path);
    const head = (await response.text()).split('</head>')[0];
    const meta = await page.evaluate((source) => {
      const doc = new DOMParser().parseFromString(source, 'text/html');
      const get = (name: string) =>
        doc.querySelector<HTMLMetaElement>(`meta[property="${name}"],meta[name="${name}"]`)?.content;
      return {
        title: doc.title,
        description: get('description'),
        url: get('og:url'),
        image: get('og:image'),
        alt: get('og:image:alt'),
        twitter: get('twitter:image'),
        size: [get('og:image:width'), get('og:image:height')],
        descriptionCount: doc.querySelectorAll('meta[name="description"]').length,
        canonical: doc.querySelector('link[rel="canonical"]')?.getAttribute('href'),
        share: [get('og:title'), get('twitter:title'), get('og:description'), get('twitter:description')],
        schema: doc.querySelector('script[type="application/ld+json"]')?.textContent,
      };
    }, head);
    expect(meta.image, path).toBe(baseURL + '/og/' + card + '.png');
    expect(meta.twitter).toBe(meta.image);
    expect(meta.alt).toBeTruthy();
    expect(meta.size).toEqual(['1200', '630']);
    expect(meta.descriptionCount).toBe(1);
    expect(meta.description).toBeTruthy();
    expect(meta.canonical).toBe(canonical && baseURL + canonical);
    expect(meta.url).toBe(meta.canonical);
    expect(meta.share[0]).toBe(meta.share[1]);
    expect(meta.share[2]).toBe(meta.description);
    expect(meta.share[3]).toBe(meta.description);
    expect(meta.share.join(' ')).not.toMatch(/private|lake|mobileDownload/);
    expect([meta.title, ...meta.share, meta.alt, meta.schema].join(' '), path).not.toMatch(/pixiv(?!iz)/i);
    if (canonical === '/')
      expect(JSON.parse(meta.schema!)).toMatchObject({ '@type': 'WebSite', url: baseURL + '/' });
    else if (card === 'about')
      expect(JSON.parse(meta.schema!)).toMatchObject({
        '@type': 'AboutPage',
        mainEntity: { name: 'Pixiviz' },
      });
    else if (card.startsWith('rank/')) {
      const schema = JSON.parse(meta.schema!);
      expect(schema).toMatchObject({
        '@type': 'CollectionPage',
        url: meta.canonical,
        isPartOf: { '@id': baseURL + '/#website' },
      });
      if (card === 'rank/day') {
        expect(meta.title).toBe('插画日榜 | Pixiviz');
        expect(schema.mainEntity.itemListElement[0]).toMatchObject({
          position: 1,
          item: {
            '@type': 'VisualArtwork',
            name: '湖上 41000',
            url: baseURL + '/pic/41000',
            creator: { name: '画师 41000', url: baseURL + '/artist/51000' },
          },
        });
      } else expect(schema.name).toBe('新人周榜 · 2025-05-17');
    } else expect(meta.schema, path).toBeUndefined();
    if (card === 'pic/41000') expect(meta.title).toContain('湖上 41000 / 画师 41000');
    if (card === 'artist/51000') expect(meta.title).toContain('画师 41000');
    titles.add(meta.title);
  }
  expect(titles.size).toBe(paths.length);
  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.headers()['content-type']).toContain('application/xml');
  const xml = await sitemap.text();
  expect(xml).toContain('<loc>' + baseURL + '/rank?mode=week_rookie</loc>');
  expect(xml).toContain('<loc>' + baseURL + '/about</loc>');
  expect(xml).not.toMatch(
    /\/(?:account|admin|search|usearch|pic|artist|history|collection|offline|sponsor)\b/,
  );
});

test('search crawlers can read the public guide and attribution without JavaScript', async ({
  request,
  browser,
  baseURL,
}) => {
  const headers = { 'user-agent': 'OAI-SearchBot' };
  const result = await request.get('/llms.txt?tracking=private', { headers });
  expect(result.status()).toBe(200);
  expect(result.headers()['content-type']).toContain('text/plain');
  const guide = await result.text();
  expect(guide).toContain('# Pixiviz');
  expect(guide).toContain('[插画日榜](' + baseURL + '/rank)');
  expect(guide).toContain('[关于 Pixiviz](' + baseURL + '/about)');
  expect(guide).not.toMatch(
    /pixiv(?!iz)|private|\/(?:account|admin|collection|history|search|usearch|artist|pic)\b/i,
  );
  const page = await browser.newPage({ javaScriptEnabled: false, userAgent: headers['user-agent'] });
  try {
    const response = await page.goto(baseURL + '/about');
    expect(response?.headers()['x-robots-tag']).toBeUndefined();
    await expect(page.locator('link[rel=describedby]')).toHaveAttribute('href', baseURL + '/llms.txt');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('关于 Pixiviz');
    await expect(page.getByRole('main')).toContainText('未登录时');
    await page.route('**/image/**', (route) => route.fulfill({ path: 'static/favicon.png' }));
    await page.getByRole('link', { name: '插画日榜' }).click();
    await expect(page).toHaveTitle('插画日榜 | Pixiviz');
    await expect(page.locator('article').first()).toContainText('画师 41000');
    await expect(page.locator('body')).not.toHaveText(/pixiv(?!iz)/i, { useInnerText: true });
  } finally {
    await page.close();
  }
});

test('client navigation replaces the share card without loading OG assets', async ({ page, baseURL }) => {
  const loaded: string[] = [];
  page.on('request', (request) => {
    if (/\/og\/|takumi|noto-sans-sc/.test(request.url())) loaded.push(request.url());
  });
  await page.route('**/image/**', (route) => route.fulfill({ path: 'static/favicon.png' }));
  await page.goto('/');
  const image = page.locator('meta[property="og:image"]');
  const schema = page.locator('script[type="application/ld+json"]');
  await expect(schema).toHaveCount(1);
  await page.getByRole('contentinfo').getByRole('link', { name: '隐私说明' }).click();
  await expect(image).toHaveAttribute('content', baseURL + '/og/privacy.png');
  await expect(schema).toHaveCount(0);
  await page.goBack();
  await expect(image).toHaveAttribute('content', baseURL + '/og/home/day/42000.png');
  await expect(schema).toHaveCount(1);
  expect(loaded).toEqual([]);
});
