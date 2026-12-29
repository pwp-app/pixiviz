import { array, isObject, record } from '../contracts';
import { filtered } from './filter';

const tagExceptions = new Set(['尻', '漫画素材工坊', '描き方', 'お絵かきtips']);
const deniedFields = [
  'x_restrict',
  'xRestrict',
  'restrict',
  'isMasked',
  'is_masked',
  'isLoginOnly',
  'is_login_only',
  'isUnlisted',
  'is_unlisted',
  'isPrivate',
  'is_private',
  'visibilityScope',
  'visibility_scope',
  'isR18',
  'is_r18',
  'r18',
  'r18g',
  'r18G',
  'R18',
  'R18G',
  'isR18G',
  'is_r18g',
  'isAdult',
  'is_adult',
  'adult',
  'isSensitive',
  'sensitive',
  'nsfw',
  'isNsfw',
  'isNSFW',
  'is_nsfw',
  'isAdultContent',
  'is_adult_content',
  'is_sensitive',
  'isRestricted',
  'is_restricted',
  'isDeleted',
  'is_deleted',
];
const falseValues = new Set<unknown>([undefined, null, 0, false, '', '0', 'false']);
const truthy = (value: unknown) => !falseValues.has(value);
function unsafeText(text: unknown) {
  if (typeof text !== 'string') return false;
  if (filtered(text)) return true;
  if (!/[&<]/.test(text)) return false;
  // Check the displayed text as well as the raw markup. Decode numeric
  // references before stripping tags; neither string is rendered as HTML.
  const visible = text
    .replace(/&#(x[0-9a-f]{1,8}|\d{1,8});/gi, (raw, digits: string) => {
      const cp = /^x/i.test(digits) ? Number.parseInt(digits.slice(1), 16) : Number(digits);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : raw;
    })
    .replace(/&(?:nbsp|ZeroWidthSpace|zwnj|zwj|shy|Tab|NewLine);/gi, '')
    .replace(/<[^<>]*>/g, '');
  return visible !== text && filtered(visible);
}

export function restricted(data: unknown) {
  const item = record(data);
  if (
    deniedFields.some((key) => truthy(item[key])) ||
    item.visible === false ||
    item.isVisible === false ||
    item.is_visible === false
  )
    return true;
  for (const key of ['sanity_level', 'sanityLevel', 'sl']) {
    if (item[key] == null) continue;
    const n = Number(item[key]);
    if (!Number.isInteger(n) || n < 0 || n >= 3) return true;
  }
  for (const flags of [record(item.illust_content_type), record(item.illustContentType)]) {
    if (['sexual', 'lo', 'violent', 'grotesque', 'r18', 'r18g', 'drug'].some((key) => truthy(flags[key])))
      return true;
  }
  return ['rating', 'contentRating', 'age_limit', 'ageLimit', 'age_restriction', 'ageRestriction'].some(
    (key) => {
      const value = item[key];
      return (
        value != null &&
        !['0', 'all', 'safe', 'general', '全年齢', 'all_ages', 'false', ''].includes(
          String(value).toLowerCase(),
        )
      );
    },
  );
}

export function hasRating(data: unknown) {
  const item = record(data);
  return [
    item.x_restrict,
    item.xRestrict,
    record(item.illust_content_type).sexual,
    record(item.illustContentType).sexual,
  ].some((flag) => flag === 0 || flag === '0' || flag === false);
}

export function riskyTag(data: unknown) {
  const tag = record(data);
  if (restricted(tag) || restricted(tag.translation) || restricted(tag.translations)) return true;
  const fields = [
    tag.name,
    tag.tag,
    tag.tag_name,
    tag.translated_name,
    tag.translatedName,
    typeof data === 'string' ? data : '',
    ...Object.values(record(tag.translation)),
    ...Object.values(record(tag.translations)),
  ];
  const bad = (value: unknown) =>
    typeof value === 'string' &&
    (unsafeText(value) || tagExceptions.has(value.normalize('NFKC').trim().toLowerCase()));
  return fields.some((value) => {
    if (!isObject(value)) return bad(value);
    return restricted(value) || [value.name, value.tag, value.translation, value.translated_name].some(bad);
  });
}

// Check the complete source before trimming fields for the public API. In
// particular, don't just inspect the first N tags or the preferred translation.
export function risky(data: unknown) {
  if (!isObject(data) || restricted(data)) return true;
  const user = record(data.user);
  if (restricted(user) || restricted(data.tags)) return true;
  for (const part of [
    data.meta_single_page,
    data.image_urls,
    data.urls,
    data.profile_image_urls,
    user.profile_image_urls,
  ]) {
    if (part && restricted(part)) return true;
  }
  for (const translation of [data.titleCaptionTranslation, data.title_caption_translation]) {
    if (!isObject(translation)) continue;
    if (restricted(translation) || unsafeText(translation.title) || unsafeText(translation.caption))
      return true;
  }
  if ([data.alt, data.translated_title, data.translated_caption].some(unsafeText)) return true;
  if (
    [
      data.name,
      data.account,
      data.comment,
      data.title,
      data.illustTitle,
      data.caption,
      data.description,
      data.illustComment,
      data.user_name,
      data.userName,
      data.userAccount,
      user.name,
      user.account,
      user.comment,
    ].some(unsafeText)
  )
    return true;
  for (const key of ['tags', 'illust_tags', 'illustTags']) {
    const entries = data[key];
    if (unsafeText(entries) || (isObject(entries) && restricted(entries))) return true;
    if (array(record(entries).tags ?? entries).some(riskyTag)) return true;
  }
  return false;
}
