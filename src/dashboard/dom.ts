export type Child = Node | string | null | undefined | false

/** Makes an element. Text always goes in as text, so nothing from a config can become HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string | boolean | ((e: Event) => void)> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) {
    if (typeof value === 'function') node.addEventListener(name, value)
    else if (value === true) node.setAttribute(name, '')
    else if (value !== false) node.setAttribute(name, value)
  }
  node.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false))
  return node
}
export const get = (id: string) => document.getElementById(id)!
