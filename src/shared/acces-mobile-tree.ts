// Accès mobile #373: the phone list as a TREE. Pure — the page injects `buildPhoneTree.toString()` and renders what it returns,
// nothing else (no tree logic in the page). ONE self-contained function (no outer reference, no recursion on the depth), like
// `pairingTokenFrom`: the phone runs this exact source.

/** The fields of a projected phone row the tree reads (`MobileWorkspaceRow` satisfies it). */
export interface TreeRow {
  id: string;
  /** The row's parent = its nearest LISTED ancestor (resolved by `projectMobileWorkspaces`); unknown / itself / absent ⇒ a root. */
  parentId?: string;
  status: string;
  unread: boolean;
  /** The repo section a ROOT is filed under. */
  group: string;
}

export interface PhoneTreeNode<R extends TreeRow = TreeRow> {
  row: R;
  /** 0 for a root, +1 per level. */
  depth: number;
  kids: PhoneTreeNode<R>[];
  /** The WHOLE subtree under this node (any depth): the rows a fold shows. */
  agents: number;
  running: number;
  unread: number;
}

export interface PhoneTreeGroup<R extends TreeRow = TreeRow> {
  group: string;
  /** Every row the section shows (roots + all their descendants). */
  count: number;
  roots: PhoneTreeNode<R>[];
}

export interface PhoneTree<R extends TreeRow = TreeRow> {
  /** Repo sections in order of first appearance; a root's section is its own `group`. */
  groups: PhoneTreeGroup<R>[];
}

/** Build the tree from the projected rows (already sorted for display; sibling order = input order).
 *  - parent = `parentId` when that row exists (and is not the row itself); otherwise the row is a root;
 *  - CYCLE-SAFE: every row appears exactly once, whatever the chains — a row no root reaches (it sits in / below a cycle) becomes a
 *    root itself, in input order, its own parent link dropped;
 *  - an en attente row stays at its place: « T'attend » (#1141) lists what waits on top, the tree is where the workspaces are;
 *  - no recursion on the depth: a 20 000-deep chain is fine. */
export function buildPhoneTree<R extends TreeRow>(rows: readonly R[]): PhoneTree<R> {
  var n = rows.length;
  var i: number, k: number, x: number, c: number;
  var first: Record<string, number> = Object.create(null);
  for (i = 0; i < n; i++) if (first[rows[i].id] === undefined) first[rows[i].id] = i;
  // children by parent link, in input order
  var kidsOf: number[][] = [];
  var parentOf: number[] = [];
  for (i = 0; i < n; i++) kidsOf.push([]);
  for (i = 0; i < n; i++) {
    var pid = rows[i].parentId;
    var p = pid === undefined ? undefined : first[pid];
    parentOf.push(p !== undefined && p !== i ? p : -1);
    if (p !== undefined && p !== i) kidsOf[p].push(i);
  }
  // pre-order walk from every natural root; then, for each row still unseen (it sits in or below a cycle), climb its parent links
  // to the first row met twice — a member of the cycle — and make THAT row a root: a tail hanging off a cycle stays hung under its parent
  var seen: boolean[] = [];
  var depth: number[] = [];
  var order: number[] = [];
  var roots: number[] = [];
  function walk(start: number): void {
    roots.push(start);
    depth[start] = 0;
    var stack = [start];
    while (stack.length) {
      var cur = stack.pop() as number;
      if (seen[cur]) continue;
      seen[cur] = true;
      order.push(cur);
      for (var j = kidsOf[cur].length - 1; j >= 0; j--) {
        var kid = kidsOf[cur][j];
        if (!seen[kid]) { depth[kid] = depth[cur] + 1; stack.push(kid); }
      }
    }
  }
  for (i = 0; i < n; i++) if (parentOf[i] < 0) walk(i);
  var climbed: number[] = [];
  for (i = 0; i < n; i++) {
    if (seen[i]) continue;
    x = i;
    while (climbed[x] !== i + 1) { climbed[x] = i + 1; x = parentOf[x]; } // every unseen row has an unseen parent: the climb ends on a cycle
    walk(x);
  }
  roots.sort(function (a, b) { return a - b; });
  // bottom-up (a node comes after its parent in `order`, so the reverse sees children first)
  var nodes: Array<PhoneTreeNode<R> | undefined> = [];
  for (k = order.length - 1; k >= 0; k--) {
    x = order[k];
    var agents = 0, running = 0, unread = 0;
    var kids: PhoneTreeNode<R>[] = [];
    for (var m = 0; m < kidsOf[x].length; m++) {
      c = kidsOf[x][m];
      // undefined for the link a cycle broke: it leads to a row that comes EARLIER in `order` (a walk's start), hence is built LATER here
      var child = nodes[c];
      if (!child) continue;
      kids.push(child);
      agents += 1 + child.agents;
      running += child.running + (child.row.status === 'running' ? 1 : 0);
      unread += child.unread + (child.row.unread ? 1 : 0);
    }
    nodes[x] = { row: rows[x], depth: depth[x], kids: kids, agents: agents, running: running, unread: unread };
  }
  var out: PhoneTree<R> = { groups: [] };
  var byGroup: Record<string, PhoneTreeGroup<R>> = Object.create(null);
  for (i = 0; i < roots.length; i++) {
    var node = nodes[roots[i]] as PhoneTreeNode<R>;
    var g = byGroup[node.row.group];
    if (!g) { g = byGroup[node.row.group] = { group: node.row.group, count: 0, roots: [] }; out.groups.push(g); }
    g.roots.push(node);
    g.count += 1 + node.agents;
  }
  return out;
}
