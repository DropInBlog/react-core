import { HeadData, HeadItem, HeadItems, MaybeArray, ScriptDescriptor } from './types';

export interface HeadDescriptor {
  tag: string;
  attributes?: Record<string, string>;
  content?: string;
}

const MANAGED_ATTR = 'data-dropinblog-managed';
const PERSIST_ATTR = 'data-dropinblog-persist';
// Links a page has only one of. Others, such as stylesheet and alternate, are
// added next to the site's own.
const SINGLE_LINK_RELS = new Set(['canonical', 'next', 'prev']);
export const SEARCH_DIALOG_ID = 'dib-search-dialog';
const loadedExternalScripts = new Set<string>();

const toArray = <T>(value?: MaybeArray<T>): T[] => {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.filter((item): item is T => item !== undefined && item !== null);
  }
  return [value];
};

const pushMeta = (
  descriptors: HeadDescriptor[],
  attributes: Record<string, string | undefined>
) => {
  const sanitized = Object.fromEntries(
    Object.entries(attributes).filter(([, val]) => val !== undefined && val !== null)
  ) as Record<string, string>;
  if (Object.keys(sanitized).length) {
    descriptors.push({ tag: 'meta', attributes: sanitized });
  }
};

const pushLink = (
  descriptors: HeadDescriptor[],
  attributes: Record<string, string | undefined>
) => {
  const sanitized = Object.fromEntries(
    Object.entries(attributes).filter(([, val]) => val !== undefined && val !== null)
  ) as Record<string, string>;
  if (Object.keys(sanitized).length) {
    descriptors.push({ tag: 'link', attributes: sanitized });
  }
};

const isHeadItem = (value: unknown): value is HeadItem => {
  return Boolean(value && typeof value === 'object' && 'tag' in (value as HeadItem));
};

const normalizeHeadItems = (headItems?: HeadItems): HeadItem[] => {
  if (!headItems) return [];

  const result: HeadItem[] = [];
  const pushValue = (value: unknown) => {
    if (!value) return;
    if (Array.isArray(value)) {
      value.forEach(pushValue);
      return;
    }
    if (isHeadItem(value)) {
      result.push(value);
    }
  };

  if (Array.isArray(headItems)) {
    headItems.forEach(pushValue);
  } else if (typeof headItems === 'object') {
    Object.values(headItems).forEach(pushValue);
  }

  return result;
};

const serializeAttributes = (attributes?: Record<string, string>) => {
  if (!attributes) return '';
  return Object.entries(attributes)
    .filter(([key]) => key !== MANAGED_ATTR)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join(';');
};

const descriptorSignature = (descriptor: HeadDescriptor) => {
  const tag = descriptor.tag.toLowerCase();
  const attrs = serializeAttributes(descriptor.attributes);
  const content = descriptor.content ?? '';
  return `${tag}|${attrs}|${content}`;
};

const normalizeScriptAttributes = (entry: ScriptDescriptor) => {
  if (typeof entry === 'string') {
    return { src: entry, defer: 'true' } as Record<string, string>;
  }

  const attributes: Record<string, string> = {};
  Object.entries(entry).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    if (typeof value === 'boolean') {
      attributes[key] = value ? 'true' : 'false';
    } else {
      attributes[key] = value;
    }
  });

  if (!attributes.src) {
    throw new Error('Script descriptor requires a src attribute.');
  }

  if (!('defer' in attributes) && attributes.type !== 'module') {
    attributes.defer = 'true';
  }

  return attributes;
};

interface ManagedDocument extends Document {
  __dropinblogHeadSignature?: string;
  /** The site's own tags the blog replaced, put back by clearHeadData. */
  __dropinblogReplacedTags?: Element[];
}

export function buildHeadDescriptors(
  headData?: HeadData,
  headItemsInput?: HeadItems
): HeadDescriptor[] {
  const descriptors: HeadDescriptor[] = [];
  const headItems = normalizeHeadItems(headItemsInput);
  headItems.forEach((item) => {
    if (!item.tag) return;
    descriptors.push({
      tag: item.tag,
      attributes: item.attributes,
      content: item.content,
    });
  });

  if (!headData) return descriptors;

  if (headData.title) {
    descriptors.push({ tag: 'title', content: headData.title });
    pushMeta(descriptors, { property: 'og:title', content: headData.title });
    pushMeta(descriptors, { name: 'twitter:title', content: headData.title });
  }

  if (headData.description) {
    pushMeta(descriptors, { name: 'description', content: headData.description });
    pushMeta(descriptors, { property: 'og:description', content: headData.description });
    pushMeta(descriptors, { name: 'twitter:description', content: headData.description });
  }

  if (headData.image) {
    pushMeta(descriptors, { property: 'og:image', content: headData.image });
    pushMeta(descriptors, { name: 'twitter:image', content: headData.image });
  }

  if (headData.canonical_url) {
    pushLink(descriptors, { rel: 'canonical', href: headData.canonical_url });
  }

  if (headData.rss_url) {
    pushLink(descriptors, {
      rel: 'alternate',
      type: 'application/rss+xml',
      href: headData.rss_url,
    });
  }

  if (headData.seo_url_next) {
    pushLink(descriptors, { rel: 'next', href: headData.seo_url_next });
  }

  if (headData.seo_url_prev) {
    pushLink(descriptors, { rel: 'prev', href: headData.seo_url_prev });
  }

  if (headData.noindex) {
    pushMeta(descriptors, {
      name: 'robots',
      content: 'noindex, nofollow',
    });
  }

  toArray(headData.fonts).forEach((href) => {
    pushLink(descriptors, {
      rel: 'stylesheet',
      href,
    });
  });

  const scripts = toArray(headData.js);
  if (headData.js_search) {
    scripts.push({ src: headData.js_search, type: 'module', async: true });
  }
  scripts.forEach((script) => {
    try {
      const attributes = normalizeScriptAttributes(script);
      descriptors.push({
        tag: 'script',
        attributes,
      });
    } catch (error) {
      console.error('Failed to normalize DropInBlog script descriptor', error);
    }
  });

  toArray(headData.css).forEach((css) => {
    descriptors.push({ tag: 'style', content: css });
  });

  if (headData.schema) {
    let content =
      typeof headData.schema === 'string'
        ? headData.schema
        : JSON.stringify(headData.schema);

    // If the API already returns the content wrapped in script tags, extract just the JSON
    const scriptTagMatch = content.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
    if (scriptTagMatch) {
      content = scriptTagMatch[1].trim();
    }

    descriptors.push({
      tag: 'script',
      attributes: { type: 'application/ld+json' },
      content,
    });
  }

  return descriptors;
}

