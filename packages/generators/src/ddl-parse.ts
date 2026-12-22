/** A possibly qualified Unity Catalog name: `catalog.schema.name`, `schema.name` or `name`. */
export interface IrName {
  catalog?: string;
  schema?: string;
  name: string;
}

export interface IrColumn {
  name: string;
  /** As written, e.g. `DECIMAL(18,2)`. */
  type: string;
  notNull: boolean;
  comment?: string;
}

export interface IrKey {
  name?: string;
  columns: string[];
}

export interface IrForeignKey extends IrKey {
  /** `columns` is empty when the DDL names none (the referenced table's primary key). */
  references: IrName & { columns: string[] };
}

/** A CHECK; `column` plus `in`/`min`/`max` are set when it is a conjunction of `col IN (...)`, `col >= x`, `col <= x`; `orNull` when it starts `col IS NULL OR`. */
export interface IrCheck {
  name?: string;
  expr: string;
  column?: string;
  in?: string[];
  min?: number | string;
  max?: number | string;
  orNull?: true;
}

export interface IrTable extends IrName {
  columns: IrColumn[];
  primaryKey?: IrKey;
  foreignKeys: IrForeignKey[];
  checks: IrCheck[];
  partitionBy?: string[];
  clusterBy?: string[];
  comment?: string;
  tableProperties?: { key: string; value: string }[];
}

export interface IrView extends IrName {
  comment?: string;
  query: string;
}

/** One way the import differs from its source. */
export interface ImportReportItem {
  /** `lost`: not carried over; `changed`: carried over differently (renamed, reordered, retyped); `proposed`: derived for review. */
  category: 'lost' | 'changed' | 'proposed';
  table?: string;
  item: string;
  message: string;
}

/** What an import source (DDL text, later Unity Catalog rows) says, before any modelling decision (ARCHITECTURE flow E). */
export interface ImportIR {
  tables: IrTable[];
  views: IrView[];
  unmapped: ImportReportItem[];
}

interface Tok {
  k: 'id' | 'word' | 'str' | 'num' | 'op';
  v: string;
  at: number;
  end: number;
}

const ESC: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', '0': '\0' };
const TOKEN = /[A-Za-z_]\w*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[A-Za-z]*|<=|>=|<>|!=|==|[^]/y;

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const at = i;
    if (/\s/.test(c)) i++;
    else if (src.startsWith('--', i)) i = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i);
    else if (src.startsWith('/*', i)) i = src.indexOf('*/', i + 2) < 0 ? src.length : src.indexOf('*/', i + 2) + 2;
    else if (c === '`' || c === "'" || c === '"') {
      // Backtick identifiers double the quote; string literals use Spark backslash escapes.
      let v = '';
      for (i++; i < src.length; ) {
        const d = src[i]!;
        if (d === c && c === '`' && src[i + 1] === '`') {
          v += '`';
          i += 2;
        } else if (d === c) break;
        else if (d === '\\' && c !== '`' && i + 1 < src.length) {
          v += ESC[src[i + 1]!] ?? src[i + 1];
          i += 2;
        } else {
          v += d;
          i++;
        }
      }
      i = Math.min(i + 1, src.length);
      out.push({ k: c === '`' ? 'id' : 'str', v, at, end: i });
    } else {
      TOKEN.lastIndex = i;
      const v = TOKEN.exec(src)![0];
      i += v.length;
      out.push({ k: /^[A-Za-z_]/.test(v) ? 'word' : /^\d/.test(v) ? 'num' : 'op', v, at, end: i });
    }
  }
  return out;
}

class Unsupported extends Error {}

const isWord = (t: Tok | undefined, w: string): boolean => t?.k === 'word' && t.v.toUpperCase() === w;
const isOp = (t: Tok | undefined, v: string): boolean => t?.k === 'op' && t.v === v;

