// GPX and TCX through txml, a small non-validating XML parser that never expands entities or loads anything. A file
// with a DOCTYPE (where entity definitions and external references live) is refused before parsing, so neither an
// XML bomb nor XXE is reachable; deep nesting fails the parse (stack overflow) instead of the process. txml forgives
// unclosed tags, so the document's structure is checked first: a truncated file is refused, never half imported.
import { parse, type TNode } from 'txml/txml';

import { ImportError } from './parsed.js';

/** The document's root element. `invalid_file` unless the bytes are UTF-8 XML without a DOCTYPE. */
export function parseXml(bytes: Uint8Array): TNode {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new ImportError('invalid_file');
  }
  if (/<!(DOCTYPE|ENTITY)/i.test(text) || !isWellFormed(text)) throw new ImportError('invalid_file');
  let nodes: (TNode | string)[];
  try {
    // No tag is treated as an HTML void element: GPX has `<link>`, and extensions may use `<hr>`.
    nodes = parse(text, { selfClosingTags: [], keepComments: false });
  } catch {
    throw new ImportError('invalid_file');
  }
  const root = nodes.find((node): node is TNode => typeof node !== 'string' && !node.tagName.startsWith('?'));
  if (root === undefined) throw new ImportError('invalid_file');
  return root;
}

const NAME = '[A-Za-z_][\\w.:-]*';
/**
 * At a `<`: a comment, CDATA, a processing instruction, a start tag (name, attributes with quoted values, optional
 * self-closing slash) or an end tag. Anything else at a `<` is malformed.
 */
const MARKUP = new RegExp(
  `<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<\\?[\\s\\S]*?\\?>` +
    `|<(${NAME})(?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*\\s*(/?)>|</(${NAME})\\s*>`,
  'y',
);

/**
 * Whether the text is one well-formed element tree: every tag matched by its end tag in order, exactly one root, and
 * nothing but whitespace, comments and processing instructions around it. A linear scan; DOCTYPEs are refused before.
 */
export function isWellFormed(text: string): boolean {
  const open: string[] = [];
  let roots = 0;
  let pos = 0;
  while (pos < text.length) {
    const next = text.indexOf('<', pos);
    const between = text.slice(pos, next === -1 ? text.length : next);
    // Text belongs inside the root element only.
    if (open.length === 0 && between.trim() !== '') return false;
    if (next === -1) break;
    MARKUP.lastIndex = next;
    const match = MARKUP.exec(text);
    if (match === null) return false;
    const [token, startName, selfClosing, endName] = match;
    if (startName !== undefined) {
      if (open.length === 0 && ++roots > 1) return false;
      if (selfClosing !== '/') open.push(startName);
    } else if (endName !== undefined && open.pop() !== endName) return false;
    pos = next + token.length;
  }
  return roots === 1 && open.length === 0;
}

/** The element name without its namespace prefix. */
export const localName = (node: TNode) => node.tagName.slice(node.tagName.indexOf(':') + 1);

export function children(node: TNode | undefined, name: string): TNode[] {
  return (node?.children ?? []).filter((c): c is TNode => typeof c !== 'string' && localName(c) === name);
}

export const child = (node: TNode | undefined, name: string): TNode | undefined => children(node, name)[0];

/** The first element named `path[last]` below `node` along `path`, or undefined. */
export function at(node: TNode | undefined, ...path: string[]): TNode | undefined {
  let current = node;
  for (const name of path) current = child(current, name);
  return current;
}

/** Every element named `name` anywhere below `node` (iteratively, depth first in document order). */
export function descendants(node: TNode, name: string): TNode[] {
  const found: TNode[] = [];
  const stack: TNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current !== node && localName(current) === name) found.push(current);
    for (let i = current.children.length - 1; i >= 0; i--) {
      const c = current.children[i]!;
      if (typeof c !== 'string') stack.push(c);
    }
  }
  return found;
}

/** The element's text (its direct text children, trimmed), or undefined. */
export function text(node: TNode | undefined): string | undefined {
  if (node === undefined) return undefined;
  const value = node.children
    .filter((c): c is string => typeof c === 'string')
    .join('')
    .trim();
  return value === '' ? undefined : value;
}

/** The element's text as a finite number, or undefined. */
export function number(node: TNode | string | null | undefined): number | undefined {
  const raw = typeof node === 'string' ? node : node === null ? undefined : text(node);
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/** An ISO 8601 time as epoch milliseconds, or undefined. */
export function instant(node: TNode | string | null | undefined): number | undefined {
  const raw = typeof node === 'string' ? node : node === null ? undefined : text(node);
  if (raw === undefined) return undefined;
  const value = Date.parse(raw);
  return Number.isFinite(value) ? value : undefined;
}

/** The five predefined XML entities and character references, decoded (txml leaves text as written). */
export function decodeText(value: string | undefined): string | undefined {
  return value
    ?.replace(/&#x([0-9a-f]{1,6});|&#([0-9]{1,7});/gi, (match, hex: string | undefined, dec: string | undefined) => {
      const code = hex !== undefined ? parseInt(hex, 16) : Number(dec);
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(
      /&(lt|gt|quot|apos|amp);/g,
      (_, name: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name]!,
    );
}