function getDocument(target?: Document) {
  if (target) return target;
  if (typeof document !== 'undefined') {
    return document;
  }
  return undefined;
}

function removeConflictingElement(
  head: HTMLHeadElement,
  descriptor: HeadDescriptor,
  replacedTags: Element[]
) {
  const tag = descriptor.tag.toLowerCase();
  const replace = (node: Element) => {
    if (node.hasAttribute(MANAGED_ATTR)) return;
    replacedTags.push(node);
    node.remove();
  };

  if (tag === 'meta') {
    const name = descriptor.attributes?.name;
    const property = descriptor.attributes?.property;

    if (name) {
      head.querySelectorAll(`meta[name="${name}"]`).forEach(replace);
    } else if (property) {
      head.querySelectorAll(`meta[property="${property}"]`).forEach(replace);
    }
  } else if (tag === 'link') {
    const rel = descriptor.attributes?.rel;
    if (rel && SINGLE_LINK_RELS.has(rel)) {
      head.querySelectorAll(`link[rel="${rel}"]`).forEach(replace);
    }
  } else if (tag === 'title') {
    head.querySelectorAll('title').forEach(replace);
  }
}

function removeManagedTags(head: HTMLHeadElement) {
  head.querySelectorAll(`[${MANAGED_ATTR}]`).forEach((node) => {
    if (node.getAttribute(PERSIST_ATTR) === 'true') return;
    node.remove();
  });
}

function createElement(doc: Document, descriptor: HeadDescriptor) {
  const tag = descriptor.tag.toLowerCase();
  if (tag === 'script') {
    const src = descriptor.attributes?.src;
    if (src) {
      if (loadedExternalScripts.has(src)) {
        return null;
      }
      loadedExternalScripts.add(src);
    }
  }

  const el = doc.createElement(descriptor.tag);
  el.setAttribute(MANAGED_ATTR, 'true');
  if (descriptor.attributes) {
    Object.entries(descriptor.attributes).forEach(([key, value]) => {
      el.setAttribute(key, value);
    });
  }
  if (tag === 'script' && descriptor.attributes?.src) {
    el.setAttribute(PERSIST_ATTR, 'true');
  }
  if (descriptor.content !== undefined) {
    el.textContent = descriptor.content;
  }
  return el;
}

export function applyHeadData(
  headData?: HeadData,
  options: { headItems?: HeadItems; document?: Document } = {}
) {
  const descriptors = buildHeadDescriptors(headData, options.headItems);
  if (!headData && descriptors.length === 0) return;

  const doc = getDocument(options.document);
  if (!doc) return;
  const managedDoc = doc as ManagedDocument;
  const head = doc.head ?? doc.getElementsByTagName('head')[0];
  if (!head) return;

  const signature = JSON.stringify({
    title: headData?.title ?? '',
    descriptors: descriptors.map(descriptorSignature),
  });

  if (managedDoc.__dropinblogHeadSignature === signature) {
    return;
  }

  removeManagedTags(head);

  if (!descriptors.length) {
    managedDoc.__dropinblogHeadSignature = signature;
    return;
  }

  const replacedTags = (managedDoc.__dropinblogReplacedTags ??= []);

  descriptors.forEach((descriptor) => {
    // The search script gives up when the page has no search dialog and never
    // runs again, so it waits for the first page that has one.
    if (
      headData?.js_search &&
      descriptor.attributes?.src === headData.js_search &&
      !doc.getElementById(SEARCH_DIALOG_ID)
    ) {
      return;
    }
    removeConflictingElement(head, descriptor, replacedTags);
    const element = createElement(doc, descriptor);
    if (!element) return;
    head.appendChild(element);
  });

  managedDoc.__dropinblogHeadSignature = signature;
}

/** Removes the blog's tags and puts back the site's own that they replaced. */
export function clearHeadData() {
  const doc = getDocument() as ManagedDocument | undefined;
  if (!doc?.head) return;

  removeManagedTags(doc.head);
  // First in the head, because the browser shows the first title it finds.
  doc.head.prepend(...(doc.__dropinblogReplacedTags ?? []));
  doc.__dropinblogReplacedTags = undefined;
  doc.__dropinblogHeadSignature = undefined;
}

export { MANAGED_ATTR as DROPINBLOG_MANAGED_ATTR };
