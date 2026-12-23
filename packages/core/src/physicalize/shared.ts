import type { ModelDoc, ModelObject, PhysicalColumn, PhysicalObject } from '@stc/schema';
import { parseRef } from '../ids/refs.js';
import { diag } from '../validate/codes.js';
import type { PhysCtx } from './engine.js';
import { physicalName } from './naming.js';
import { pinMatches, type Connection, type End } from './patterns/bridge.js';
import { columnId } from './patterns/one-to-one.js';
import { rootOf } from './patterns/subtype.js';

/** A relationship or registry link that generated FK columns, with its ends. */
export interface Linked extends Connection {
  bridged: boolean;
  from: End & { object: ModelObject };
  to: End & { object: ModelObject };
}

/** One FK column as first generated: every FK has its own, and columns of the same name are still separate. */
interface Member {
  id: string;
  col: PhysicalColumn;
  /** Position of its FK on the table. */
  fk: number;
  /** Absent for the FK linking a subtype.split kind to its parent. */
  link?: { c: Linked; end: End & { object: ModelObject }; key: End['keys'][number] };
  /** Declared with fkOf, pinned, or a split kind's key: the name is the author's or the root's, so it stays. */
  fixed: boolean;
  /** What the referenced key column traces back to: two columns with the same origin hold the same key. */
  origin: string;
  /** Seeds the column ID. It comes from the origin, so it is the same whichever of the links sharing a column exist. */
  slug: string;
  /** The entity referenced: a split kind's table stands for its root's, since both hold the same row's key. */
  parent: string;
}

/**
 * Decides FK columns that would get the same name on one table (D75), once every FK exists. They become one column when
 * they hold the same key (origin and type) and reference different parents; otherwise each generated one is named from
 * its link. If any two of a group cannot share, no generated one does. Declared and pinned names stay, and two links
 * pinned to one name share it even when they reference the same parent. The FK columns of an object linked to itself
 * are always named from the link: the plain name is that of the row's own key. So are those of a link within one tree
 * of kinds, where the plain name is a key column of the table. Tables without such columns are unchanged.
 */
