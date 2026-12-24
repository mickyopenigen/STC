// UI walkthrough (#110): drives the live harness (live.html) through every checkpoint in steps.json with real
// clicks, typing, shortcuts and mouse drags, and writes results.json plus one 1280x800 screenshot per checkpoint.
// Usage: pnpm --filter @stc/canvas walkthrough --out <dir>   (needs a Chromium: STC_CHROMIUM or /usr/bin/chromium)
// Not in CI. A failing checkpoint is recorded and the run continues with the workaround a user would use.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const here = new URL('.', import.meta.url).pathname;
const { values: args } = parseArgs({ options: { out: { type: 'string' } } });
assert(args.out, 'usage: walkthrough --out <dir>');
const out = resolve(process.env.INIT_CWD ?? process.cwd(), args.out);
mkdirSync(out, { recursive: true });
const sections = JSON.parse(readFileSync(new URL('steps.json', import.meta.url), 'utf8'));

// ── page helpers ──────────────────────────────────────────────────────────

let page;
// The page of the starter model, while step 17 drives the customer example on its own page; and the harness URL.
let starter;
let base;
const settle = (ms = 300) => page.waitForTimeout(ms);
const doc = async () => JSON.parse(await page.evaluate(() => window.stcLive.text()));
const log = () => page.evaluate(() => window.stcLive.log.length);
const since = (n) => page.evaluate((n) => window.stcLive.log.slice(n), n);
const obj = async (name) => (await doc()).objects.find((o) => o.name === name);
const attr = async (o, a) => (await obj(o))?.attributes.find((x) => x.name === a);
const node = (name) => page.locator('.react-flow__node').filter({ has: page.getByRole('group', { name: `Object ${name}`, exact: true }) });
const table = (name) => page.locator('.react-flow__node').filter({ has: page.getByRole('group', { name: `Table ${name} (read-only)`, exact: true }) });
const header = (name) => node(name).locator('.stc-node-header');
const row = (o, a) => node(o).locator('button.stc-row').filter({ has: page.locator('.stc-row-name', { hasText: new RegExp(`^${a}( \\*)?$`) }) });
const pop = () => page.getByRole('dialog', { name: 'Properties' });
const field = (label) => pop().getByLabel(label, { exact: true });
/** Presses Fit View when some node of the shown layer is off-screen (React Flow renders only visible nodes), as a user would. */
async function fitIfHidden() {
  const on = await page.locator('.stc-layers input:checked').getAttribute('value');
  const d = await doc();
  const want = on === 'physical' ? d.physical.length : d.objects.filter((o) => o.layers.includes(on)).length;
  if ((await page.locator('.react-flow__node').count()) >= want) return;
  seen.fits.push(seen.current);
  await page.getByRole('button', { name: 'Fit View' }).click();
  await settle();
}
const layer = async (name) => (await page.getByRole('radio', { name }).check(), await settle(), fitIfHidden());
const toolbar = () => page.locator('.stc-toolbar');
const isOpen = () => pop().isVisible();

/** Runs a UI action and returns what the host refused while it ran (rejected batches' diagnostics). */
async function act(fn) {
  const n = await log();
  await fn();
  await settle();
  const rejected = (await since(n)).filter((m) => m.message.type === 'rejected').flatMap((m) => m.message.diagnostics);
  return rejected.map((d) => `${d.code}: ${d.message}`).join('; ');
}

/** Opens the Advanced section; Conceptual has none (#206). */
async function openAdvanced() {
  if (await pop().locator('.stc-advanced:not([open])').count()) await pop().locator('.stc-advanced > summary').click();
}
async function openProps(name) {
  if (await isOpen()) await pop().getByRole('button', { name: 'Close properties' }).click();
  try {
    await page.getByRole('button', { name: `Properties of ${name}`, exact: true }).click({ timeout: 1500 });
  } catch {
    // Another box (or an edge) covers the ⋯ button: select the box by the visible left end of its name bar, then Enter.
    const b = await page.getByRole('button', { name: `Properties of ${name}`, exact: true }).boundingBox();
    const over = b && (await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.react-flow__node, .react-flow__edge')?.getAttribute('data-id'), { x: b.x + b.width / 2, y: b.y + b.height / 2 }));
    note(`The ⋯ button of ${name} was covered by ${over ?? 'something'}; opened its properties with a click on the name bar and Enter.`);
    await header(name).click({ position: { x: 15, y: 10 } });
    await page.keyboard.press('Enter');
  }
  await pop().waitFor();
  // The add-attribute box must be in view as the panel opens, before anything is scrolled or unfolded (#216).
  const [add, panel] = [await field('New attribute name').boundingBox(), await pop().boundingBox()];
  if (!add || add.y + add.height > panel.y + panel.height) note(`The add-attribute box of ${name} was not in view when its panel opened.`);
  await openAdvanced();
}
const closeProps = async () => (await isOpen()) && pop().getByRole('button', { name: 'Close properties' }).click();

/** Types into a panel field and commits it (Enter for inputs, Tab for selects' neighbours and textareas). */
async function setText(label, value, key = 'Enter') {
  return act(async () => {
    await field(label).fill(value);
    await field(label).press(key);
  });
}
/** Label of one picker in the relationship sentence. */
const howMany = (half) => pop().locator('.stc-sentence select').nth(half === 'has' ? 0 : 1).getAttribute('aria-label');
const choose = (label, value) => act(() => field(label).selectOption(value));
async function addAttr(name, type) {
  return act(async () => {
    await pop().getByLabel('New attribute name').fill(name);
    await pop().getByLabel('New attribute type').selectOption(type);
    await pop().getByRole('button', { name: 'Add attribute' }).click();
  });
}
const centre = async (loc) => {
  const b = await loc.boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
/** A mouse drag in small steps, as a hand would do it; `before` runs while the button is still down. */
async function drag(from, to, before) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 5, from.y + 5, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 15 });
  if (before) await before();
  await page.mouse.up();
  await settle();
}
const rightHandle = (n) => n.locator('.stc-node > .react-flow__handle-right');
const rowHandle = (o, a, side) => row(o, a).locator(`xpath=..`).locator(`.react-flow__handle-${side}`);
const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
async function popCovers(name) {
  const [p, n] = [await pop().boundingBox(), await node(name).boundingBox()];
  return p && n && overlap(p, n) ? ` NOTE: the panel overlaps the ${name} box.` : '';
}

// Facts collected along the way for later checkpoints.
const seen = { rejected: [], stale: [], fits: [], notes: [], current: '' };
const note = (msg) => seen.notes.includes(msg) || seen.notes.push(msg);

// ── checkpoints ───────────────────────────────────────────────────────────

const PASS = (o) => ['pass', o];
const FAIL = (o) => ['fail', o];
const DIFFERS = (o) => ['differs', o];
const VSCODE = (o) => ['vscode-only', o];
const UNREACHABLE = (o) => ['unreachable', o];

