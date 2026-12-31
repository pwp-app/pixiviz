import { settled } from 'svelte';

export type NavigationType = 'enter' | 'form' | 'leave' | 'link' | 'goto' | 'popstate';
export type TransitionType = 'forward' | 'backward' | 'detail-in' | 'detail-out' | 'filter' | 'chrome';

export interface TransitionPlan {
  types: TransitionType[];
  targetArtId: string | null;
  sourceArtId: string | null;
}

export interface NavigationDescriptor {
  from: { pathname: string; href: string } | null;
  to: { pathname: string; href: string } | null;
  type: NavigationType;
  shallow: boolean;
  willUnload: boolean;
  delta?: number;
  maintenance?: boolean;
}

export interface NavigationEventLike {
  from: { url: { pathname: string; href: string } } | null;
  to: { url: { pathname: string; href: string } } | null;
  type: NavigationType;
  shallow: boolean;
  willUnload: boolean;
  complete: Promise<void>;
  delta?: number;
  event?: Event;
}

const TOP_TABS = ['/', '/rank', '/collection', '/history'];

function picId(pathname: string): string | null {
  const match = /^\/pic\/([^/?#]+)$/.exec(pathname);
  return match ? match[1] : null;
}

function routeDepth(pathname: string): number {
  if (TOP_TABS.includes(pathname)) return 0;
  if (pathname.startsWith('/artist/')) return 2;
  if (pathname.startsWith('/pic/')) return 3;
  return 1;
}

export function planTransition(nav: NavigationDescriptor): TransitionPlan | null {
  const { from, to, type, shallow, willUnload, delta, maintenance } = nav;
  if (!from || !to || willUnload || shallow || from.href === to.href) return null;

  const sourceArtId = picId(from.pathname);
  const targetArtId = picId(to.pathname);
  const chrome: TransitionType[] =
    (!sourceArtId || !!maintenance) && (!targetArtId || !!maintenance) ? ['chrome'] : [];

  if (targetArtId) {
    if (sourceArtId === targetArtId) {
      return { types: ['filter', ...chrome], targetArtId: null, sourceArtId: null };
    }
    if (type === 'popstate' && (delta ?? 0) < 0 && sourceArtId) {
      return { types: ['detail-out', ...chrome], targetArtId: null, sourceArtId };
    }
    return { types: ['detail-in', ...chrome], targetArtId, sourceArtId: null };
  }

  if (sourceArtId) {
    if (type === 'popstate' && (delta ?? 0) <= 0) {
      return { types: ['detail-out', ...chrome], targetArtId: null, sourceArtId };
    }
    const direction: TransitionType = routeDepth(to.pathname) === 0 ? 'backward' : 'forward';
    return { types: [direction, ...chrome], targetArtId: null, sourceArtId: null };
  }

  if (from.pathname === to.pathname) {
    return { types: ['filter', ...chrome], targetArtId: null, sourceArtId: null };
  }

  const fromTab = TOP_TABS.indexOf(from.pathname);
  const toTab = TOP_TABS.indexOf(to.pathname);
  if (fromTab !== -1 && toTab !== -1) {
    return {
      types: [toTab > fromTab ? 'forward' : 'backward', ...chrome],
      targetArtId: null,
      sourceArtId: null,
    };
  }

  if (from.pathname.startsWith('/search/') && to.pathname.startsWith('/usearch/')) {
    return { types: ['forward', ...chrome], targetArtId: null, sourceArtId: null };
  }
  if (from.pathname.startsWith('/usearch/') && to.pathname.startsWith('/search/')) {
    return { types: ['backward', ...chrome], targetArtId: null, sourceArtId: null };
  }
  if (from.pathname === '/privacy' && to.pathname === '/tos') {
    return { types: ['forward', ...chrome], targetArtId: null, sourceArtId: null };
  }
  if (from.pathname === '/tos' && to.pathname === '/privacy') {
    return { types: ['backward', ...chrome], targetArtId: null, sourceArtId: null };
  }

  const fromDepth = routeDepth(from.pathname);
  const toDepth = routeDepth(to.pathname);
  const direction: TransitionType =
    toDepth !== fromDepth
      ? toDepth > fromDepth
        ? 'forward'
        : 'backward'
      : type === 'popstate' && (delta ?? 0) < 0
        ? 'backward'
        : 'forward';

  return { types: [direction, ...chrome], targetArtId: null, sourceArtId: null };
}

function inViewport(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  );
}

function escapeAttr(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&');
}

function findArtCard(id: string, event?: Event): HTMLElement | null {
  const selector = `[data-art-id="${escapeAttr(id)}"]`;
  for (const origin of [event?.target, document.activeElement]) {
    if (!(origin instanceof Element)) continue;
    const candidate =
      origin.closest<HTMLElement>(selector) ??
      origin.closest('article')?.querySelector<HTMLElement>(selector);
    if (candidate && inViewport(candidate)) return candidate;
  }
  for (const candidate of document.querySelectorAll<HTMLElement>(selector)) {
    if (inViewport(candidate)) return candidate;
  }
  return null;
}

function findArtStage(id: string): HTMLElement | null {
  const stage = document.querySelector<HTMLElement>(`[data-art-stage="${escapeAttr(id)}"]`);
  return stage && inViewport(stage) ? stage : null;
}

let activeToken: symbol | undefined;
const activeNamed = new Set<HTMLElement>();

function clearNamed() {
  for (const element of activeNamed) {
    element.style.viewTransitionName = '';
  }
  activeNamed.clear();
}

function assignArtwork(element: HTMLElement | null) {
  if (!element) return;
  element.style.viewTransitionName = 'artwork';
  activeNamed.add(element);
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (
    callbackOrOptions:
      (() => Promise<void> | void) | { update: () => Promise<void> | void; types?: string[] },
  ) => { finished: Promise<void> };
};

export function startPageTransition(
  navigation: NavigationEventLike,
  maintenance = false,
): Promise<void> | void {
  const doc = document as ViewTransitionDocument;
  if (
    typeof doc.startViewTransition !== 'function' ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return;
  }

  const plan = planTransition({
    from: navigation.from?.url ?? null,
    to: navigation.to?.url ?? null,
    type: navigation.type,
    shallow: navigation.shallow,
    willUnload: navigation.willUnload,
    delta: navigation.type === 'popstate' ? navigation.delta : undefined,
    maintenance,
  });
  if (!plan) return;

  // Native mobile tab bars switch views immediately without full-screen snapshot
  // and slide latency; keep mobile view transitions for shared-artwork detail morphs.
  if (
    !plan.targetArtId &&
    !plan.sourceArtId &&
    (matchMedia('(max-width: 680px)').matches || document.getElementsByTagName('article').length > 72)
  ) {
    return;
  }

  clearNamed();
  const token = (activeToken = Symbol('view-transition'));
  const triggerEvent = 'event' in navigation ? navigation.event : undefined;
  const types = [...plan.types];

  let matchedOld = false;
  if (plan.targetArtId) {
    const card = findArtCard(plan.targetArtId, triggerEvent);
    if (card) {
      assignArtwork(card);
      matchedOld = true;
    } else {
      const idx = types.indexOf('detail-in');
      if (idx !== -1) types[idx] = 'forward';
    }
  } else if (plan.sourceArtId) {
    const stage = findArtStage(plan.sourceArtId);
    if (stage) {
      assignArtwork(stage);
      matchedOld = true;
    } else {
      const idx = types.indexOf('detail-out');
      if (idx !== -1) types[idx] = 'backward';
    }
  }

  const supportsTypes =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('selector(:active-view-transition-type(forward))');

  return new Promise<void>((resolve) => {
    const update = async () => {
      resolve();
      try {
        await navigation.complete;
        await settled();
      } catch {
        return;
      }
      if (activeToken !== token || !matchedOld) return;
      if (plan.targetArtId) {
        assignArtwork(findArtStage(plan.targetArtId));
      } else if (plan.sourceArtId) {
        assignArtwork(findArtCard(plan.sourceArtId));
      }
    };

    let transition: { finished: Promise<void> };
    try {
      transition = supportsTypes
        ? doc.startViewTransition!({ update, types })
        : doc.startViewTransition!(update);
    } catch {
      clearNamed();
      resolve();
      return;
    }

    const finalize = () => {
      resolve();
      if (activeToken === token) {
        clearNamed();
        activeToken = undefined;
      }
      if (!document.activeElement || document.activeElement === document.body) {
        document.getElementById('content')?.focus({ preventScroll: true });
      }
    };
    transition.finished.then(finalize, finalize);
  });
}
