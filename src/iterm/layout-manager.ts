import type { Direction } from '../security/input-validation.js';

type Tree = { paneId: string } | { direction: Direction; a: Tree; b: Tree };
export interface Leaf { paneId: string; width: number; height: number }
export class Layout {
  private tree: Tree | undefined;
  constructor(paneId: string) { this.tree = { paneId }; }
  leaves(): Leaf[] {
    const result: Leaf[] = [];
    const visit = (t: Tree, width: number, height: number): void => {
      if ('paneId' in t) result.push({ paneId: t.paneId, width, height });
      else { const w = t.direction === 'vertical' ? width / 2 : width; const h = t.direction === 'horizontal' ? height / 2 : height; visit(t.a, w, h); visit(t.b, w, h); }
    };
    if (this.tree) visit(this.tree, 1, 1);
    return result;
  }
  plan(direction: Direction | 'auto', parentPaneId?: string, suitable: (leaf: Leaf, direction: Direction) => boolean = () => true): { parentPaneId: string; direction: Direction } {
    const leaves = this.leaves().filter(x => parentPaneId === undefined || x.paneId === parentPaneId);
    // Stable DFS order resolves equal areas, yielding 1/2 then 1/3 and 2/4.
    leaves.sort((a, b) => b.width * b.height - a.width * a.height);
    for (const leaf of leaves) {
      const preferred = direction === 'auto' ? (leaf.width >= leaf.height ? 'vertical' : 'horizontal') : direction;
      if (suitable(leaf, preferred)) return { parentPaneId: leaf.paneId, direction: preferred };
      const other = preferred === 'horizontal' ? 'vertical' : 'horizontal';
      if (direction === 'auto' && suitable(leaf, other)) return { parentPaneId: leaf.paneId, direction: other };
    }
    throw new Error('No suitable managed pane for this split');
  }
  split(parent: string, paneId: string, direction: Direction): void {
    let found = false;
    const visit = (t: Tree): Tree => {
      if ('paneId' in t) { if (t.paneId !== parent) return t; found = true; return { direction, a: t, b: { paneId } }; }
      return { ...t, a: visit(t.a), b: visit(t.b) };
    };
    if (this.tree) this.tree = visit(this.tree);
    if (!found) throw new Error('Unknown split parent');
  }
  remove(paneId: string): void {
    const visit = (t: Tree): Tree | undefined => {
      if ('paneId' in t) return t.paneId === paneId ? undefined : t;
      const a = visit(t.a), b = visit(t.b);
      return a && b ? { direction: t.direction, a, b } : a ?? b;
    };
    if (this.tree) this.tree = visit(this.tree);
  }
}