/** Same table when the names match and every qualifier both sides give matches. */
export function sameTable(a: IrName, b: IrName): boolean {
  return a.name === b.name && (a.schema === undefined || b.schema === undefined || a.schema === b.schema) && (a.catalog === undefined || b.catalog === undefined || a.catalog === b.catalog);
}

/**
 * Pure parser for the Databricks DDL subset STC emits and its usual hand-written variants: CREATE TABLE (columns,
 * types, NOT NULL, COMMENT, PK/FK/CHECK constraints, PARTITIONED BY, CLUSTER BY, TBLPROPERTIES), CREATE VIEW, and
 * ALTER TABLE … ADD CONSTRAINT. Anything else is listed in `unmapped`; it never throws.
 */
export function parseDatabricksDdl(sql: string): ImportIR {
  const ir: ImportIR = { tables: [], views: [], unmapped: [] };
  const toks = tokenize(sql);
  let start = 0;
  for (let j = 0; j <= toks.length; j++) {
    if (j < toks.length && !isOp(toks[j], ';')) continue;
    const st = toks.slice(start, j);
    start = j + 1;
    if (!st.length) continue;
    try {
      statement(sql, st, ir);
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      const text = sql.slice(st[0]!.at, st.at(-1)!.end).split('\n')[0]!;
      ir.unmapped.push({ category: 'lost', item: text.length > 80 ? `${text.slice(0, 77)}...` : text, message: e.message });
    }
  }
  return ir;
}