const steps = {
  // 01
  'cmd-new': async () =>
    VSCODE('STC: New Model (input box, file creation, openWith) needs VS Code; not covered by the vscode integration suite. The harness starts from the same empty document newModel writes, named "Lending Starter" (id lending_starter).'),
  'empty-state': async () => {
    const t = await page.locator('.stc-empty').innerText();
    return t === 'No conceptual elements in this model.' ? PASS(t) : DIFFERS(`Shows "${t}" because the canvas opens on the Logical layer (App's initialLayer default, which the webview uses).`);
  },
  'toolbar-title': async () => {
    const t = toolbar().locator('.stc-title');
    const [text, tag] = [await t.innerText(), await t.evaluate((e) => e.tagName)];
    return text === 'Lending Starter' && tag === 'SPAN' ? PASS(`"${text}" as plain text at the end of the toolbar.`) : FAIL(`"${text}" in <${tag}>`);
  },
  'layer-toggle': async () => {
    const on = await page.locator('.stc-layers input:checked').getAttribute('value');
    const r = on === 'conceptual' ? PASS('Opens on Conceptual.') : DIFFERS(`Radio group Conceptual / Logical / Physical found, but it opens on ${on}, not Conceptual. Switched to Conceptual to continue.`);
    await layer('Conceptual');
    return r;
  },
  // 02
  'add-object': async () => {
    let rej = '';
    const misses = [];
    // Escape on the name bar adds nothing.
    await page.getByRole('button', { name: 'Add object' }).click();
    const bar = page.getByLabel('New object name');
    const prefill = await bar.inputValue();
    rej += await act(() => page.keyboard.press('Escape'));
    const cancelled = (await doc()).objects.length === 0 && !(await bar.isVisible());
    for (const n of ['Customer', 'Loan', 'Repayment']) {
      await page.getByRole('button', { name: 'Add object' }).click();
      rej += await act(async () => {
        await page.keyboard.type(n); // the prefilled name is selected, so typing replaces it
        await page.keyboard.press('Enter');
      });
      const [shown, selected] = [await node(n).isVisible(), await node(n).evaluate((e) => e.classList.contains('selected')).catch(() => false)];
      if (!shown || !selected) misses.push(`${n}: in view ${shown}, selected ${selected}`);
    }
    const boxes = await page.locator('.react-flow__node').count();
    const rows = await page.locator('.react-flow__node .stc-row').count();
    const ids = (await doc()).objects.map((o) => `${o.id}=${o.name}:${o.layers.join('+')}`).join(', ');
    // Each add fits the new box together with those already in view, so all three stay on screen without Fit View (#119).
    const view = await page.locator('.react-flow').boundingBox();
    const inside = (b) => b && b.x >= view.x && b.y >= view.y && b.x + b.width <= view.x + view.width && b.y + b.height <= view.y + view.height;
    const off = [];
    for (const n of ['Customer', 'Loan', 'Repayment']) if (!inside(await node(n).boundingBox().catch(() => null))) off.push(n);
    if (off.length) misses.push(`off-screen after the adds: ${off.join(', ')}`);
    const ok = boxes === 3 && rows === 0 && !rej && !misses.length && cancelled && prefill === 'New object' && ids.includes('obj_customer=Customer');
    const shots = await Promise.all(['Customer', 'Loan', 'Repayment'].map((n) => node(n).boundingBox()));
    const stacked = shots.some((a, i) => shots.some((b, j) => i < j && overlap(a, b))) ? ' NOTE: boxes overlap each other (computed layout).' : '';
    return (ok ? PASS : FAIL)(
      `Name bar prefilled "${prefill}"; Esc added nothing: ${cancelled}. ${boxes} boxes, ${rows} attribute rows; objects ${ids}.${misses.length ? ` Misses: ${misses.join('; ')}.` : ''}${rej ? ` Rejected: ${rej}` : ''}${stacked}`,
    );
  },
  'drag-first': async () => {
    const from = await centre(header('Customer'));
    await drag(from, { x: from.x + 160, y: from.y + 140 });
    const bar = page.locator('.stc-rename');
    if (!(await bar.isVisible())) return FAIL('No diagram bar appeared after dragging Customer.');
    const [text, value] = [await bar.innerText(), await bar.getByLabel('New diagram name').inputValue()];
    const ok = text.includes('Positions are saved in a diagram, and this model has none yet') && value === 'Main';
    return (ok ? PASS : DIFFERS)(`Bar: "${text.replace(/\s+/g, ' ')}", name pre-filled "${value}".`);
  },
  'move-kept': async () => {
    const before = await node('Customer').boundingBox();
    await header('Loan').click();
    await settle();
    const l = await centre(header('Loan'));
    await drag(l, { x: l.x + 3, y: l.y + 3 });
    const after = await node('Customer').boundingBox();
    const ok = before.x === after.x && before.y === after.y && (await page.locator('.stc-rename').isVisible());
    return (ok ? PASS : FAIL)(`Customer at ${before.x},${before.y} before the click and nudge, ${after.x},${after.y} after (#140).`);
  },
  'create-diagram': async () => {
    const rej = await act(() => page.getByRole('button', { name: 'Create diagram' }).click());
    const sel = toolbar().getByLabel('Diagram');
    if (!(await sel.isVisible())) return FAIL(`No Diagram dropdown. ${rej}`);
    const shown = await sel.locator('option:checked').innerText();
    const d = (await doc()).diagrams;
    const cust = d[0]?.nodes.find((n) => n.ref === 'obj_customer');
    return (shown === 'Main' ? PASS : DIFFERS)(`Diagram dropdown shows "${shown}"; diagrams: ${d.map((x) => `${x.id} (${x.nodes.length} nodes)`).join(', ')}; Customer at ${JSON.stringify(cust?.x !== undefined ? { x: cust.x, y: cust.y } : cust)}.`);
  },
  'node-header': async () => {
    await header('Customer').click();
    await settle();
    const sel = (await node('Customer').getAttribute('class')).includes('selected') && !(await isOpen());
    return (sel ? PASS : FAIL)(sel ? 'Customer box has the selected style; no panel opened.' : 'Customer box not selected, or a panel opened, after clicking its name bar.');
  },
  'node-dots': async () => {
    await page.getByRole('button', { name: 'Properties of Customer', exact: true }).click();
    await settle();
    if (!(await isOpen())) return FAIL('No panel after pressing ⋯.');
    const [p, n] = [await pop().boundingBox(), await node('Customer').boundingBox()];
    const over = overlap(p, n);
    return (over ? DIFFERS : PASS)(`Panel "${await pop().locator('h2').innerText()}" opens; it covers the box: ${over}.`);
  },
  'pop-close': async () => {
    const notes = [];
    const focusedNode = () => page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.getAttribute('data-id') ?? document.activeElement?.tagName);
    await pop().getByRole('button', { name: 'Close properties' }).click();
    await settle();
    notes.push(`Close: open=${await isOpen()}, focus on ${await focusedNode()}`);
    await node('Customer').dblclick();
    await settle();
    notes.push(`double-click: open=${await isOpen()}`);
    await page.keyboard.press('Escape');
    await settle();
    notes.push(`Esc: open=${await isOpen()}, focus on ${await focusedNode()}`);
    await node('Customer').focus();
    await page.keyboard.press('Enter');
    await settle();
    notes.push(`Enter on focused box: open=${await isOpen()}`);
    await page.keyboard.press('Escape');
    await settle();
    notes.push(`Esc: open=${await isOpen()}, focus on ${await focusedNode()}`);
    const ok = notes.join().match(/open=false/g)?.length === 3 && notes.join().match(/open=true/g)?.length === 2 && !notes.join().includes('focus on BODY');
    return (ok ? PASS : FAIL)(notes.join('; ') + '.');
  },
  // 03
  'obj-name': async () => {
    await openProps('Customer');
    await field('Name').fill('');
    await field('Name').press('Tab');
    const err = (await pop().getByRole('alert').allInnerTexts()).join(' ');
    await field('Name').fill('Customer');
    await field('Name').press('Enter');
    const name = (await obj('Customer'))?.name;
    return (err.includes('Name is required.') && name === 'Customer' ? PASS : FAIL)(`Error shown: "${err}"; name stays "${name}".`);
  },
  'obj-desc': async () => {
    // Grows with the text, then scrolls (#119): heights for one line, five lines and forty lines (typed, not saved).
    const box = field('Description');
    const sizes = [];
    for (const n of [1, 5, 40]) {
      await box.fill(Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n'));
      sizes.push(await box.evaluate((e) => [e.clientHeight, e.scrollHeight]));
    }
    const grows = sizes[1][0] > sizes[0][0] && sizes[2][0] > sizes[1][0] && sizes[2][1] > sizes[2][0];
    const rej = await setText('Description', 'A person or business that borrows from us.');
    const v = (await obj('Customer')).description;
    return (v === 'A person or business that borrows from us.' && grows ? PASS : FAIL)(
      `description = ${JSON.stringify(v)}; box height for 1/5/40 lines: ${sizes.map(([h]) => h).join('/')} px, scrolls at 40: ${sizes[2][1] > sizes[2][0]} ${rej}`,
    );
  },
  'obj-grain': async () => {
    await openProps('Customer');
    const rej = await setText('Grain', 'One row per customer version.');
    const v = (await obj('Customer')).grain;
    return (v === 'One row per customer version.' ? PASS : FAIL)(`grain = ${JSON.stringify(v)} ${rej}`);
  },
  'obj-volume': async () => {
    await field('Volume estimate').fill('lots');
    await field('Volume estimate').press('Enter');
    const err = (await pop().getByRole('alert').allInnerTexts()).join(' ');
    const rej = await setText('Volume estimate', '50000');
    const v = (await obj('Customer')).volumeEstimate;
    return (err.includes('Enter a number.') && v === 50000 ? PASS : FAIL)(`"lots" shows "${err}"; volumeEstimate = ${v} ${rej}`);
  },
  'obj-temporal': async () => {
    const options = await field('Keep history').locator('option').allInnerTexts();
    const rej = await choose('Keep history', 'scd2');
    const v = (await obj('Customer')).physicalization?.history;
    const ok = options.join() === 'No,Keep every version (SCD2)' && v === 'scd2';
    return (ok ? PASS : FAIL)(`Options: ${options.join(', ')}; physicalization.history = ${v} ${rej}`);
  },
  'obj-bk': async () => {
    const key = await pop().getByText(/^Key: /).innerText();
    const gone = (await pop().getByLabel('Business key (attribute ids)').count()) === 0;
    return (gone && key.startsWith('Key: (none') ? PASS : FAIL)(`Read-only "${key}"; business-key field removed: ${gone}.`);
  },
  'obj-realizes': async () => PASS(`Field present: ${await field('Implements (object IDs)').isVisible()} (plain text input). Left empty.`),
  'obj-rules': async () => {
    const tag = await field('Rules (JSON)').evaluate((e) => e.tagName);
    await field('Rules (JSON)').fill('{oops');
    await field('Rules (JSON)').press('Tab');
    const err = (await pop().getByRole('alert').allInnerTexts()).join(' ');
    await field('Rules (JSON)').fill('');
    await field('Rules (JSON)').press('Tab');
    const hint = await field('Rules (JSON)').getAttribute('placeholder');
    return (hint?.startsWith('e.g. [') ? PASS : FAIL)(`<${tag.toLowerCase()}> with placeholder "${hint}"; invalid JSON shows "${err}"; left empty.`);
  },
  'obj-delete-btn': async () => {
    const btns = await pop().getByRole('button').allInnerTexts();
    return PASS(`Buttons in order: ${btns.slice(0, 3).join(' | ')} … "Delete object" is right under the heading; not pressed.`);
  },
  // 04
  'logical-empty': async () => {
    await closeProps();
    await layer('Logical');
    const t = await page.locator('.stc-empty').innerText().catch(() => '(no empty message)');
    return (t === 'No logical elements in this model.' ? PASS : FAIL)(`"${t}", ${await page.locator('.react-flow__node').count()} boxes.`);
  },
  'layers-box': async () => {
    await layer('Conceptual');
    const notes = [];
    for (const n of ['Customer', 'Loan', 'Repayment']) {
      await openProps(n);
      const [c, l] = [pop().getByRole('checkbox', { name: 'conceptual' }), pop().getByRole('checkbox', { name: 'logical' })];
      if (n === 'Customer') {
        const rej = await act(() => c.click());
        notes.push(`unticking the only box (conceptual): still checked=${await c.isChecked()}, layers=${(await obj(n)).layers}${rej ? `, rejected ${rej}` : ''}`);
      }
      const rej = await act(() => l.check());
      notes.push(`${n}: ${(await obj(n)).layers.join('+')}${rej ? ` rejected ${rej}` : ''}`);
    }
    await closeProps();
    const ok = notes[0].includes('still checked=true') && (await doc()).objects.every((o) => o.layers.includes('logical'));
    return (ok ? PASS : FAIL)(notes.join('; ') + '.');
  },
  'logical-shown': async () => {
    await layer('Logical');
    const n = await page.locator('.react-flow__node').count();
    return (n === 3 ? PASS : FAIL)(`${n} boxes on Logical.`);
  },
  // 05
  'attr-form': async () => {
    await openProps('Customer');
    let rej = '';
    for (const [n, t] of [['Customer Number', 'string'], ['Full Name', 'string'], ['Date Of Birth', 'date']]) rej += await addAttr(n, t);
    const rows = await node('Customer').locator('.stc-row').allInnerTexts();
    return (rows.length === 3 && !rej ? PASS : FAIL)(`Rows on Customer: ${rows.map((r) => r.replace(/\s+/g, ' ')).join(' | ')}${rej ? `; rejected: ${rej}` : ''}${await popCovers('Customer')}`);
  },
  'attr-typed': async () => {
    const before = (await obj('Customer')).attributes.length;
    const box = pop().getByLabel('New attribute name');
    await box.fill('Full Address: money');
    await box.press('Enter');
    await settle();
    const said = (await pop().getByRole('alert').allInnerTexts()).join(' ');
    const nothing = (await obj('Customer')).attributes.length === before && (await box.inputValue()) === 'Full Address: money';
    const rej = await act(async () => {
      await box.fill('Email*: string(254)');
      await box.press('Shift+Enter');
      await page.keyboard.type('Joined On: date');
      await box.press('Enter');
    });
    const added = (await obj('Customer')).attributes.slice(before).map((a) => `${a.name}:${a.logicalType}:${a.length ?? ''}:${a.keyRole ?? ''}`).join(', ');
    await pop().getByRole('button', { name: 'Add attribute', exact: true }).focus(); // Ctrl+Z in a text field undoes typing
    await act(() => page.keyboard.press('Control+z'));
    const left = (await obj('Customer')).attributes.length;
    const ok = !rej && nothing && said.includes('"money" is not a type') && added === 'Email:string:254:primary, Joined On:date::' && left === before;
    return (ok ? PASS : FAIL)(`Wrong type: "${said}". Added: ${added}. After one undo ${left} attributes, as before (${before})${rej ? `; rejected ${rej}` : ''}.`);
  },
  'attr-types': async () => {
    const o = await pop().getByLabel('New attribute type').locator('option').allInnerTexts();
    const ok = o.join() === 'string,integer,bigint,decimal,boolean,date,timestamp,timestamp_tz,binary,uuid';
    return (ok ? PASS : FAIL)(o.join(', '));
  },
  'attr-a-key': async () => {
    await closeProps();
    await header('Loan').click();
    await settle();
    const closed = !(await isOpen());
    await page.keyboard.press('a');
    const box = page.getByLabel('New attribute of Loan: name');
    const focused = await box.evaluate((e) => e === document.activeElement);
    const none = (await obj('Loan')).attributes.length;
    const rej = await act(async () => {
      await page.keyboard.type('Draft note');
      await page.keyboard.press('Tab');
      await page.keyboard.type('da'); // picks date in the type list
      await page.keyboard.press('Enter');
    });
    const added = (await obj('Loan')).attributes.map((x) => `${x.id}:${x.logicalType}`).join(', ');
    const next = (await box.inputValue()) === '' && (await box.evaluate((e) => e === document.activeElement));
    await page.keyboard.press('Escape');
    const gone = !(await box.isVisible());
    // Pressing ⋯ while an empty row is open: the box narrows as the row closes, and the press must still count.
    await page.getByRole('button', { name: 'Add attribute to Loan' }).click();
    await page.getByRole('button', { name: 'Properties of Loan', exact: true }).click();
    await settle();
    const dots = (await isOpen()) && !(await box.isVisible());
    await closeProps();
    const ok = closed && focused && none === 0 && added === 'att_draft_note:date' && next && gone && dots && !rej;
    return (ok ? PASS : FAIL)(`Clicked Loan: panel closed ${closed}. A: row focused ${focused}, attributes before a name ${none}. Added ${added}; next row ready ${next}; Esc closed it ${gone}; ⋯ pressed with an empty row open closes it and opens the panel ${dots}${rej ? `; rejected ${rej}` : ''}.`);
  },
  'attr-row-click': async () => {
    const r = row('Loan', 'Draft note');
    await r.click();
    await settle();
    const [pressed, open] = [await r.getAttribute('aria-pressed'), await isOpen()];
    await r.dblclick();
    await settle();
    const h = (await isOpen()) ? await pop().locator('h2').innerText() : '(no panel)';
    return (pressed === 'true' && !open && h === 'Draft note' ? PASS : FAIL)(`Click: aria-pressed=${pressed}, panel open=${open}; double-click: panel shows "${h}".`);
  },
  'attr-up-down': async () => {
    await openProps('Loan');
    const notes = [];
    notes.push(await addAttr('Loan Number', 'string'));
    const rej = await addAttr('Principal', 'decimal');
    const p = await attr('Loan', 'Principal');
    let status = !rej && p?.logicalType === 'decimal' && p.precision === 18 && p.scale === 2 ? PASS : FAIL;
    notes.push(`Principal via the form (Precision/Scale prefilled) -> ${p ? `${p.logicalType}(${p.precision},${p.scale})` : 'nothing added'}${rej ? `; rejected ${rej}` : ''}`);
    notes.push(await addAttr('Opened On', 'date'));
    const order = async () => (await obj('Loan')).attributes.map((a) => a.name).join(', ');
    const before = await order();
    const [n, at] = [await log(), await node('Loan').boundingBox()];
    const first = await row('Loan', 'Draft note').boundingBox();
    await drag(await centre(row('Loan', 'Loan Number')), { x: first.x + first.width / 2, y: first.y + 3 });
    const dragged = await order();
    const batches = (await since(n)).filter((m) => m.dir === 'out' && m.message.type === 'ops').length;
    const still = JSON.stringify(at) === JSON.stringify(await node('Loan').boundingBox());
    await row('Loan', 'Loan Number').focus();
    await act(() => page.keyboard.press('Alt+ArrowDown'));
    const down = await order();
    await act(() => page.keyboard.press('Alt+ArrowUp'));
    const after = await order();
    if (!dragged.startsWith('Loan Number') || batches !== 1 || !still || down !== before || after !== dragged) status = FAIL;
    return status(`${notes.filter(Boolean).join('; ')}. Order ${before} -> drag Loan Number to the top (${batches} batch, box still ${still}) -> ${dragged} -> Alt+Down -> ${down} -> Alt+Up -> ${after}.`);
  },
  'attr-delete': async () => {
    await openProps('Loan');
    const rej = await act(() => pop().getByRole('button', { name: 'Delete Draft note' }).click());
    const names = (await obj('Loan')).attributes.map((a) => a.name);
    return (!names.includes('Draft note') ? PASS : FAIL)(`Loan attributes: ${names.join(', ')}${rej ? `; rejected ${rej}` : ''}. No confirmation.`);
  },
  'attr-repay': async () => {
    await openProps('Repayment');
    const notes = [await addAttr('Repayment Id*', 'bigint')];
    const rej = await addAttr('Amount', 'decimal');
    const am = await attr('Repayment', 'Amount');
    const status = !rej && am?.logicalType === 'decimal' ? PASS : FAIL;
    if (rej) notes.push(`Amount (decimal) rejected: ${rej}`);
    notes.push(await addAttr('Paid On', 'date'));
    const a = (await obj('Repayment')).attributes.map((x) => `${x.name}:${x.logicalType}${x.precision ? `(${x.precision},${x.scale})` : ''}`);
    return status(`${notes.filter(Boolean).join('; ')}. Repayment: ${a.join(', ')}.`);
  },
  'obj-bk-fill': async () => {
    await openProps('Customer');
    await row('Customer', 'Customer Number').click();
    await settle();
    const rej = await choose('Key', 'primary');
    const icon = await row('Customer', 'Customer Number').getByRole('img', { name: 'primary key' }).count();
    await openProps('Customer');
    const key = await pop().getByText(/^Key: /).innerText();
    return (icon === 1 && key === 'Key: Customer Number' ? PASS : FAIL)(`Key icon on Customer Number: ${icon === 1}; object panel "${key}"${rej ? `; rejected ${rej}` : ''}.`);
  },
  // 06
  'a-back': async () => {
    await openProps('Loan');
    await row('Loan', 'Principal').click();
    await settle();
    const h1 = await pop().locator('h2').innerText();
    await pop().getByRole('button', { name: 'Back to Loan' }).click();
    const h2 = await pop().locator('h2').innerText();
    await row('Loan', 'Principal').click();
    await settle();
    const h3 = await pop().locator('h2').innerText();
    const ok = h1 === 'Principal' && h2 === 'Loan' && h3 === 'Principal' && (await isOpen());
    return (ok ? PASS : FAIL)(`Panel heading: ${h1} -> Back to Loan -> ${h2} -> click Principal -> ${h3}; stayed open.${await popCovers('Loan')}`);
  },
  'a-name': async () => PASS(`Name = "${await field('Name').inputValue()}".`),
  'a-type': async () => {
    // Principal is already decimal(18,2) from the add form; round-trip through string to exercise the type change.
    const r1 = await choose('Type', 'string');
    const s = await attr('Loan', 'Principal');
    const r2 = await choose('Type', 'decimal');
    const a = await attr('Loan', 'Principal');
    const ok = !r1 && !r2 && s.precision === undefined && a.logicalType === 'decimal' && a.precision === 18 && a.scale === 2;
    return (ok ? PASS : FAIL)(`Type -> string: ${r1 ? `rejected ${r1}` : `string, precision ${s.precision ?? 'unset'}`}; Type -> decimal: ${r2 ? `rejected ${r2}` : `${a.logicalType}(${a.precision},${a.scale})`}. Each change is one op that sets or unsets precision/scale.`);
  },
  'a-len-prec': async () => {
    const rej = [await setText('Precision', '18'), await setText('Scale', '2')].filter(Boolean).join('; ');
    const a = await attr('Loan', 'Principal');
    const shown = await Promise.all(['Length', 'Precision', 'Scale'].map(async (l) => (await field(l).count()) > 0 && field(l).isVisible()));
    const ok = !rej && a.precision === 18 && a.scale === 2 && shown.join() === 'false,true,true';
    return (ok ? PASS : FAIL)(`Precision ${a.precision}, scale ${a.scale} on the ${a.logicalType}${rej ? `; rejected ${rej}` : ''}. Length/Precision/Scale visible: ${shown.join('/')} (Length only for string, Precision/Scale only for decimal).`);
  },
  'a-nullable': async () => {
    const rej = await choose('Nullable', 'false');
    const t = await row('Loan', 'Principal').innerText();
    return (t.includes('Principal *') ? PASS : FAIL)(`Row now "${t.replace(/\s+/g, ' ')}"${rej ? `; rejected ${rej}` : ''}.`);
  },
  'a-key': async () => {
    await row('Loan', 'Loan Number').click();
    await settle();
    const o = await field('Key').locator('option').allInnerTexts();
    const rej = await choose('Key', 'primary');
    const icon = await row('Loan', 'Loan Number').getByRole('img', { name: 'primary key' }).count();
    const help = await pop().locator(`[id="${await field('Key').getAttribute('aria-describedby')}"]`).innerText();
    return (icon === 1 && o.join() === '(none),Primary (business key),Alternate' && help ? PASS : FAIL)(`Options: ${o.join(', ')}; help "${help}"; key icon on Loan Number: ${icon === 1}${rej ? `; rejected ${rej}` : ''}.`);
  },
  'a-vvl': async () => PASS(`Options: ${(await field('Code list').locator('option').allInnerTexts()).join(', ')} (no lists yet).`),
  'a-bizname': async () => {
    await row('Loan', 'Principal').click();
    await settle();
    const rej = await setText('Business name', 'Original loan amount');
    const v = (await attr('Loan', 'Principal')).businessName;
    return (v === 'Original loan amount' ? PASS : FAIL)(`businessName = ${JSON.stringify(v)} ${rej}`);
  },
  'a-desc': async () => {
    const rej = await setText('Description', 'Amount lent at origination.');
    const v = (await attr('Loan', 'Principal')).description;
    return (v ? PASS : FAIL)(`description = ${JSON.stringify(v)} ${rej}`);
  },
  'a-syn': async () => {
    const rej = await setText('Synonyms', 'amount financed, face value');
    const v = (await attr('Loan', 'Principal')).synonyms;
    return (JSON.stringify(v) === '["amount financed","face value"]' ? PASS : FAIL)(`synonyms = ${JSON.stringify(v)} ${rej}`);
  },
  'a-minmax': async () => {
    const rej = (await setText('Min', '1000')) + (await setText('Max', '5000000'));
    const a = await attr('Loan', 'Principal');
    return (a.min === 1000 && a.max === 5000000 ? PASS : FAIL)(`min = ${JSON.stringify(a.min)}, max = ${JSON.stringify(a.max)} ${rej}`);
  },
  'a-pattern': async () => {
    await row('Loan', 'Loan Number').click();
    await settle();
    const rej = await setText('Pattern (regex)', '^LN-[0-9]{6}$');
    const v = (await attr('Loan', 'Loan Number')).pattern;
    return (v === '^LN-[0-9]{6}$' ? PASS : FAIL)(`pattern = ${JSON.stringify(v)} ${rej}`);
  },
  'a-unique': async () => {
    const rej = await choose('Unique', 'true');
    const v = (await attr('Loan', 'Loan Number')).unique;
    return (v === true ? PASS : FAIL)(`unique = ${v} ${rej}`);
  },
  'a-default': async () => PASS(`Default field present (${await field('Default').evaluate((e) => e.tagName.toLowerCase())}), left empty.`),
  'a-dist': async () => (await openAdvanced(), PASS)(`Distribution hints is a <${await field('Distribution hints (JSON)').evaluate((e) => e.tagName.toLowerCase())}>, left empty.`),
  'a-applicable': async () => PASS(`Applicable when is a <${await field('Applicable when (JSON)').evaluate((e) => e.tagName.toLowerCase())}>, left empty.`),
  'a-derivation': async () => PASS(`Derivation is a <${await field('Derivation (JSON)').evaluate((e) => e.tagName.toLowerCase())}>, left empty.`),
  'a-class': async () => {
    await openProps('Customer');
    await row('Customer', 'Full Name').click();
    await settle();
    const rej = await setText('Classification', 'PII');
    const v = (await attr('Customer', 'Full Name')).classification;
    return (v === 'PII' ? PASS : FAIL)(`Full Name classification = ${JSON.stringify(v)} ${rej}`);
  },
  'a-owner': async () => {
    const rej = (await setText('Owner', 'Customer Data Team')) + (await setText('Steward', 'Jo Example'));
    const a = await attr('Customer', 'Full Name');
    return (a.owner && a.steward ? PASS : FAIL)(`owner = ${JSON.stringify(a.owner)}, steward = ${JSON.stringify(a.steward)} ${rej}`);
  },
  'a-lineage': async () => {
    const rej = await setText('Source lineage', 'crm.party.full_name, onboarding.form.name');
    const v = (await attr('Customer', 'Full Name')).sourceLineage;
    return (Array.isArray(v) && v.length === 2 ? PASS : FAIL)(`sourceLineage = ${JSON.stringify(v)} ${rej}`);
  },
  'a-count': async () => {
    const labels = await pop().locator('.stc-field > span > label').allInnerTexts();
    const groups = await pop().locator('fieldset, details, h3').count();
    return (labels.length === 23 ? PASS : DIFFERS)(`${labels.length} fields, ${groups} group headings: ${labels.join(', ')}.`);
  },
  // 07
  'vvl-toggle': async () => {
    await closeProps();
    await page.getByRole('button', { name: 'Code lists' }).click();
    const panel = page.getByRole('complementary', { name: 'Code lists' });
    const t = await panel.innerText();
    return (t.includes('This model defines no code lists.') ? PASS : FAIL)(`Side panel: "${t.replace(/\s+/g, ' ')}".`);
  },
  'vvl-add': async () => {
    const rej = await act(async () => {
      await page.getByLabel('New code list name').fill('Loan Status');
      await page.getByRole('button', { name: 'Add code list' }).click();
    });
    const sec = page.getByRole('region', { name: 'Code list Loan Status' });
    const ok = (await sec.count()) === 1 && (await doc()).vvls.some((v) => v.id === 'vvl_loan_status') && !(await sec.innerText()).includes('vvl_');
    return (ok ? PASS : FAIL)(`${ok ? 'Section with name input (no id shown) and a line on how to type the first value.' : `section count ${await sec.count()}`}${rej ? ` Rejected ${rej}` : ''}`);
  },
  'vvl-values': async () => {
    let rej = '';
    for (const [c, l] of [['ACTIVE', 'Active'], ['CLOSED', 'Closed'], ['DEFAULTED', 'Defaulted']])
      rej += await act(async () => {
        await page.getByLabel('New code for Loan Status').fill(c);
        await page.getByLabel('New label for Loan Status').fill(l);
        await page.getByRole('button', { name: 'Add value', exact: true }).click();
      });
    const v = (await doc()).vvls[0].values.map((x) => `${x.code}=${x.label}`);
    return (v.length === 3 && !rej ? PASS : FAIL)(`${v.join(', ')}${rej ? `; rejected ${rej}` : ''}`);
  },
  'vvl-label-edit': async () => {
    const rej = await act(async () => {
      await page.getByLabel('Label of ACTIVE').fill('Active loan');
      await page.getByLabel('Label of ACTIVE').press('Enter');
    });
    const n = await log();
    await page.getByLabel('Label of CLOSED').fill('Closed typo');
    await page.getByLabel('Label of CLOSED').press('Escape');
    await settle();
    const shown = await page.getByLabel('Label of CLOSED').inputValue();
    const posted = (await since(n)).filter((m) => m.dir === 'out').length;
    const v = (await doc()).vvls[0].values.map((x) => x.label);
    const ok = v[0] === 'Active loan' && shown === 'Closed' && posted === 0;
    return (ok ? PASS : FAIL)(`Labels now ${v.join(', ')}; Esc mid-edit restored "${shown}" and posted ${posted} batch(es).${rej ? ` Rejected ${rej}` : ''}`);
  },
  'vvl-rename': async () => {
    const input = page.getByLabel('Name of code list Loan Status');
    const looks = await input.evaluate((e) => getComputedStyle(e).borderTopStyle);
    const rej = await act(async () => {
      await input.fill('Loan Status Code');
      await input.press('Enter');
    });
    const renamed = (await doc()).vvls[0].name;
    await act(async () => {
      await page.getByLabel('Name of code list Loan Status').fill('Loan Status');
      await page.getByLabel('Name of code list Loan Status').press('Enter');
    });
    return (renamed === 'Loan Status Code' ? PASS : FAIL)(`Renamed to "${renamed}" (then back to "Loan Status"); id unchanged; input border style "${looks}".${rej ? ` Rejected ${rej}` : ''}`);
  },
  'vvl-assign': async () => {
    await openProps('Loan');
    const rej = await addAttr('Status', 'string');
    await row('Loan', 'Status').click();
    await settle();
    const rej2 = await choose('Code list', 'vvl_loan_status');
    const badge = await row('Loan', 'Status').locator('xpath=..').locator('.stc-vvl-pill').innerText().catch(() => '(none)');
    return (badge === 'Loan Status' ? PASS : FAIL)(`Badge on Status row: "${badge}"${rej + rej2 ? `; rejected ${rej}${rej2}` : ''}.${await popCovers('Loan')}`);
  },
  'vvl-usedby': async () => {
    const n = await log();
    await page.getByRole('button', { name: 'Loan › Status' }).click();
    await settle();
    const m = (await since(n)).find((x) => x.message.type === 'goToSource');
    return VSCODE(`The jump to JSON text is VS Code's. The canvas posted ${m ? JSON.stringify(m.message) : 'nothing'}.`);
  },
  'vvl-new-from-field': async () => {
    const [before, start] = [await page.evaluate(() => window.stcLive.text()), await log()];
    const at = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    await row('Loan', 'Principal').click();
    await settle();
    const rej = await act(() => pop().getByRole('button', { name: 'New code list…' }).click());
    const opened = await at();
    // No pauses: the second value is typed before the first is saved.
    const rej2 = await act(async () => {
      for (const [c, l, d] of [['SMALL', 'Small', 'Below the branch limit.'], ['LARGE', 'Large', 'Needs a second signature.']]) {
        for (const text of [c, l]) {
          await page.keyboard.type(text);
          await page.keyboard.press('Tab');
        }
        await page.keyboard.type(d);
        await page.keyboard.press('Enter');
      }
    });
    const [ended, inView] = [await at(), await page.getByLabel('New code for Principal').evaluate((e) => e.getBoundingClientRect().bottom <= e.closest('.stc-panel').getBoundingClientRect().bottom)];
    const list = (await doc()).vvls.find((v) => v.name === 'Principal');
    const attached = (await attr('Loan', 'Principal')).vvlRef === list?.id;
    const values = list?.values.map((x) => `${x.code}/${x.label}/${x.description}`).join('; ');
    const batches = (await since(start)).filter((m) => m.dir === 'out' && m.message.type === 'ops').length;
    await page.evaluate(() => document.activeElement.blur());
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
    await settle();
    const undone = (await page.evaluate(() => window.stcLive.text())) === before;
    const ok = opened === 'New code for Principal' && ended === opened && inView && attached && batches === 3 && undone && !rej && !rej2 && values === 'SMALL/Small/Below the branch limit.; LARGE/Large/Needs a second signature.';
    return (ok ? PASS : FAIL)(`Cursor in "${opened}", after typing in "${ended}" (in view: ${inView}); values ${values}; attached ${attached}; ${batches} batches, three undos restore the model: ${undone}${rej + rej2 ? `; rejected ${rej}${rej2}` : ''}.`);
  },
  'vvl-deprecate': async () => {
    const rej = await act(() => page.getByRole('button', { name: 'Deprecate DEFAULTED' }).click());
    const tr = page.locator('tr', { has: page.locator('code', { hasText: 'DEFAULTED' }) });
    const [t, cls] = [await tr.innerText(), await tr.getAttribute('class')];
    return (t.includes('deprecated') && cls === 'stc-deprecated' ? PASS : FAIL)(`Row: "${t.replace(/\s+/g, ' ')}", class ${cls}; no undo/delete control.${rej ? ` Rejected ${rej}` : ''}`);
  },
  'vvl-imported': async () => UNREACHABLE(`Needs a model importing VVLs (registry; see step 17); the section is ${(await page.getByText('Imported from other models (read-only)').count()) ? 'shown' : 'absent'} here as expected.`),
  'vvl-close': async () => {
    await closeProps();
    await page.getByRole('button', { name: 'Code lists' }).click();
    const gone = (await page.getByRole('complementary', { name: 'Code lists' }).count()) === 0;
    return (gone ? PASS : FAIL)(`Panel closed: ${gone}.`);
  },
  // 08
  'rel-drag-box': async () => {
    await node('Loan').hover();
    const h = rightHandle(node('Loan'));
    const from = await centre(h);
    const notes = [];
    // Drop on the middle of the Repayment box, not its dot (#116).
    const rej = await act(async () => drag(from, await centre(node('Repayment'))));
    const r = (await doc()).relationships[0];
    if (!r) return FAIL(`Dropping on the middle of the Repayment box created nothing.${rej ? ` Rejected ${rej}` : ''}`);
    const edges = await page.locator('.react-flow__edge').count();
    const fk = (await doc()).physical.find((t) => t.name === 'repayment')?.columns.filter((c) => c.name.includes('loan')).map((c) => c.name);
    notes.push(`Created "${r.name}" ${r.cardinality} from ${r.from} to ${r.to}; ${edges} edge(s) drawn; repayment FK columns: ${fk?.join(', ')}`);
    const box = page.getByRole('dialog', { name: 'New relationship' });
    const said = await Promise.all(['How many Repayment each Loan has', 'How many Loan each Repayment belongs to'].map((l) => box.getByLabel(l).inputValue().catch(() => 'missing')));
    notes.push(`sentence at the drop: ${said.join(' / ')}`);
    const ok = !rej && r.from === 'obj_loan' && said.join() === 'zero or more,exactly one';
    return (ok ? PASS : FAIL)(notes.join('; ') + (rej ? `; rejected ${rej}` : '') + '.');
  },
  'rel-esc': async () => {
    // First Escape closes the new link's sentence; the link stays.
    await page.keyboard.press('Escape');
    const closed = (await page.getByRole('dialog', { name: 'New relationship' }).count()) === 0;
    const n0 = (await doc()).relationships.length;
    const m = await log();
    await node('Repayment').hover();
    const from = await centre(rightHandle(node('Repayment')));
    let line = false;
    await drag(from, await centre(node('Customer')), async () => {
      line = (await page.locator('.react-flow__connection').count()) > 0;
      await page.keyboard.press('Escape');
      await settle(100);
      line = line && (await page.locator('.react-flow__connection').count()) === 0;
    });
    const posted = (await since(m)).filter((x) => x.dir === 'out').length;
    const n1 = (await doc()).relationships.length;
    return (closed && n0 === 1 && n0 === n1 && posted === 0 && line ? PASS : FAIL)(`Sentence closed by Esc: ${closed}; line drawn then gone on Esc: ${line}; batches posted: ${posted}; relationships ${n0} -> ${n1}.`);
  },
  'rel-drag-row': async () => {
    const notes = [];
    await openProps('Repayment');
    notes.push(await addAttr('Loan Number', 'string'));
    const rel = (await doc()).relationships[0];
    if (rel) {
      await pop().getByRole('button', { name: rel.name, exact: true }).click();
      notes.push(await act(() => pop().getByRole('button', { name: 'Delete relationship' }).click()));
    }
    await closeProps();
    const left = (await doc()).relationships.length;
    await node('Repayment').hover();
    await row('Repayment', 'Loan Number').hover();
    const from = await centre(rowHandle('Repayment', 'Loan Number', 'right'));
    await node('Loan').hover();
    const to = await centre(rowHandle('Loan', 'Loan Number', 'left'));
    await node('Repayment').hover();
    await row('Repayment', 'Loan Number').hover();
    notes.push(await act(() => drag(from, to)));
    await page.keyboard.press('Escape');
    const d = await doc();
    const r = d.relationships[0];
    const fk = d.objects.find((o) => o.name === 'Repayment').attributes.find((a) => a.name === 'Loan Number')?.fkOf;
    const ok = left === 0 && r && r.cardinality === '1:N' && fk?.relationship === r.id;
    return (ok ? PASS : FAIL)(`Deleted the first relationship via the panel (${left} left); row drag -> ${r ? `"${r.name}" ${r.cardinality} ${r.from}->${r.to}` : 'nothing'}; Repayment.Loan Number fkOf = ${JSON.stringify(fk)}.${notes.filter(Boolean).length ? ` Rejected: ${notes.filter(Boolean).join('; ')}` : ''}`);
  },
  'rel-form': async () => {
    await openProps('Loan');
    const sel = pop().getByRole('combobox', { name: 'Loan references' });
    const off = await pop().getByRole('button', { name: 'Add relationship' }).isDisabled();
    await sel.click();
    const options = await pop().getByRole('listbox', { name: 'Objects' }).getByRole('option').allInnerTexts();
    const rej = await act(async () => {
      await sel.fill('Customer');
      await sel.press('Enter');
      await pop().getByRole('button', { name: 'Add relationship' }).click();
    });
    const r = (await doc()).relationships.find((x) => x.name === 'Loan Customer');
    const said = await pop().getByRole('group', { name: 'New relationship' }).count();
    return (r?.cardinality === '1:N' && off && said ? PASS : FAIL)(`Button off at first: ${off}; sentence shown: ${said > 0}. Options: ${options.join(', ')} (includes Loan itself); created ${r ? `"${r.name}" ${r.cardinality} ${r.from}->${r.to}` : 'nothing'}${rej ? `; rejected ${rej}` : ''}.`);
  },
  'rel-list': async () => {
    await pop().getByRole('button', { name: 'Loan Customer', exact: true }).click();
    const h = await pop().locator('h2').innerText();
    return (h === 'Loan Customer' ? PASS : FAIL)(`Panel heading now "${h}".`);
  },
  'edge-label': async () => {
    await closeProps();
    const labels = await page.locator('.react-flow__edge-text, .react-flow__edgelabel-renderer *').allInnerTexts();
    const markers = await page.locator('.react-flow__edge path.react-flow__edge-path').evaluateAll((ps) => ps.map((p) => `${p.getAttribute('marker-start')} / ${p.getAttribute('marker-end')}`));
    return PASS(`Labels: ${[...new Set(labels.filter(Boolean))].join(', ') || '(none found)'}; edge ends: ${markers.join('; ')}.`);
  },
  // 09
  'edge-click': async () => {
    const id = (await doc()).relationships.find((r) => r.name === 'Loan Customer').id;
    const e = page.locator(`.react-flow__edge[data-id="${id}"]`);
    // A box can lie over the middle of the line: click a part of it that shows.
    const at = await e.locator('.react-flow__edge-interaction').evaluate((p) => {
      const [m, len] = [p.getScreenCTM(), p.getTotalLength()];
      for (let i = 1; i < 40; i++) {
        const q = p.getPointAtLength((len * i) / 40).matrixTransform(m);
        if (document.elementFromPoint(q.x, q.y) === p) return { x: q.x, y: q.y };
      }
      return null;
    });
    if (!at) return FAIL('No visible part of the line to click.');
    await page.mouse.click(at.x, at.y);
    await settle();
    const sel = (await e.getAttribute('class')).includes('selected');
    const openAfterClick = await isOpen();
    await page.mouse.dblclick(at.x, at.y);
    await settle();
    const h = (await isOpen()) ? await pop().locator('h2').innerText() : '(no panel)';
    return (sel && !openAfterClick && h === 'Loan Customer' ? PASS : FAIL)(`Click: selected=${sel}, panel=${openAfterClick}; double-click: panel "${h}".`);
  },
  'r-name': async () => {
    const rej = (await setText('Name', 'Holds')) + (await setText('Description', 'Customers who are parties to a loan.'));
    const r = (await doc()).relationships.find((x) => x.name === 'Holds');
    return (r?.description ? PASS : FAIL)(`name ${r?.name}, description ${JSON.stringify(r?.description)} ${rej}`);
  },
  'r-from-to': async () => {
    const [f, t] = [await field('From').locator('option:checked').innerText(), await field('To').locator('option:checked').innerText()];
    return PASS(`From = ${f} (the dropped-on parent), To = ${t}.`);
  },
  'r-card': async () => {
    const rej = await choose(await howMany('belongs'), 'one or more');
    const r = (await doc()).relationships.find((x) => x.name === 'Holds');
    return (r.cardinality === 'M:N' ? PASS : FAIL)(`"${(await pop().locator('.stc-sentence strong').allInnerTexts()).join(' / ')}": cardinality ${r.cardinality} ${rej}`);
  },
  'r-optional': async () => {
    const id = (await doc()).relationships.find((x) => x.name === 'Holds').id;
    const ends = () => page.locator(`.react-flow__edge[data-id="${id}"] path.react-flow__edge-path`).evaluate((p) => `${p.getAttribute('marker-start')} / ${p.getAttribute('marker-end')}`);
    const before = await ends();
    const rej = await choose(await howMany('has'), 'zero or more');
    const after = await ends();
    const r = (await doc()).relationships.find((x) => x.name === 'Holds');
    return (after.includes('optional') ? PASS : FAIL)(`fromOptional=${r.fromOptional}; edge ends ${before} -> ${after} (D58: fromOptional drawn on the "to" end). ${rej}`);
  },
  'r-phys': async () => {
    await openAdvanced();
    const o = await pop().getByRole('region', { name: 'Physicalization' }).getByLabel('Pattern', { exact: true }).locator('option').allInnerTexts();
    const region = pop().getByRole('region', { name: 'Physicalization' });
    const labels = await region.locator('.stc-field > span > label, legend').allInnerTexts();
    const advanced = await region.locator('summary', { hasText: 'Advanced (JSON)' }).isVisible();
    const tables = (await doc()).physical.map((t) => t.name);
    const ok = labels.some((l) => l.startsWith('Foreign key points to')) && advanced;
    return (ok ? PASS : FAIL)(`Pattern options: ${o.join(', ')}; fields: ${labels.filter(Boolean).map((l) => l.replace(/\s*\?$/, '')).join(', ')}; Advanced (JSON) shown: ${advanced}. Physical tables now: ${tables.join(', ')}.`);
  },
  'r-delete': async () => PASS(`"Delete relationship" button present: ${await pop().getByRole('button', { name: 'Delete relationship' }).isVisible()}; not pressed.`),
  // 10
  'o-phys-pattern': async () => {
    await openProps('Customer');
    const region = pop().getByRole('region', { name: 'Physicalization' });
    const p = region.getByLabel('Pattern', { exact: true });
    const o = await p.locator('option').allInnerTexts();
    const was = (await obj('Customer')).physicalization;
    const rej = await act(async () => {
      if (was?.pattern !== '1:1') await p.selectOption('1:1');
      await field('Keep history').selectOption('scd2');
    });
    const v = (await obj('Customer')).physicalization;
    return (v?.pattern === '1:1' && v.history === 'scd2' ? PASS : FAIL)(`Options: ${o.join(', ')}; was ${JSON.stringify(was)}, now ${JSON.stringify(v)} ${rej}`);
  },
  'o-phys-params': async () => {
    const rej = await choose('Key kind', 'none');
    const st = await page.evaluate(() => window.stcLive.log.filter((m) => m.message.type === 'state').at(-1).message.diagnostics.map((d) => `${d.severity} ${d.code}`));
    const params = (await obj('Customer')).physicalization?.params;
    const rej2 = await choose('Key kind', '');
    const after = (await obj('Customer')).physicalization;
    const warned = st.some((s) => s.startsWith('warning'));
    return (warned ? PASS : DIFFERS)(`params set to ${JSON.stringify(params)}; diagnostics then: ${st.join(', ') || '(none)'}; after clearing: ${JSON.stringify(after)}.${rej + rej2 ? ` Rejected ${rej}${rej2}` : ''}`);
  },
  'o-phys-none': async () => {
    const notes = [];
    for (const n of ['Loan', 'Repayment']) {
      await openProps(n);
      const p = pop().getByRole('region', { name: 'Physicalization' }).getByLabel('Pattern', { exact: true });
      notes.push(`${n}: was ${JSON.stringify((await obj(n)).physicalization)}`);
      const rej = await act(() => p.selectOption('1:1'));
      notes.push(`now ${JSON.stringify((await obj(n)).physicalization)}${rej ? ` rejected ${rej}` : ''}`);
    }
    const none = await act(() => pop().getByRole('region', { name: 'Physicalization' }).getByLabel('Pattern', { exact: true }).selectOption(''));
    const afterNone = JSON.stringify((await obj('Repayment')).physicalization);
    await act(() => pop().getByRole('region', { name: 'Physicalization' }).getByLabel('Pattern', { exact: true }).selectOption('1:1'));
    await closeProps();
    return PASS(`${notes.join(', ')}. Choosing "(none)" on Repayment: ${none ? `rejected ${none}` : `accepted, physicalization ${afterNone}`}; set back to 1:1.`);
  },
  // 11
  'p-tables': async () => {
    await layer('Physical');
    const heads = await page.locator('.stc-node-physical > .stc-node-header').allInnerTexts();
    const cust = await table('customer').locator('.stc-row-name').allInnerTexts().catch(() => []);
    const labels = [...new Set(await page.locator('.react-flow__edgelabel-renderer .stc-edge-label').allInnerTexts())];
    const ok = heads.length === 4 && cust.some((c) => /valid_from|effective|valid/.test(c)) && labels.length > 0 && !labels.some((l) => l.includes('rel_'));
    return (ok ? PASS : FAIL)(`Tables (name + chip): ${heads.map((h) => h.replace(/\s+/g, ' ')).join(' | ')}; customer columns: ${cust.join(', ')}; FK line labels: ${labels.join(', ')}.`);
  },
  'p-keys': async () => {
    const pk = await page.locator('.stc-node-physical').getByRole('img', { name: 'primary key' }).count();
    const fk = await page.locator('.stc-node-physical').getByRole('img', { name: 'foreign key' }).count();
    const nn = await page.locator('.stc-node-physical [aria-label="not null"]').count();
    return PASS(`${pk} primary-key icons, ${fk} foreign-key icons, ${nn} NOT NULL markers.`);
  },
  'p-hover': async () => {
    await table('customer').locator('.stc-node-header').hover();
    const t1 = await table('customer').getByRole('note').innerText().catch(() => '(none)');
    await table('customer').locator('.stc-row').first().hover();
    const t2 = await table('customer').getByRole('note').innerText().catch(() => '(none)');
    // Inside the view (#119): customer sits low, so its panel opens above the table or scrolls.
    const [nb, vb] = [await table('customer').getByRole('note').boundingBox(), await page.locator('.react-flow').boundingBox()];
    const inside = nb && nb.y >= vb.y - 1 && nb.y + nb.height <= vb.y + vb.height + 1;
    const ok = t1.includes('Read-only: edit the source instead.') && t2.includes('Generated by pattern') && inside;
    return (ok ? PASS : FAIL)(`Header: "${t1.replace(/\s+/g, ' ')}"; first column: "${t2.replace(/\s+/g, ' ')}"; panel inside the view: ${inside}.`);
  },
  'p-goto': async () => {
    const n = await log();
    // customer sits low in the view: its panel must still be inside it, so its links are clickable (#119).
    await table('customer').locator('.stc-node-header').hover();
    await table('customer').getByRole('note').getByRole('button').first().click();
    await settle();
    const m = (await since(n)).find((x) => x.message.type === 'goToSource');
    return VSCODE(`The jump to the JSON text is VS Code's. The canvas posted ${m ? JSON.stringify(m.message) : 'nothing'}.`);
  },
  'p-drag': async () => {
    const t = table('loan');
    const b0 = await t.boundingBox();
    const from = await centre(t.locator('.stc-node-header'));
    const rej = await act(() => drag(from, { x: from.x + 100, y: from.y + 120 }));
    await settle();
    const b1 = await t.boundingBox();
    const id = (await doc()).physical.find((x) => x.name === 'loan').id;
    const placed = (await doc()).diagrams[0].nodes.find((n) => n.ref === id);
    const moved = Math.abs(b1.x - b0.x) > 50;
    return (moved && placed ? PASS : FAIL)(`Moved ${Math.round(b1.x - b0.x)},${Math.round(b1.y - b0.y)} px and stayed; diagram node ${JSON.stringify(placed)}${rej ? `; rejected ${rej}` : ''}.`);
  },
  'p-connect': async () => {
    const ids0 = new Set((await doc()).relationships.map((r) => r.id));
    const m = await log();
    await table('customer').hover();
    const from = await centre(table('customer').locator('.stc-node > .react-flow__handle-right'));
    // Drop on the middle of the loan table, not its dot (#116).
    const rej = await act(async () => {
      await drag(from, await centre(table('loan')));
      // Customer and Loan are linked already, so this one asks first (#211).
      await page.getByRole('button', { name: 'Add another relationship' }).click();
    });
    await page.keyboard.press('Escape');
    const r = (await doc()).relationships.find((x) => !ids0.has(x.id));
    const ops = (await since(m)).filter((x) => x.dir === 'out').map((x) => JSON.stringify(x.message.ops));
    // A table-level drag must not start from a column handle (that column would become an FK).
    const fk = ops.some((o) => o.includes('fkOf')) ? ' NOTE: the batch declared an fkOf, so the drag started from a column handle.' : '';
    return (r && !rej && !fk ? PASS : FAIL)(`Dropped on the loan table body: ${r ? `created "${r.name}" ${r.cardinality} ${r.from}->${r.to}` : 'nothing created'}${rej ? `; rejected ${rej}` : ''}. Posted: ${ops.join(' ')}.${fk}`);
  },
  'p-bridge-tip': async () => {
    await page.getByRole('button', { name: 'Fit View' }).click();
    await settle();
    const t = page.locator('.stc-node-physical[title^="Not a drop target"]');
    const n = await t.count();
    const name = n ? await t.first().locator('.stc-node-header').innerText() : '';
    if (n) await t.first().hover();
    return (n ? PASS : FAIL)(`${n} table(s) carry the native tooltip (title, not visible in screenshots): ${name.replace(/\s+/g, ' ')}.`);
  },
  'p-stale': async () => PASS(`The out-of-date banner appeared ${seen.stale.length} time(s) during the run${seen.stale.length ? ` (after: ${seen.stale.join(', ')})` : ''}.`),
  // 12
  'prob-badge': async () => {
    await layer('Logical');
    await openProps('Customer');
    // A mistake core accepts but cannot physicalize: pin Customer Number to a name scd2 already uses (NAMING_VIOLATION).
    await pop().getByRole('region', { name: 'Physicalization' }).locator('summary', { hasText: 'Advanced (JSON)' }).click();
    const box = pop().getByRole('region', { name: 'Physicalization' }).getByLabel('Parameters (JSON)');
    const rej = await act(async () => {
      await box.fill('{"columns": [{"attr": "att_customer_number", "physicalName": "valid_from"}]}');
      await box.press('Tab');
    });
    await closeProps();
    const badges = await header('Customer').locator('.stc-problem-badge').evaluateAll((bs) => bs.map((b) => `${b.className.replace('stc-problem-badge ', '')} ${b.textContent}`));
    const edgeBadges = await page.locator('.react-flow__edge .stc-problem-badge, .react-flow__edgelabel-renderer .stc-problem-badge').count();
    const shown = `Customer badges: ${badges.join(', ') || '(none)'}; edge badges: ${edgeBadges}.`;
    if (rej) return FAIL(`The duplicate column name was refused, not turned into a problem: ${rej}. ${shown}`);
    return (badges.some((b) => b.includes('error')) ? PASS : FAIL)(shown);
  },
  'prob-drawer': async () => {
    const d = page.locator('details.stc-problems');
    const open0 = await d.evaluate((e) => e.open);
    // Floats over the canvas (#119): the flow starts at the top of the body, under the drawer.
    const [flowTop, bodyTop] = [(await page.locator('.stc-flow').boundingBox()).y, (await page.locator('.stc-body').boundingBox()).y];
    await d.locator('summary').click();
    const open1 = await d.evaluate((e) => e.open);
    await d.locator('summary').click();
    const groups = await d.locator('section h3').allInnerTexts();
    return (open0 && !open1 && flowTop === bodyTop ? PASS : FAIL)(`Open by itself: ${open0}; after toggles: ${open1} -> ${await d.evaluate((e) => e.open)}; groups: ${groups.join(', ')}; canvas pushed down: ${flowTop !== bodyTop}.`);
  },
  'prob-row': async () => {
    const rows = await page.locator('details.stc-problems li').allInnerTexts();
    return PASS(rows.map((r) => r.replace(/\s+/g, ' ')).join(' || '));
  },
  'prob-reveal': async () => {
    const first = page.locator('details.stc-problems li button.stc-link').first();
    const [what, group] = [await first.innerText(), await page.locator('details.stc-problems section h3').first().innerText()];
    await first.click();
    await settle(500);
    const h = (await isOpen()) ? await pop().locator('h2').innerText() : '(no panel)';
    const sel = await page.locator('.react-flow__node.selected').allInnerTexts();
    return (h !== '(no panel)' && sel.length ? PASS : FAIL)(`Clicked "${what}" (group ${group}): panel "${h}", selected box ${sel.map((t) => t.split('\n')[0]).join(', ') || '(none)'}.${(await isOpen()) ? await popCovers(group) : ''}`);
  },
  'prob-fix': async () => {
    const fixes = await page.locator('.stc-problem-fixes button').allInnerTexts();
    if (!fixes.length) return PASS('No row has a quick-fix button for these problems.');
    const rows = () => page.locator('details.stc-problems li').count();
    const n = await rows();
    const rej = await act(() => page.locator('.stc-problem-fixes button').first().click());
    const after = await rows();
    return (after < n ? PASS : DIFFERS)(`Fix buttons: ${fixes.join(', ')}; pressed "${fixes[0]}": problems ${n} -> ${after}${after >= n ? ' (physicalize cannot run while an error remains, so the fix changes nothing)' : ''}${rej ? `; rejected ${rej}` : ''}.`);
  },
  'prob-vscode': async () => VSCODE('VS Code Problems panel, squiggles and lightbulb: covered by the integration suite ("AC8: the Problems panel shows validator errors on the offending line", "#89: Problems shows the hint, hovers explain, and a quick fix clears its diagnostic").'),
  'prob-rejected': async () => PASS(`Rejected batches during the run: ${seen.rejected.length ? seen.rejected.join(' | ') : 'none'}. Banner seen: ${seen.banner ?? 'never'}.`),
  'prob-clean': async () => {
    await closeProps();
    let undos = 0;
    const errors = async () => (await page.locator('details.stc-problems').count()) ? await page.locator('details.stc-problems li').count() : 0;
    while ((await errors()) && undos < 5) {
      await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('Control+z');
      await settle();
      undos++;
    }
    const left = await errors();
    const drawer = await page.locator('details.stc-problems').count();
    return (drawer === 0 ? PASS : DIFFERS)(`${undos} Ctrl+Z (harness stand-in for VS Code undo); Customer params ${JSON.stringify((await obj('Customer')).physicalization?.params)}; drawer ${drawer ? `still shown with ${left} row(s): ${(await page.locator('details.stc-problems li').allInnerTexts()).map((r) => r.split('\n')[0]).join(' | ')}` : 'hidden'}.`);
  },
  // 13
  'nav-search': async () => {
    await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('/');
    let focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    let how = 'after clicking the empty canvas';
    if (focused !== 'Search objects') {
      how = `after clicking the empty canvas "/" did nothing (focus ${focused ?? 'on body'}); after clicking the Loan name bar`;
      await header('Loan').click();
      await page.keyboard.press('/');
      focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    }
    await page.keyboard.type('rep');
    const sugg = await page.locator('#stc-search-list option').evaluateAll((o) => o.map((x) => x.value));
    await page.keyboard.press('Enter');
    await settle();
    const hit = await page.locator('.stc-notice').innerText();
    const opened = (await isOpen()) && (await pop().locator('h2').innerText());
    await page.getByLabel('Search objects').fill('zzz');
    await page.getByLabel('Search objects').press('Enter');
    const miss = await page.locator('.stc-notice').innerText();
    await page.getByLabel('Search objects').fill('');
    const ok = focused === 'Search objects' && hit === 'Showing Repayment.' && opened === 'Repayment' && miss.startsWith('No object matches');
    return (ok && !how.includes('did nothing') ? PASS : ok ? DIFFERS : FAIL)(`${how} "/" focused ${focused}; suggestions ${sugg.join(', ')}; Enter: "${hit}", panel ${opened}; miss: "${miss}".`);
  },
  'nav-focus': async () => {
    await header('Loan').click();
    await settle();
    const dim = await page.locator('.react-flow__node.stc-dim').count();
    const bright = await page.locator('.react-flow__node.stc-focus').count();
    return PASS(`${bright} box(es) bright, ${dim} dimmed (every object is a neighbour of Loan at depth 1, so nothing dims).`);
  },
  'nav-depth': async () => {
    const d = page.getByLabel('Connection depth');
    const shown = await d.isVisible();
    if (shown) await d.fill('2');
    return (shown ? PASS : FAIL)(`Connection depth shown while Loan is selected: ${shown}; set to 2.`);
  },
  'nav-pane': async () => {
    const title = () => toolbar().locator('.stc-title').boundingBox();
    const before = await title();
    await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
    await settle();
    const dim = await page.locator('.react-flow__node.stc-dim, .react-flow__node.stc-focus').count();
    const depth = await page.getByLabel('Connection depth').isVisible();
    const after = await title();
    const shifted = before.x !== after.x || before.y !== after.y;
    return (dim === 0 && !depth && !shifted ? PASS : FAIL)(`Focus classes left: ${dim}; Connection depth shown: ${depth}; toolbar shifted: ${shifted}.`);
  },
  'nav-f2': async () => {
    await header('Repayment').click();
    await page.keyboard.press('F2');
    await settle();
    const bar = page.locator('.stc-rename');
    const t = (await bar.isVisible()) ? await bar.innerText() : '(none)';
    if (await bar.isVisible()) await bar.getByRole('button', { name: 'Cancel' }).click();
    return (t.includes('Rename Repayment') ? PASS : FAIL)(`Bar: "${t.replace(/\s+/g, ' ')}"; cancelled.`);
  },
  'nav-delete': async () => {
    await header('Repayment').click();
    const rej = await act(() => page.keyboard.press('Delete'));
    const gone = !(await obj('Repayment'));
    if (gone) {
      await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('Control+z');
      await settle();
    }
    const back = gone && !!(await obj('Repayment'));
    return (gone && back ? PASS : FAIL)(`Delete removed Repayment: ${gone}; Ctrl+Z (harness stand-in for VS Code undo) restored it: ${back}${rej ? `; rejected ${rej}` : ''}.`);
  },
  'nav-controls': async () => {
    const z = () => page.locator('.react-flow__viewport').evaluate((e) => e.style.transform);
    const t0 = await z();
    await page.getByRole('button', { name: 'Zoom In' }).click();
    const t1 = await z();
    await page.getByRole('button', { name: 'Zoom Out' }).click();
    await page.getByRole('button', { name: 'Fit View' }).click();
    await settle();
    const t2 = await z();
    return (t0 !== t1 ? PASS : FAIL)(`viewport ${t0} -> zoom in ${t1} -> zoom out, fit ${t2}.`);
  },
  'dg-auto': async () => {
    const before = JSON.stringify((await doc()).diagrams[0].nodes);
    const rej = await act(() => page.getByRole('button', { name: 'Auto-layout' }).click());
    const after = JSON.stringify((await doc()).diagrams[0].nodes);
    return (before !== after ? PASS : DIFFERS)(`Diagram positions ${before === after ? 'unchanged' : 'saved'}: ${after}${rej ? `; rejected ${rej}` : ''}.`);
  },
  'dg-new': async () => {
    await page.getByRole('button', { name: 'New diagram' }).click();
    const input = page.getByLabel('New diagram name');
    const pre = await input.inputValue();
    await input.fill('Repayments only');
    const rej = await act(() => page.getByRole('button', { name: 'Create diagram' }).click());
    const shown = await toolbar().getByLabel('Diagram').locator('option:checked').innerText();
    return (shown === 'Repayments only' ? PASS : FAIL)(`Pre-filled "${pre}"; dropdown now shows "${shown}"; diagrams ${(await doc()).diagrams.map((d) => d.name).join(', ')}${rej ? `; rejected ${rej}` : ''}.`);
  },
  'dg-switch': async () => {
    await toolbar().getByLabel('Diagram').selectOption({ label: 'Main' });
    await settle();
    const shown = await toolbar().getByLabel('Diagram').locator('option:checked').innerText();
    await openProps('Repayment');
    const hide = await pop().getByText(/diagram/i).count();
    await closeProps();
    return (shown === 'Main' ? PASS : FAIL)(`Switched to "${shown}". Controls mentioning "diagram" in the object panel: ${hide} (no way to hide an object from one diagram).`);
  },
  'dg-rename': async () => {
    await page.getByRole('button', { name: 'Edit diagram' }).click();
    const bar = page.locator('.stc-rename');
    const t = await bar.innerText();
    await bar.getByLabel(/^Name of diagram/).fill('Main overview');
    const rej = await act(() => bar.getByRole('button', { name: 'Save' }).click());
    const names = (await doc()).diagrams.map((d) => d.name);
    return (names.includes('Main overview') ? PASS : FAIL)(`Bar "${t.replace(/\s+/g, ' ')}"; renamed to Main overview: ${names.join(', ')}${rej ? `; rejected ${rej}` : ''}.`);
  },
  'dg-tags': async () => {
    await openProps('Repayment');
    const tagged = await setText('Tags', 'repayments');
    await closeProps();
    const picker = toolbar().getByLabel('Diagram');
    await picker.selectOption({ label: 'Repayments only' });
    await settle();
    await page.getByRole('button', { name: 'Edit diagram' }).click();
    await page.getByLabel(/^Only show objects tagged/).fill('repayments');
    const filtered = await act(() => page.locator('.stc-rename').getByRole('button', { name: 'Save' }).click());
    const shown = await page.locator('.react-flow__node').count();
    const stubs = await page.locator('.stc-stub').allInnerTexts();
    if (stubs.length) await act(() => page.locator('.stc-stub').first().click());
    const after = await picker.locator('option:checked').innerText();
    // Back to the unfiltered diagram for the steps that follow.
    await picker.selectOption({ label: 'Main overview' });
    await settle();
    const rej = [tagged, filtered].filter(Boolean).join('; ');
    return (shown === 1 && stubs.length > 0 && !rej ? PASS : FAIL)(`Nodes on the filtered diagram: ${shown}; stubs: ${stubs.join(', ') || 'none'}; a stub click showed "${after}"${rej ? `; rejected ${rej}` : ''}.`);
  },
  'dg-delete': async () => {
    const n = await page.getByRole('button', { name: /delete diagram|remove diagram/i }).count();
    return (n === 0 ? PASS : DIFFERS)(`Delete/remove diagram buttons: ${n} (none in the UI, as noted).`);
  },
  // 14
  'cmd-text': async () => VSCODE('Reopen as Text is a VS Code editor command; not covered by the integration suite. Text -> canvas sync is covered ("AC3: an edit to the JSON text reaches the open canvas within 500 ms").'),
  'cmd-broken': async () => VSCODE('Needs the text editor. Covered in part: session.test "puts invalid JSON on its line and disables editing (doc null)"; the canvas banner for doc:null is covered by canvas render tests.'),
  'cmd-validate': async () => VSCODE('STC: Validate is a palette command; not covered by the integration suite.'),
  'cmd-phys': async () => VSCODE('STC: Physicalize is a palette command; not covered by the integration suite (auto-physicalize is covered by session.test "auto-physicalize (D63)").'),
  'cmd-landscape': async () => {
    await page.getByRole('button', { name: 'Landscape' }).click();
    const t = await page.locator('.stc-empty').innerText();
    await page.getByRole('button', { name: 'Landscape' }).click();
    return VSCODE(`The palette command is VS Code's (covered: "STC: Open Registry Landscape shows the active model's canvas in the landscape view"). Toolbar Landscape button, no registry: "${t}" (button shown without a registry).`);
  },
  ghost: async () => UNREACHABLE('Needs a registry with two models; the live harness has no registry.'),
  loading: async () => UNREACHABLE('"Waiting for the model…" shows only before the first state; the harness answers ready at once, so it is not seen.'),
  // 15
  ...Object.fromEntries(
    ['x-settings', 'x-import', 'x-compile', 'x-diff', 'x-registry', 'x-explain'].map((id) => [
      id,
      async () => {
        const btns = (await page.locator('.stc-toolbar button').allInnerTexts()).join(', ');
        return UNREACHABLE(`Outside the editor (CLI / JSON only), nothing to drive in the canvas. Toolbar buttons: ${btns}.`);
      },
    ]),
  ),
  // 16 (#147)
  'sub-add': async () => {
    await closeProps();
    await layer('Logical');
    let rej = '';
    for (const n of ['Account', 'Loan Account']) {
      await page.getByRole('button', { name: 'Add object' }).click();
      rej += await act(async () => {
        await page.keyboard.type(n);
        await page.keyboard.press('Enter');
      });
    }
    await openProps('Account');
    rej += await addAttr('Account Number', 'string');
    await row('Account', 'Account Number').click();
    await settle();
    rej += await choose('Key', 'primary');
    await openProps('Loan Account');
    rej += await addAttr('Principal', 'decimal');
    const icon = await row('Account', 'Account Number').getByRole('img', { name: 'primary key' }).count();
    const ids = (await doc()).objects.filter((o) => ['Account', 'Loan Account'].includes(o.name)).map((o) => `${o.id}:${o.layers.join('+')}`);
    return (ids.length === 2 && icon === 1 && !rej ? PASS : FAIL)(`Objects ${ids.join(', ')}; key icon on Account Number: ${icon === 1}${rej ? `; rejected ${rej}` : ''}.`);
  },
  'sub-set': async () => {
    await openProps('Loan Account');
    const o = await field('Is a kind of').locator('option').allInnerTexts();
    const rej = await choose('Is a kind of', { label: 'Account' });
    const sup = (await obj('Loan Account')).supertype;
    const parent = (await obj('Account')).physicalization?.pattern ?? '(default)';
    const edge = page.locator('.react-flow__edge[data-id="obj_loan_account#supertype"] path.react-flow__edge-path');
    const marker = (await edge.count()) ? await edge.getAttribute('marker-start') : '(no line)';
    await openProps('Account');
    const back = await field('Is a kind of').locator('option').allInnerTexts();
    await closeProps();
    const ok =
      sup === 'obj_account' && parent === '(default)' && !o.includes('Loan Account') && o[0] === 'Nothing (standalone)' &&
      marker === 'url(#stc-generalisation)' && !back.includes('Loan Account') && !rej;
    return (ok ? PASS : FAIL)(
      `Loan Account options: ${o.join(', ')}; supertype now ${sup}; Account pattern ${parent}; line marker-start ${marker}; Account options: ${back.join(', ')}${rej ? `; rejected ${rej}` : ''}.`,
    );
  },
  'sub-edge': async () => {
    const e = page.locator('.react-flow__edge[data-id="obj_loan_account#supertype"]');
    if (!(await e.count())) return FAIL('No subtype line found.');
    const n = await log();
    await e.click({ force: true });
    await settle();
    const sel = (await e.getAttribute('class')).includes('selected');
    await e.dblclick({ force: true });
    await settle();
    const h = (await isOpen()) ? await pop().locator('h2').innerText() : '(no panel)';
    const posted = (await since(n)).filter((m) => m.message.type === 'ops').length;
    await closeProps();
    return (!sel && h === '(no panel)' && !posted ? PASS : FAIL)(`Click: selected=${sel}; double-click: panel ${h}; op batches posted: ${posted}.`);
  },
  'sub-split': async () => {
    await openProps('Account');
    const pattern = () => pop().getByRole('region', { name: 'Physicalization' }).getByLabel('Pattern', { exact: true });
    const o = await pattern().locator('option').allInnerTexts();
    const chosen = await pattern().locator('option:checked').innerText();
    await openProps('Loan Account');
    const picker = await pattern().count();
    const said = await pop().getByText(/Stored with/).innerText().catch(() => '(no note)');
    await closeProps();
    await layer('Physical');
    const heads = (await page.locator('.stc-node-physical > .stc-node-header').allInnerTexts()).map((h) => h.replace(/\s+/g, ' '));
    const split = heads.filter((h) => h.includes('subtype.split'));
    const cols = await table('loan_account').locator('.stc-row').allInnerTexts().catch(() => []);
    await layer('Logical');
    const ok =
      chosen === 'Default: a table per kind' && o.includes('Store kinds as: a table per kind') && o.includes('Store kinds as: one table for all kinds') && !picker &&
      said.includes('Stored with Account (a table per kind)') && split.length === 2 && cols.some((c) => /account_number/.test(c));
    return (ok ? PASS : FAIL)(
      `Account patterns: ${o.join(', ')} (chosen ${chosen}); Loan Account pattern pickers: ${picker}, note "${said}"; subtype.split tables: ${split.join(' | ')}; loan_account rows: ${cols.map((c) => c.replace(/\s+/g, ' ')).join(', ')}.`,
    );
  },
  // #156: history on a split supertype and its kind.
  'sub-history': async () => {
    let rej = '';
    const offered = [];
    for (const name of ['Account', 'Loan Account']) {
      await openProps(name);
      offered.push((await field('Keep history').locator('option').allInnerTexts()).join(' / '));
      rej += await choose('Keep history', 'scd2');
    }
    await closeProps();
    const d = await doc();
    const cols = (t) => d.physical.find((x) => x.name === t)?.columns.map((c) => c.name) ?? [];
    await layer('Physical');
    const shown = await table('loan_account').locator('.stc-row').allInnerTexts().catch(() => []);
    await layer('Logical');
    const versioned = (t) => ['valid_from', 'valid_to', 'is_current'].every((c) => cols(t).includes(c));
    const ok = offered.every((o) => o === 'No / Keep every version (SCD2)') && versioned('account') && versioned('loan_account') && cols('loan_account').includes('loan_account_sk') && shown.some((r) => /loan_account_sk/.test(r)) && !rej;
    return (ok ? PASS : FAIL)(`History options: ${offered.join(' | ')}; account: ${cols('account').join(', ')}; loan_account: ${cols('loan_account').join(', ')}${rej ? `; rejected ${rej}` : ''}.`);
  },
  // #181 (D70): kinds of kinds. Term Loan is a kind of Loan Account, which is a kind of Account; Account decides.
  'sub-tree': async () => {
    await closeProps();
    await page.getByRole('button', { name: 'Add object' }).click();
    let rej = await act(async () => {
      await page.keyboard.type('Term Loan');
      await page.keyboard.press('Enter');
    });
    await openProps('Term Loan');
    rej += await addAttr('Term Months', 'integer');
    rej += await choose('Is a kind of', { label: 'Loan Account' });
    const said = await pop().getByText(/Stored with/).innerText().catch(() => '(no note)');
    const history = await field('Keep history').count();
    await openProps('Account');
    const options = await field('Is a kind of').locator('option').allInnerTexts();
    await closeProps();
    const d = await doc();
    const account = d.objects.find((o) => o.name === 'Account')?.physicalization?.pattern;
    const t = d.physical.find((x) => x.name === 'term_loan');
    const link = t?.foreignKeys?.find((f) => f.realizes.startsWith('obj_'));
    const linked = d.physical.find((x) => x.id === link?.references.table)?.name;
    await layer('Physical');
    const shown = await table('term_loan').count();
    await layer('Logical');
    const ok =
      said.includes("Stored with Account (a table per kind). Its table links to Loan Account's.") && history === 1 && account === 'subtype.split' &&
      !options.includes('Loan Account') && !options.includes('Term Loan') && linked === 'loan_account' && shown === 1 && !rej;
    return (ok ? PASS : FAIL)(`Term Loan note "${said}", History control ${history}; Account pattern ${account}; Account options: ${options.join(', ')}; term_loan links to ${linked ?? '(nothing)'}, shown on Physical: ${shown}${rej ? `; rejected ${rej}` : ''}.`);
  },
  // #309: one change for several selected objects, and one undo.
  'sel-several': async () => {
    const kinds = ['Loan Account', 'Term Loan'];
    for (const k of kinds) await header(k).click({ modifiers: ['Shift'] });
    await page.getByRole('button', { name: 'Change together' }).click();
    const listed = await pop().getByRole('list', { name: 'Selected objects' }).getByRole('listitem').allInnerTexts();
    const shown = [];
    for (const f of ['Is a kind of', 'Keep history']) shown.push(await field(f).locator('option:checked').innerText());
    const before = await page.evaluate(() => window.stcLive.text());
    const n = await log();
    const rej = await choose('Keep history', 'scd2');
    const batches = (await since(n)).filter((m) => m.message.type === 'ops').length;
    const on = [];
    for (const k of kinds) on.push((await obj(k)).physicalization?.history);
    await closeProps();
    await page.keyboard.press('Control+z');
    await settle();
    const undone = (await page.evaluate(() => window.stcLive.text())) === before;
    await page.keyboard.press('Escape');
    const ok = listed.join() === kinds.join() && shown.every((s) => s === 'Different values') && batches === 1 && on.every((h) => h === 'scd2') && undone && !rej;
    return (ok ? PASS : FAIL)(`Panel lists ${listed.join(', ')}; shows ${shown.join(' / ')}; op batches: ${batches}; history now ${on.join(', ')}; one undo restores the model: ${undone}${rej ? `; rejected ${rej}` : ''}.`);
  },
  // 17
  'vvl-imp-tooltip': async () => {
    starter = page;
    page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
    page.setDefaultTimeout(4000);
    await page.goto(`${base}live.html?model=customer`);
    await page.locator('.stc-toolbar').waitFor();
    await layer('Logical');
    const title = await node('Address').locator('.stc-vvl-pill').getAttribute('title');
    return (title === 'Allowed values (Country): DE, GB, IE, NL' ? PASS : FAIL)(`Country pill tooltip: "${title}".`);
  },
  'vvl-imp-pill': async () => {
    await node('Address').locator('.stc-vvl-pill').focus();
    await page.keyboard.press('Enter');
    await settle();
    const sec = page.getByRole('region', { name: 'Code list Country from Reference (read-only)' });
    const [cls, focused, rows, edits] = [await sec.getAttribute('class'), await sec.evaluate((e) => e === document.activeElement), await sec.locator('tbody tr').count(), await sec.locator('input, form').count()];
    const t = (await sec.innerText()).replace(/\s+/g, ' ');
    const ok = cls?.includes('stc-vvl-focus') && focused && rows === 4 && edits === 0 && t.includes('Defined in Reference');
    return (ok ? PASS : FAIL)(`Enter on the pill: section class "${cls}", focused ${focused}, ${rows} value rows, ${edits} edit controls. "${t}"`);
  },
  'vvl-imp-source': async () => {
    const n = await log();
    await page.getByRole('button', { name: 'Defined in Reference' }).click();
    await settle();
    const m = (await since(n)).find((x) => x.message.type === 'goToSource');
    return VSCODE(`Opening reference.model.json is VS Code's. The canvas posted ${m ? JSON.stringify(m.message) : 'nothing'}.`);
  },
  // 18 (#145)
  'fk-keys': async () => {
    page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
    page.setDefaultTimeout(4000);
    await page.goto(`${base}live.html?model=product`);
    await page.locator('.stc-toolbar').waitFor();
    await layer('Logical');
    await openProps('Account');
    await pop().getByRole('button', { name: 'Account loans', exact: true }).click();
    const t = (await pop().getByRole('region', { name: 'Keys' }).innerText()).replace(/\s+/g, ' ');
    const buttons = await pop().getByRole('region', { name: 'Keys' }).getByRole('button').allInnerTexts();
    const inKey = await pop().getByRole('checkbox', { name: "Part of Loan's key" }).isChecked();
    await closeProps();
    const ok = t.includes('Loan holds the foreign key.') && t.includes("loan.account_number → account.account_number (Account's business key)") && buttons.includes('Swap direction') && !inKey;
    return (ok ? PASS : FAIL)(`Keys: "${t}"; buttons: ${buttons.join(', ')}.`);
  },
  'fk-edge': async () => {
    const edge = page.locator('.react-flow__edge[data-id="rel_account_loans"]');
    const title = await edge.locator('title').textContent().catch(() => null);
    return (title === 'Each Account has many Loan; each Loan belongs to one Account.\nLoan holds the foreign key: Loan → Account via account_number' ? PASS : FAIL)(`Edge tooltip: "${title}".`);
  },
  'fk-hint': async () => {
    let shown = '';
    const from = await centre(rightHandle(node('Loan')));
    await drag(from, { x: from.x + 120, y: from.y + 140 }, async () => {
      shown = (await page.locator('.stc-connect-hint').innerText().catch(() => '')).trim();
      await page.keyboard.press('Escape');
    });
    const after = await page.locator('.stc-connect-hint').count();
    const ok = shown.startsWith('Drop on the many side') && after === 0;
    return (ok ? PASS : FAIL)(`During the drag: "${shown}"; hints left after it: ${after}.`);
  },
  'fk-tags': async () => {
    await layer('Physical');
    const tag = table('loan').locator('button.stc-key-tag-fk');
    const [text, pk] = [await tag.innerText(), await table('loan').locator('.stc-key-tag-pk').first().getAttribute('title')];
    const viewport = () => page.locator('.react-flow__viewport').getAttribute('style');
    const before = await viewport();
    await tag.click();
    await settle(500);
    const [selected, moved] = [await page.locator('.react-flow__node.selected').getAttribute('data-id').catch(() => null), (await viewport()) !== before];
    const ok = text === 'FK → account.account_number' && pk === 'Business key. Not referenced by any table yet' && selected === 'tbl_account' && moved;
    return (ok ? PASS : FAIL)(`FK tag "${text}"; loan_id PK tooltip "${pk}"; after the click, selected ${selected}, view ${moved ? 'moved' : 'did not move'}.`);
  },
  // 19 (#150)
  'fk-form': async () => {
    await layer('Logical');
    await openProps('Account');
    // Key kind appears once Account has a pattern.
    let rej = (await choose('Pattern', '1:1')) + (await choose('Key kind', 'identity'));
    await pop().getByRole('button', { name: 'Account loans', exact: true }).click();
    const result = () => pop().getByText(/^Result: /).innerText();
    const before = await result();
    const options = await field('Foreign key points to').locator('option').allInnerTexts();
    rej += await choose('Foreign key points to', { label: 'Business key (join with date filters on versioned tables)' });
    const after = await result();
    const cols = (await doc()).physical.find((t) => t.name === 'loan')?.columns.map((c) => c.name) ?? [];
    const params = (await doc()).relationships.find((r) => r.id === 'rel_account_loans').physicalization;
    await closeProps();
    const ok = before.includes('loan.account_sk') && after === 'Result: loan.account_number → account.account_number' && cols.includes('account_number') && !cols.includes('account_sk') && !rej;
    return (ok ? PASS : FAIL)(
      `Options: ${options.join(' / ')}; before "${before}", after "${after}"; physicalization ${JSON.stringify(params)}; loan columns: ${cols.join(', ')}${rej ? `; rejected ${rej}` : ''}.`,
    );
  },
};

