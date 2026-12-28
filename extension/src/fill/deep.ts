/**
 * Looking through shadow roots. Some application pages (SmartRecruiters among
 * them) are built from web components, whose inputs sit in shadow trees that
 * querySelectorAll doesn't enter.
 */

/** Every element matching ``selector`` under ``root``, in page order, inside open shadow roots too. */
export function queryDeep<T extends Element = HTMLElement>(root: ParentNode, selector: string): T[] {
  const out: T[] = [];
  const visit = (node: ParentNode) => {
    const found = new Set<Element>(node.querySelectorAll(selector));
    // A SAP date picker is filled as a whole (dom.ts), not through the input inside it.
    const hosts = Array.from(node.querySelectorAll("*")).filter((el) => el.shadowRoot && !el.tagName.startsWith("UI5-DATE-PICKER"));
    const inOrder = hosts.length
      ? [...new Set([...found, ...hosts])].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      : found;
    for (const el of inOrder) {
      if (found.has(el)) out.push(el as T);
      if (hosts.includes(el)) visit(el.shadowRoot!);
    }
  };
  visit(root);
  return out;
}

/** The document or shadow root an element is in, for looking up the ids it refers to. */
export function treeOf(el: Element): Document | ShadowRoot {
  const root = el.getRootNode();
  return root instanceof Document || root instanceof ShadowRoot ? root : el.ownerDocument;
}

/** The element whose shadow tree ``el`` is in, or null. */
export function hostOf(el: Element): HTMLElement | null {
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? (root.host as HTMLElement) : null;
}