function statement(src: string, st: Tok[], ir: ImportIR): void {
  let i = 0;
  const text = (a: number, b: number): string => src.slice(st[a]!.at, st[b - 1]!.end);
  const fail = (reason: string): never => {
    throw new Unsupported(`${reason} (near ${st[i] ? `'${st[i]!.v}'` : 'the end of the statement'}).`);
  };
  const kw = (...ws: string[]): boolean => {
    if (!ws.every((w, k) => isWord(st[i + k], w))) return false;
    i += ws.length;
    return true;
  };
  const need = (...ws: string[]): void => void (kw(...ws) || fail(`Expected ${ws.join(' ')}`));
  const op = (v: string): boolean => (isOp(st[i], v) ? (i++, true) : false);
  const needOp = (v: string): void => void (op(v) || fail(`Expected '${v}'`));
  const ident = (): string => {
    const t = st[i];
    if (t?.k !== 'id' && t?.k !== 'word') return fail('Expected a name');
    i++;
    return t.v;
  };
  const qname = (): IrName => {
    const parts = [ident()];
    while (op('.')) parts.push(ident());
    if (parts.length > 3) fail('A name has at most three parts');
    const [name, schema, catalog] = parts.reverse();
    return { ...(catalog !== undefined && { catalog }), ...(schema !== undefined && { schema }), name: name! };
  };
  const str = (): string => {
    const t = st[i];
    if (t?.k !== 'str') return fail('Expected a string literal');
    i++;
    return t.v;
  };
  const idList = (): string[] => {
    needOp('(');
    const xs = [ident()];
    while (op(',')) xs.push(ident());
    needOp(')');
    return xs;
  };
  /** Advances to the next top-level `,` or `)` (or the end), skipping nested parentheses. */
  const skipElement = (): void => {
    for (let d = 0; i < st.length; i++) {
      if (d === 0 && (isOp(st[i], ',') || isOp(st[i], ')'))) return;
      if (isOp(st[i], '(')) d++;
      if (isOp(st[i], ')')) d--;
    }
  };
  const type = (): string => {
    const a = i;
    ident();
    const [open, close] = isOp(st[i], '(') ? ['(', ')'] : isOp(st[i], '<') ? ['<', '>'] : [];
    if (open) {
      for (let d = 0; i < st.length; ) {
        if (isOp(st[i], open)) d++;
        if (isOp(st[i], close!)) d--;
        i++;
        if (d === 0) break;
      }
    }
    return text(a, i);
  };
  const props = (): { key: string; value: string }[] => {
    needOp('(');
    const out: { key: string; value: string }[] = [];
    do {
      let key = st[i]?.k === 'str' ? str() : ident();
      while (op('.')) key += `.${ident()}`;
      op('=');
      const t = st[i];
      if (t?.k !== 'str' && t?.k !== 'num' && t?.k !== 'word') fail('Expected a property value');
      i++;
      out.push({ key, value: t!.v });
    } while (op(','));
    needOp(')');
    return out;
  };
  const isConstraint = (): boolean =>
    isWord(st[i], 'CONSTRAINT') || (isWord(st[i], 'PRIMARY') && isWord(st[i + 1], 'KEY')) || (isWord(st[i], 'FOREIGN') && isWord(st[i + 1], 'KEY')) || (isWord(st[i], 'CHECK') && isOp(st[i + 1], '('));
  const constraint = (t: IrTable): void => {
    const name = kw('CONSTRAINT') ? { name: ident() } : {};
    if (kw('PRIMARY', 'KEY')) t.primaryKey = { ...name, columns: idList() };
    else if (kw('FOREIGN', 'KEY')) {
      const columns = idList();
      need('REFERENCES');
      const ref = qname();
      t.foreignKeys.push({ ...name, columns, references: { ...ref, columns: isOp(st[i], '(') ? idList() : [] } });
    } else if (kw('CHECK')) {
      needOp('(');
      const a = i;
      skipElement();
      if (a === i) fail('Expected a CHECK expression');
      t.checks.push(check(name.name, st.slice(a, i), text(a, i)));
      needOp(')');
    } else fail('Expected PRIMARY KEY, FOREIGN KEY or CHECK');
    skipElement(); // informational options: RELY, NOT ENFORCED, ON DELETE NO ACTION…
  };
  const unmapped = (table: string, a: number, message: string, category: ImportReportItem['category'] = 'lost'): void => void ir.unmapped.push({ category, table, item: text(a, i), message });

  if (kw('ALTER', 'TABLE')) {
    const n = qname();
    need('ADD');
    const t = ir.tables.find((x) => sameTable(x, n));
    if (!t) fail(`No CREATE TABLE for ${n.name} earlier in the file`);
    constraint(t!);
    if (i < st.length) fail('Expected the end of the statement');
    return;
  }
  const ONLY = 'Only CREATE TABLE, CREATE VIEW and ALTER TABLE ADD CONSTRAINT are imported';
  if (!kw('CREATE')) fail(ONLY);
  kw('OR', 'REPLACE');
  if (kw('TABLE') || kw('EXTERNAL', 'TABLE')) {
    kw('IF', 'NOT', 'EXISTS');
    const t: IrTable = { ...qname(), columns: [], foreignKeys: [], checks: [] };
    if (!op('(')) fail('Only CREATE TABLE with a column list is imported');
    do {
      if (isConstraint()) {
        constraint(t);
        continue;
      }
      const c: IrColumn = { name: ident(), type: type(), notNull: false };
      t.columns.push(c);
      while (i < st.length && !isOp(st[i], ',') && !isOp(st[i], ')')) {
        const a = i;
        if (kw('NOT', 'NULL')) c.notNull = true;
        else if (kw('NULL')) continue;
        else if (kw('COMMENT')) c.comment = str();
        else if (kw('PRIMARY', 'KEY')) t.primaryKey = { columns: [c.name] };
        else {
          skipElement();
          unmapped(t.name, a, `Column clause on ${c.name} is not imported.`);
        }
      }
    } while (op(','));
    needOp(')');
    const CLAUSES = ['USING', 'PARTITIONED', 'CLUSTER', 'COMMENT', 'TBLPROPERTIES', 'LOCATION', 'OPTIONS', 'AS'];
    while (i < st.length) {
      const a = i;
      if (kw('USING')) {
        if (ident().toUpperCase() !== 'DELTA') unmapped(t.name, a, 'Only Delta tables are generated.', 'changed');
      } else if (kw('PARTITIONED', 'BY')) t.partitionBy = idList();
      else if (kw('CLUSTER', 'BY')) t.clusterBy = idList();
      else if (kw('COMMENT')) t.comment = str();
      else if (kw('TBLPROPERTIES')) t.tableProperties = props();
      else if (isWord(st[i], 'AS')) {
        i = st.length;
        unmapped(t.name, a, 'The AS query is not imported.');
      } else {
        for (i++; i < st.length && !CLAUSES.some((w) => isWord(st[i], w)); i++);
        unmapped(t.name, a, 'Table clause is not imported.');
      }
    }
    ir.tables.push(t);
    return;
  }
  if (!kw('TEMPORARY')) kw('TEMP');
  kw('MATERIALIZED');
  if (!kw('VIEW')) fail(ONLY);
  kw('IF', 'NOT', 'EXISTS');
  const v: IrView = { ...qname(), query: '' };
  if (isOp(st[i], '(')) {
    i++;
    skipElement();
    needOp(')');
  }
  while (!isWord(st[i], 'AS')) {
    if (kw('COMMENT')) v.comment = str();
    else if (kw('TBLPROPERTIES')) props();
    else fail('Expected AS');
  }
  i++;
  if (i >= st.length) fail('Expected the view query');
  v.query = text(i, st.length);
  ir.views.push(v);
}

