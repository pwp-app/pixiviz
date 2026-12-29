import { isObject, type Payload, type Route } from '../contracts';
import { Failure } from '../http';
import { restricted, riskyTag } from '../safety/metadata';
import { animation, artwork, gallery, previews, profile } from './normalize';

// Reconstruct from the allow-listed shape instead of trusting stored JSON.
// An old policy, a partial write or a manually edited object must never become
// an alternative path to display an untreated upstream payload.
export function restorePublic(
  q: { route: Route; id?: string | number },
  original: unknown,
): Payload | undefined {
  if (q.route === 'search/suggestions') {
    if (Array.isArray(original))
      return original.filter((v) => typeof v === 'string' && v.length <= 100 && !riskyTag(v)).slice(0, 10);
    return;
  }
  if (!isObject(original)) return;
  if (original.error === 'filtered' || restricted(original)) throw new Failure(403, 'filtered');
  const local = original.local_only === true ? { local_only: true } : {};
  switch (q.route) {
    case 'illust/detail': {
      const item = artwork(original.illust);
      if (!item) throw new Failure(403, 'filtered');
      if (item.id === Number(q.id)) return { illust: item };
      return;
    }
    case 'user/detail': {
      const person = profile(original);
      if (person.user.id === Number(q.id)) return person;
      return;
    }
    case 'ugoira/meta':
      return animation(original, Number(q.id));
    case 'user/search':
      return {
        ...local,
        user_previews: previews(original.user_previews),
        has_more: original.has_more === true,
      };
    default:
      return {
        ...local,
        ...gallery(
          original.illusts,
          original.has_more === true,
          undefined,
          typeof original.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(original.date)
            ? original.date
            : undefined,
        ),
      };
  }
}
