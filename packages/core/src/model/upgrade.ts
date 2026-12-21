import { diag, type Diagnostic } from '../validate/codes.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Before formatVersion 1.8 an object could list `businessKey` attribute ids; now its key is its keyRole primary
 * attributes (D67). With no primary attributes, the listed ones become primary (an unset `nullable` is pinned to
 * true so the physical layer does not change). The same set as the primary attributes is dropped. Anything else
 * (a different set, or an id that is not one of the object's attributes) is BUSINESS_KEY_CONFLICT: no guessing.
 * Shapes the schema rejects anyway are left for it to report.
 */
export function upgradeBusinessKey(v: unknown): { ok: true; value: unknown } | { ok: false; errors: Diagnostic[] } {
  if (!isObj(v) || !Array.isArray(v.objects) || !v.objects.some((o) => isObj(o) && Object.hasOwn(o, 'businessKey'))) return { ok: true, value: v };
  const errors: Diagnostic[] = [];
  const objects = v.objects.map((o: unknown, i) => {
    if (!isObj(o) || !Object.hasOwn(o, 'businessKey')) return o;
    const { businessKey: bk, ...rest } = o;
    const id = typeof o.id === 'string' ? o.id : null;
    if (!Array.isArray(bk) || !Array.isArray(o.attributes)) return o;
    const attrs = o.attributes as unknown[];
    const attrId = (a: unknown): unknown => (isObj(a) ? a.id : undefined);
    const primary = attrs.filter((a) => isObj(a) && a.keyRole === 'primary').map(attrId);
    const unknown = bk.filter((b) => !attrs.some((a) => attrId(a) === b));
    const same = primary.length === new Set(bk).size && bk.every((b) => primary.includes(b));
    if (unknown.length || (primary.length && bk.length && !same)) {
      const list = (xs: unknown[]): string => xs.map((x) => String(x)).join(', ') || 'none';
      errors.push(
        diag(
          'BUSINESS_KEY_CONFLICT',
          `/objects/${i}/businessKey`,
          id,
          `${id} has businessKey [${list(bk)}] but primary-key attributes [${list(primary)}]; since formatVersion 1.8 the primary-key attributes are the business key (D67), and STC will not guess which one you meant.`,
          `Set Key to primary on exactly the attributes of ${id} you mean as its key, then delete businessKey.`,
        ),
      );
      return o;
    }
    if (primary.length) return rest;
    return { ...rest, attributes: attrs.map((a) => (isObj(a) && bk.includes(a.id) ? { ...a, keyRole: 'primary', nullable: a.nullable ?? true } : a)) };
  });
  return errors.length ? { ok: false, errors } : { ok: true, value: { ...v, objects } };
}

/**
 * Before formatVersion 1.9 history was pattern `scd2`; now it is the named type `history: "scd2"` on pattern `1:1` (D68),
 * and `params.scd2` keeps the column names. Early 1.9 files said `history: true` (now `"scd2"`) or `false` (dropped).
 * A rewritten pre-1.9 file says 1.9, since its content is in 1.9 form.
 */
export function upgradeHistory(v: unknown): unknown {
  const old = (o: unknown): o is Obj & { physicalization: Obj } =>
    isObj(o) && isObj(o.physicalization) && (o.physicalization.pattern === 'scd2' || typeof o.physicalization.history === 'boolean');
  if (!isObj(v) || !Array.isArray(v.objects) || !v.objects.some(old)) return v;
  const objects = v.objects.map((o: unknown) => {
    if (!old(o)) return o;
    const { history, ...p } = o.physicalization;
    if (p.pattern === 'scd2') return { ...o, physicalization: { ...p, pattern: '1:1', history: 'scd2' } };
    return { ...o, physicalization: history === true ? { ...p, history: 'scd2' } : p };
  });
  const minor = typeof v.formatVersion === 'string' ? /^1\.(\d+)$/.exec(v.formatVersion)?.[1] : undefined;
  return { ...v, objects, ...(minor !== undefined && Number(minor) < 9 && { formatVersion: '1.9' }) };
}

/** Every model upgrade, oldest first. */
export function upgradeModel(v: unknown): ReturnType<typeof upgradeBusinessKey> {
  const r = upgradeBusinessKey(v);
  return r.ok ? { ok: true, value: upgradeHistory(r.value) } : r;
}