/** Interprets a CHECK as `[col IS NULL OR] col IN (...) AND col >= x AND col <= x` on one column, else keeps only `expr`. */
function check(name: string | undefined, toks: Tok[], expr: string): IrCheck {
  const raw: IrCheck = { ...(name !== undefined && { name }), expr };
  const out: IrCheck = { ...raw };
  if (isWord(toks[1], 'IS') && isWord(toks[2], 'NULL') && isWord(toks[3], 'OR')) {
    Object.assign(out, { column: toks[0]!.v, orNull: true });
    toks = isOp(toks[4], '(') && isOp(toks.at(-1), ')') ? toks.slice(5, -1) : toks.slice(4);
  }
  const parts: Tok[][] = [[]];
  let d = 0;
  for (const t of toks) {
    if (isOp(t, '(')) d++;
    if (isOp(t, ')')) d--;
    if (d === 0 && isWord(t, 'AND')) parts.push([]);
    else parts.at(-1)!.push(t);
  }
  const lit = (ts: Tok[]): number | string | undefined => {
    const [a, b] = ts;
    if (ts.length === 1 && a!.k === 'str') return a!.v;
    if (ts.length === 1 && a!.k === 'num' && /^[\d.eE+-]+$/.test(a!.v)) return Number(a!.v);
    if (ts.length === 2 && isOp(a, '-') && b!.k === 'num' && /^[\d.eE+-]+$/.test(b!.v)) return -Number(b!.v);
    return undefined;
  };
  for (const [col, o, ...rest] of parts) {
    if ((col?.k !== 'id' && col?.k !== 'word') || (out.column !== undefined && out.column !== col.v) || !o) return raw;
    out.column = col.v;
    if (isWord(o, 'IN') && out.in === undefined && isOp(rest[0], '(') && isOp(rest.at(-1), ')')) {
      const items = rest.slice(1, -1);
      const codes = items.filter((_, k) => k % 2 === 0);
      if (!codes.length || codes.some((t) => t.k !== 'str') || items.some((t, k) => k % 2 === 1 && !isOp(t, ','))) return raw;
      out.in = codes.map((t) => t.v);
    } else if ((isOp(o, '>=') && out.min === undefined) || (isOp(o, '<=') && out.max === undefined)) {
      const v = lit(rest);
      if (v === undefined) return raw;
      out[o.v === '>=' ? 'min' : 'max'] = v;
    } else return raw;
  }
  return out;
}