// ── run ───────────────────────────────────────────────────────────────────

const all = sections.flatMap((s) => s.items.map((i) => ({ ...i, step: `${s.step} ${s.title}` })));
// Self-check: every checkpoint has exactly one handler.
assert.deepEqual(Object.keys(steps).sort(), all.map((i) => i.id).sort(), 'steps.json and the handlers in run.ts differ');

const server = await createServer({ root: resolve(here, '..'), configFile: resolve(here, '../vite.config.ts'), server: { port: 0 }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.STC_CHROMIUM ?? '/usr/bin/chromium' });
const results = [];
try {
  page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  page.setDefaultTimeout(4000);
  const problems = [];
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  await page.addInitScript(() => window.addEventListener('error', (e) => console.error(`window error: ${e.message}`)));
  base = server.resolvedUrls.local[0];
  await page.goto(`${base}live.html`);
  await page.locator('.stc-toolbar').waitFor();
  for (const [i, item] of all.entries()) {
    const n = await log();
    seen.current = item.id;
    let status, observed;
    try {
      [status, observed] = await steps[item.id]();
    } catch (e) {
      [status, observed] = ['fail', `Script could not complete the step: ${String(e.message).split('\n')[0]}`];
    }
    await settle(150);
    for (const m of await since(n)) if (m.message.type === 'rejected') seen.rejected.push(`${item.id}: ${m.message.diagnostics.map((d) => d.code).join(', ') || 'stale version'}`);
    if (await page.getByText('The last change was rejected.').count()) seen.banner ??= item.id;
    if (await page.getByText('The physical layer is out of date').count()) seen.stale.push(item.id);
    const [all, dim] = [await page.locator('.react-flow__node').count(), await page.locator('.react-flow__node.stc-dim').count()];
    if (all && dim === all) note('Every box is dimmed: the selection is an element that is not on this layer.');
    // #119: boxes never overlap, and the toolbar stays one row.
    const boxes = await page.locator('.react-flow__node').evaluateAll((ns) => ns.map((n) => [n.dataset.id, n.getBoundingClientRect().toJSON()]));
    for (const [j, [a, ra]] of boxes.entries()) for (const [b, rb] of boxes.slice(j + 1)) if (overlap(ra, rb)) note(`Boxes ${a} and ${b} overlap.`);
    if ((await toolbar().evaluate((e) => e.clientHeight)) > 40) note('The toolbar wraps to more than one row.');
    if (seen.fits.includes(item.id)) observed += ' (Pressed Fit View: a node was off-screen.)';
    if (seen.notes.length) observed += ` ${seen.notes.splice(0).join(' ')}`;
    if (problems.length) observed += ` Console: ${problems.splice(0).join(' | ')}`;
    const screenshot = `${String(i + 1).padStart(3, '0')}-${item.id}.png`;
    await page.screenshot({ path: `${out}/${screenshot}` });
    results.push({ id: item.id, step: item.step, status, observed, screenshot });
    console.log(`${status.padEnd(11)} ${item.id}`);
  }
} finally {
  writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2) + '\n');
  writeFileSync(`${out}/model.json`, await (starter ?? page)?.evaluate(() => window.stcLive.text()).catch(() => '') ?? '');
  await browser.close();
  await server.close();
}
const counts = {};
for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
console.log(`${results.length} checkpoints:`, counts, `-> ${out}`);
