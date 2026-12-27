// A small, strict, read-only XML parser for the files inside an EPUB: container.xml, the package
// document, nav, NCX and chapters. Port of the native app's EPUBCore/XML/XMLTree.swift, written
// without the DOM so the engine runs in the page, the service worker, Web Workers and Node.
//
// - Element and attribute names are *local* names (namespace prefixes are stripped), so
//   `<opf:package>`, `<package>` and `epub:type="toc"` match without caring which prefix a book
//   chose. `xmlns` declarations aren't kept as attributes.
// - Strict like a browser's XHTML parser: mismatched or unclosed tags, a bare `&`, a `<` in an
//   attribute or text outside the root element are errors. A broken file fails; it isn't guessed at.
// - HTML named entities (`&nbsp;`, `&mdash;` …) are known from a table, since the XHTML DTD that
//   declares them is never loaded. Unknown entities are kept as literal text ("&madeup;").
// - Nothing external is ever loaded: DTDs (internal subsets included) are skipped, so no entity
//   is ever expanded from one ("billion laughs" and external-entity tricks do nothing).
// - Nesting deeper than 256 levels is an error, so hostile files can't exhaust the stack of the
//   code that walks the tree.

import { EPUBError } from "./errors";
import { HTML_ENTITIES, XML_ENTITIES } from "./htmlEntities";
import { decodeMarkup } from "./text";

export const MAX_DEPTH = 256;

export type XNode = XElement | string;

export class XElement {
  readonly children: XNode[] = [];

  constructor(
    /** Local name, without any prefix. */
    readonly name: string,
    /** Attributes as written: [qualified name, value]. */
    readonly attributes: ReadonlyArray<readonly [string, string]>,
  ) {}

  /** Direct child elements. */
  get elements(): XElement[] {
    return this.children.filter((child): child is XElement => typeof child !== "string");
  }

  /** Attribute by local name: `attr("type")` matches both `type` and `epub:type`. */
  attr(localName: string): string | undefined {
    for (const [name, value] of this.attributes) if (name === localName) return value;
    for (const [name, value] of this.attributes) {
      const colon = name.lastIndexOf(":");
      if (colon >= 0 && name.slice(colon + 1) === localName) return value;
    }
    return undefined;
  }

  /** First direct child element with this local name. */
  first(name: string): XElement | undefined {
    return this.elements.find((element) => element.name === name);
  }

  /** All direct child elements with this local name. */
  all(name: string): XElement[] {
    return this.elements.filter((element) => element.name === name);
  }