export function shareOrRename(model: ModelDoc, tables: PhysicalObject[], foreign: ReadonlyMap<string, readonly PhysicalObject[]>, links: ReadonlyMap<string, Linked>, ctx: PhysCtx): void {
  const before = [...tables];
  const at = (ref: string, from: string): { modelId: string; id: string; tables: readonly PhysicalObject[] } => {
    const { modelId, id } = parseRef(ref);
    const m = modelId ?? from;
    return { modelId: m, id, tables: m === model.model.id ? before : (foreign.get(m) ?? []) };
  };
  /** Follows a referenced column to the attribute or surrogate key that first holds its value. */
  const originOf = (tableRef: string, columnRef: string): { origin: string; slug?: string } => {
    let t = at(tableRef, model.model.id);
    let id = parseRef(columnRef).id;
    let slug: string | undefined;
    let open = true;
    const seen: { key: string; slug: string }[] = [];
    for (;;) {
      const table = t.tables.find((x) => x.id === t.id);
      const col = table?.columns.find((x) => x.id === id);
      const key = `${t.modelId}:${col?.realizes ?? id}@${t.id}`;
      const loop = seen.findIndex((s) => s.key === key);
      // A key inherited in a loop has no first holder: its smallest member stands for it, wherever the walk began.
      if (loop >= 0) {
        const least = seen.slice(loop).reduce((a, b) => (b.key < a.key ? b : a));
        return { origin: least.key, slug: least.slug };
      }
      const own = col?.realizes ? col.realizes.slice('att_'.length) : `${t.id.slice('tbl_'.length)}_sk`;
      // A split kind's copy of a surrogate key names its own table in the IDs of the columns that reference it.
      if (open) slug = own;
      open &&= col?.realizes !== undefined;
      seen.push({ key, slug: own });
      const f = col?.role === 'foreignKey' ? table!.foreignKeys?.find((x) => x.columns.includes(id)) : undefined;
      if (!f) return { origin: key, ...(slug !== undefined && { slug }) };
      const next = f.references.columns[f.columns.indexOf(id)]!;
      t = at(f.references.table, t.modelId);
      id = parseRef(next).id;
    }
  };
  const parentOf = (ref: string): string => {
    let t = at(ref, model.model.id);
    for (;;) {
      const table = t.tables.find((x) => x.id === t.id);
      const up = table?.foreignKeys?.find((f) => f.realizes === table.realizes[0]);
      if (!up || table!.generatedBy.pattern !== 'subtype.split') return `${t.modelId}:${t.id}`;
      t = at(up.references.table, t.modelId);
    }
  };

  const primary = new Set(model.objects.flatMap((o) => o.attributes.filter((a) => a.keyRole === 'primary').map((a) => a.id)));
  const reId = new Map<string, Map<string, string>>(); // table ID -> old column ID -> new
  before.forEach((t, ti) => {
    const nth = new Map<string, number>();
    const members = (t.foreignKeys ?? []).flatMap((f, fk): Member[] => {
      const c = links.get(f.realizes);
      const n = nth.get(f.realizes) ?? 0;
      nth.set(f.realizes, n + 1);
      const end = c && (n === 0 ? c.from : c.to);
      return f.columns.map((id, k) => {
        const col = t.columns.find((x) => x.id === id)!;
        const key = end?.keys[k];
        const { origin, slug } = originOf(f.references.table, f.references.columns[k]!);
        return {
          id,
          col,
          fk,
          ...(c && end && key && { link: { c, end, key } }),
          fixed: !c || col.realizes !== undefined || c.pins.some((p) => pinMatches(p, end!, key?.attr)),
          origin,
          slug: slug ?? key?.slug ?? '',
          parent: parentOf(f.references.table),
        };
      });
    });
    const sharable = (a: Member, b: Member): boolean =>
      a.fk !== b.fk && a.origin === b.origin && a.slug === b.slug && a.col.physicalType === b.col.physicalType && ((a.fixed && b.fixed) || a.parent !== b.parent);
    const all = (ms: readonly Member[]): boolean => ms.every((a, i) => ms.slice(i + 1).every((b) => sharable(a, b)));

    const into = new Map<Member, Member>(); // a shared column -> the member whose column stays
    const roles: Member[] = [];
    const groups = new Map<string, Member[]>();
    // A split kind's own key is a member, which the groups below already keep apart from a link within its tree.
    const ownKey = new Set(t.columns.filter((x) => (t.primaryKey?.includes(x.id) || (x.realizes !== undefined && primary.has(x.realizes))) && !members.some((m) => !m.link && m.id === x.id)).map((x) => x.name.toLowerCase()));
    const ownRow = (c: Linked, name: string): boolean =>
      c.from.object === c.to.object || (!c.from.foreign && ownKey.has(name.toLowerCase()) && rootOf(c.from.object, model.objects) === rootOf(c.to.object, model.objects));
    for (const m of members) {
      const c = m.link?.c;
      if (c && !m.fixed && !c.bridged && ownRow(c, m.col.name)) roles.push(m);
      else groups.set(m.col.name.toLowerCase(), [...(groups.get(m.col.name.toLowerCase()) ?? []), m]);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const fixed = group.filter((m) => m.fixed);
      const together = all(group) ? group : fixed;
      if (together !== group) roles.push(...group.filter((m) => !m.fixed));
      // Two attributes stay two columns, and fixed names that cannot share stay a duplicate: both are reported as such.
      if (together.length < 2 || !all(together) || together.filter((m) => m.col.realizes).length > 1) continue;
      const kept = together.find((m) => m.col.realizes) ?? together.find((m) => !m.link) ?? fixed[0] ?? together[0]!;
      for (const m of together) into.set(m, kept);
    }
    if (!into.size && !roles.length && members.every((m) => !m.link || m.slug === m.link.key.slug)) return;

    // Names: from the link, or from what a link table's ends are; a name that is still taken falls back to the link's ID.
    const ns = model.settings.namingStandard;
    const used = new Set(t.columns.filter((x) => !roles.some((m) => m.id === x.id)).map((x) => x.name.toLowerCase()));
    const named = (m: Member, fallback: boolean): string => {
      const { c, end, key } = m.link!;
      const id = c.source.slice(c.source.indexOf('_') + 1);
      const self = c.from.object === c.to.object;
      return physicalName(`${c.bridged ? (self || fallback ? end.end : end.object.name) : fallback ? id : c.name} ${key.col.name}`, ns);
    };
    const first = roles.map((m) => named(m, false));
    const names = new Map(roles.map((m, i) => [m, used.has(first[i]!.toLowerCase()) || first.some((n, j) => j !== i && n.toLowerCase() === first[i]!.toLowerCase()) ? named(m, true) : first[i]!]));

    // IDs again, in FK order: columns that keep their name first, so a column named from its link never moves them.
    const ids = new Map<string, string>();
    const taken = new Set(t.columns.filter((x) => !members.some((m) => m.link && m.id === x.id)).map((x) => x.id));
    const keptOf = (m: Member): Member => into.get(m) ?? m;
    for (const m of members) if (m.link && keptOf(m) === m && !names.has(m)) ids.set(m.id, columnId(t.id, m.slug, taken));
    for (const m of names.keys()) {
      const { c, end } = m.link!;
      ids.set(m.id, columnId(t.id, `${c.bridged ? end.end : c.source.slice(c.source.indexOf('_') + 1)}_${m.slug}`, taken));
    }
    for (const m of members) ids.set(m.id, ids.get(keptOf(m).id) ?? keptOf(m).id);
    const follow = (id: string): string => ids.get(id) ?? id;

    const columns = t.columns.flatMap((x): PhysicalColumn[] => {
      const m = members.find((y) => y.id === x.id);
      if (!m) return [x];
      if (keptOf(m) !== m) return [];
      const name = names.get(m);
      const sharing = members.filter((y) => keptOf(y) === m);
      return [{ ...x, id: follow(x.id), ...(name !== undefined && { name: ctx.name(name, m.link!.c.path, m.link!.c.source) }), nullable: sharing.every((y) => y.col.nullable) }];
    });
    const foreignKeys = t.foreignKeys!.map((f) => ({ ...f, columns: f.columns.map(follow) as [string, ...string[]] }));
    foreignKeys.forEach((f, i) => {
      const twin = foreignKeys.slice(0, i).find((g) => g.references.table === f.references.table && String(g.columns) === String(f.columns) && String(g.references.columns) === String(f.references.columns));
      const c = links.get(f.realizes);
      if (!twin || !c) return;
      const what = f.columns.map((id) => `"${columns.find((x) => x.id === id)!.name}"`).join(', ');
      const which = twin.realizes === f.realizes ? `Both ends of ${f.realizes}` : `${twin.realizes} and ${f.realizes}`;
      ctx.diags.push(diag('NAMING_VIOLATION', c.path, c.source, `${which} use the same foreign key columns (${what}) for the same parent, so they could never point at different rows.`, 'Remove or change the pinned column name on one of them.'));
    });
    const lists = Object.fromEntries((['primaryKey', 'partitionBy', 'clusterBy'] as const).flatMap((k) => (t[k] ? [[k, [...new Set(t[k].map(follow))]]] : [])));
    reId.set(t.id, ids);
    tables[ti] = { ...t, columns, ...lists, foreignKeys };
  });
  if (!reId.size) return;
  tables.forEach((t, i) => {
    if (!t.foreignKeys?.some((f) => reId.has(f.references.table))) return;
    const foreignKeys = t.foreignKeys.map((f) => {
      const ids = reId.get(f.references.table);
      return ids ? { ...f, references: { ...f.references, columns: f.references.columns.map((id) => ids.get(id) ?? id) as [string, ...string[]] } } : f;
    });
    tables[i] = { ...t, foreignKeys };
  });
}
