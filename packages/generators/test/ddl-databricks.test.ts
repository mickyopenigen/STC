import { readFileSync } from 'node:fs';
import { createRegistryView, load, modelKind, physicalize, registryKind } from '@stc/core';
import type { ModelDoc } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { ddlDatabricks, type Artifact } from '../src/index.js';

const models = new URL('../../../examples/retail-lending/models/', import.meta.url);
const reg = load(readFileSync(new URL('registry.json', models), 'utf8'), registryKind);
if (!reg.ok) throw new Error(JSON.stringify(reg.errors));
const docs = new Map(
  reg.doc.models.map((m): [string, ModelDoc] => {
    const r = load(readFileSync(new URL(m.path, models), 'utf8'), modelKind);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return [m.id, r.doc];
  }),
);
const view = createRegistryView(reg.doc, docs);
const golden = (dir: string, artifacts: Artifact[]): void => {
  for (const a of artifacts) expectGolden(import.meta.url, `${dir}/${a.path}`, a.content);
};

describe('ddl-databricks create mode', () => {
  it.each([...docs.keys()])('compiles the example model %s to the golden DDL', (id) => {
    const artifacts = ddlDatabricks.compile(docs.get(id)!, view, {});
    expect(artifacts.map((a) => a.path)).toEqual(['deploy.sql', ...docs.get(id)!.physical.map((t) => `tables/${t.id}.sql`)]);
    golden(id, artifacts);
    expect(ddlDatabricks.compile(docs.get(id)!, view, {})).toEqual(artifacts);
  });

  it('emits partitioning, clustering, properties, comments and CHECKs from params and the logical layer', () => {
    const m = structuredClone(docs.get('product')!);
    m.settings.targets = ['databricks'];
    const [account, loan] = [m.objects.find((o) => o.id === 'obj_account')!, m.objects.find((o) => o.id === 'obj_loan')!];
    account.physicalization = { pattern: '1:1', params: { clusterBy: ['att_opened_on'], tableProperties: [{ key: 'delta.enableChangeDataFeed', value: 'true' }] } };
    loan.physicalization = { pattern: '1:1', params: { partitionBy: ['att_product_type'] } };
    loan.description = "A loan's terms; path C:\\loans.";
    const principal = loan.attributes.find((a) => a.id === 'att_principal')!;
    Object.assign(principal, { description: 'Amount lent.', min: 0, max: 5000000 });
    Object.assign(loan.attributes.find((a) => a.id === 'att_maturity_date')!, { min: '2000-01-01' });
    const r = physicalize(m, view);
    expect(r.diagnostics).toEqual([]);
    m.physical = r.physical;
    golden('params', ddlDatabricks.compile(m, view, { catalog: 'lending', schema: 'products', checks: true }));
  });

  it('refuses cross-model references without a registry', () => {
    expect(ddlDatabricks.check!(docs.get('product')!, view, { checks: true })).toEqual([]);
    expect(ddlDatabricks.check!(docs.get('product')!, undefined, {})).toEqual([]);
    expect(ddlDatabricks.check!(docs.get('product')!, undefined, { checks: true }).map((d) => [d.code, d.severity, d.path])).toEqual([
      ['REF_CROSS_UNCHECKED', 'error', '/objects/0/attributes/2/vvlRef'],
      ['REF_CROSS_UNCHECKED', 'error', '/objects/1/attributes/1/vvlRef'],
    ]);
    expect(ddlDatabricks.check!(docs.get('customer')!, undefined, {}).map((d) => d.path)).toEqual(['/physical/3/foreignKeys/1/references/table']);
  });
});