  /** All descendant elements with this local name, in document order. */
  descendants(name: string): XElement[] {
    const found: XElement[] = [];
    const visit = (element: XElement) => {
      for (const child of element.children) {
        if (typeof child === "string") continue;
        if (child.name === name) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  /** All text inside this element, including nested elements and CDATA, in document order. The
   *  same as a browser's `textContent` (comments and processing instructions aren't text). */
  get textContent(): string {
    let text = "";
    const visit = (element: XElement) => {
      for (const child of element.children) {
        if (typeof child === "string") text += child;
        else visit(child);
      }
    };
    visit(this);
    return text;
  }

  /** `textContent` with runs of whitespace collapsed to single spaces and the ends trimmed. */
  get collapsedText(): string {
    return this.textContent.split(/\s+/).filter(Boolean).join(" ");
  }
}

/** Parses a file's bytes, honouring its byte-order mark or encoding declaration. */
export function parseXMLBytes(bytes: Uint8Array, path: string): XElement {
  const text = decodeMarkup(bytes);
  if (text === null) throw new EPUBError("invalidXML", `${path}: unknown text encoding`);
  return parseXML(text, path);
}

/** Parses `text` into a tree. `path` is only used in error messages. */
export function parseXML(text: string, path: string): XElement {
  try {
    return new Parser(text).parse();
  } catch (error) {
    if (error instanceof SyntaxProblem) throw new EPUBError("invalidXML", `${path}: ${error.message}`);
    throw error;
  }
}

class SyntaxProblem extends Error {}

// Names: ASCII name characters, or any non-ASCII character (XML allows most of them).
const NAME_START = /[A-Za-z_:\u00C0-\uFFFF]/;
const NAME = /[A-Za-z0-9_:.\-\u00B7-\uFFFF]*/y;
const WHITESPACE = /[ \t\r\n]*/y;
const ENTITY = /&(?:#x([0-9A-Fa-f]+)|#([0-9]+)|([A-Za-z_:][A-Za-z0-9_:.\-]*));/y;

class Parser {
  private at = 0;
  private readonly stack: XElement[] = [];
  /** Qualified names of the open elements, to match end tags exactly (`</opf:item>`). */
  private readonly qnames: string[] = [];
  private root: XElement | undefined;
  private readonly s: string;

  constructor(text: string) {
    // XML parsers normalise line endings before anything else.
    this.s = text.replace(/\r\n?/g, "\n");
  }

  parse(): XElement {
    const s = this.s;
    while (this.at < s.length) {
      const lt = s.indexOf("<", this.at);
      if (lt !== this.at) {
        const end = lt < 0 ? s.length : lt;
        this.text(this.decode(s.slice(this.at, end)));
        this.at = end;
        continue;
      }
      if (s.startsWith("<?", lt)) this.skipPast("?>", "unterminated processing instruction");
      else if (s.startsWith("<!--", lt)) this.skipPast("-->", "unterminated comment");
      else if (s.startsWith("<![CDATA[", lt)) {
        const end = s.indexOf("]]>", lt + 9);
        if (end < 0) throw new SyntaxProblem("unterminated CDATA section");
        if (!this.stack.length) throw new SyntaxProblem("CDATA outside the root element");
        this.text(s.slice(lt + 9, end));
        this.at = end + 3;
      } else if (s.startsWith("<!DOCTYPE", lt)) this.skipDoctype();
      else if (s.startsWith("</", lt)) this.endTag();
      else this.startTag();
    }
    if (this.stack.length) throw new SyntaxProblem(`<${this.stack[this.stack.length - 1].name}> is never closed`);
    if (!this.root) throw new SyntaxProblem("no root element");
    return this.root;
  }

  private text(text: string) {
    if (!text) return;
    const parent = this.stack[this.stack.length - 1];
    if (parent) {
      const last = parent.children.length - 1;
      // Keep adjacent text (text, then CDATA) together, as a DOM would after normalising.
      if (last >= 0 && typeof parent.children[last] === "string") parent.children[last] += text;
      else parent.children.push(text);
    } else if (/[^ \t\n]/.test(text)) {
      throw new SyntaxProblem(this.root ? "text after the root element" : "text before the root element");
    }
  }

  private skipPast(terminator: string, problem: string) {
    const end = this.s.indexOf(terminator, this.at);
    if (end < 0) throw new SyntaxProblem(problem);
    this.at = end + terminator.length;
  }

  /** <!DOCTYPE …> including an internal subset in [ … ], whose declarations are ignored. */
  private skipDoctype() {
    if (this.root || this.stack.length) throw new SyntaxProblem("DOCTYPE inside the document");
    const s = this.s;
    let depth = 0;
    let quote = "";
    for (let i = this.at + 9; i < s.length; i++) {
      const c = s[i];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === "[") depth++;
      else if (c === "]") depth--;
      else if (c === ">" && depth <= 0) {
        this.at = i + 1;
        return;
      }
    }
    throw new SyntaxProblem("unterminated DOCTYPE");
  }

  private startTag() {
    const s = this.s;
    this.at++; // <
    const qname = this.name("element");
    const attributes: [string, string][] = [];
    const seen = new Set<string>();
    for (;;) {
      const before = this.at;
      this.skipWhitespace();
      if (s.startsWith("/>", this.at)) {
        this.at += 2;
        this.open(qname, attributes, true);
        return;
      }
      if (s[this.at] === ">") {
        this.at++;
        this.open(qname, attributes, false);
        return;
      }
      if (this.at >= s.length) throw new SyntaxProblem(`unterminated <${qname}>`);
      if (this.at === before) throw new SyntaxProblem(`expected a space before an attribute in <${qname}>`);
      const name = this.name("attribute");
      this.skipWhitespace();
      if (s[this.at] !== "=") throw new SyntaxProblem(`attribute ${name} in <${qname}> has no value`);
      this.at++;
      this.skipWhitespace();
      const quote = s[this.at];
      if (quote !== '"' && quote !== "'") throw new SyntaxProblem(`attribute ${name} in <${qname}> isn't quoted`);
      const end = s.indexOf(quote, this.at + 1);
      if (end < 0) throw new SyntaxProblem(`unterminated attribute ${name} in <${qname}>`);
      const raw = s.slice(this.at + 1, end);
      if (raw.includes("<")) throw new SyntaxProblem(`'<' in attribute ${name} of <${qname}>`);
      this.at = end + 1;
      if (seen.has(name)) throw new SyntaxProblem(`attribute ${name} repeated in <${qname}>`);
      seen.add(name);
      if (name === "xmlns" || name.startsWith("xmlns:")) continue;
      // Attribute-value normalisation: literal whitespace characters become spaces.
      attributes.push([name, this.decode(raw.replace(/[\t\n]/g, " "))]);
    }
  }

  private open(qname: string, attributes: [string, string][], selfClosing: boolean) {
    if (this.stack.length >= MAX_DEPTH) throw new SyntaxProblem(`elements are nested more than ${MAX_DEPTH} levels deep`);
    const element = new XElement(localName(qname), attributes);
    const parent = this.stack[this.stack.length - 1];
    if (parent) parent.children.push(element);
    else if (this.root) throw new SyntaxProblem("more than one root element");
    else this.root = element;
    if (!selfClosing) {
      this.stack.push(element);
      this.qnames.push(qname);
    }
  }

  private endTag() {
    this.at += 2; // </
    const qname = this.name("element");
    this.skipWhitespace();
    if (this.s[this.at] !== ">") throw new SyntaxProblem(`unterminated </${qname}>`);
    this.at++;
    const open = this.qnames.pop();
    this.stack.pop();
    if (open !== qname) throw new SyntaxProblem(open ? `</${qname}> closes <${open}>` : `</${qname}> without an opening tag`);
  }

  private name(what: string): string {
    const s = this.s;
    if (!NAME_START.test(s[this.at] ?? "")) throw new SyntaxProblem(`invalid ${what} name at ${this.at}`);
    NAME.lastIndex = this.at + 1;
    NAME.exec(s);
    const name = s.slice(this.at, NAME.lastIndex);
    this.at = NAME.lastIndex;
    return name;
  }

  private skipWhitespace() {
    WHITESPACE.lastIndex = this.at;
    WHITESPACE.exec(this.s);
    this.at = WHITESPACE.lastIndex;
  }

  /** Replaces character and entity references. */
  private decode(raw: string): string {
    if (!raw.includes("&")) return raw;
    let out = "";
    let from = 0;
    for (let amp = raw.indexOf("&"); amp >= 0; amp = raw.indexOf("&", from)) {
      out += raw.slice(from, amp);
      ENTITY.lastIndex = amp;
      const match = ENTITY.exec(raw);
      if (!match) throw new SyntaxProblem(`a bare '&' (write &amp;): "${raw.slice(amp, amp + 12)}"`);
      const [whole, hex, decimal, named] = match;
      if (named !== undefined) {
        const code = HTML_ENTITIES[named];
        out += XML_ENTITIES[named] ?? (code !== undefined ? String.fromCodePoint(code) : whole);
      } else {
        const code = hex !== undefined ? parseInt(hex, 16) : parseInt(decimal, 10);
        if (!isXMLChar(code)) throw new SyntaxProblem(`invalid character reference ${whole}`);
        out += String.fromCodePoint(code);
      }
      from = amp + whole.length;
    }
    return out + raw.slice(from);
  }
}

function localName(qname: string): string {
  const colon = qname.lastIndexOf(":");
  return colon >= 0 ? qname.slice(colon + 1) : qname;
}

/** XML 1.0's Char production. */
function isXMLChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}
