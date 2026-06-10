// Standalone test of the splitting math used in app.js
// Mirrors computeSplit() exactly.

function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }

function computeSplit(state) {
  const people = state.people;
  const ids = people.map(p => p.id);
  const base = Object.fromEntries(ids.map(id => [id, 0]));

  // 1) item subtotals
  let subtotal = 0;
  for (const it of state.items) {
    const price = Number(it.price) || 0;
    subtotal += price;
    const assignees = (it.assignedTo && it.assignedTo.length) ? it.assignedTo : ids;
    const valid = assignees.filter(id => ids.includes(id));
    const share = valid.length ? price / valid.length : 0;
    for (const id of valid) base[id] += share;
  }

  // 2) even mode overrides item assignment: split grand subtotal equally
  if (state.splitMode === 'even' && ids.length) {
    const each = subtotal / ids.length;
    for (const id of ids) base[id] = each;
  }

  const personSubtotal = { ...base };

  // 3) charges
  function chargeAmount(c) {
    if (!c || !c.value) return 0;
    return c.mode === 'percent' ? subtotal * (Number(c.value) || 0) / 100 : (Number(c.value) || 0);
  }
  const tax = chargeAmount(state.charges.tax);
  const tip = chargeAmount(state.charges.tip);
  const discount = chargeAmount(state.charges.discount);
  const extra = tax + tip - discount;

  // distribute extras: proportional to subtotal, or evenly
  for (const id of ids) {
    if (state.charges.distribute === 'even') {
      base[id] += extra / (ids.length || 1);
    } else {
      const frac = subtotal > 0 ? personSubtotal[id] / subtotal : 1 / (ids.length || 1);
      base[id] += extra * frac;
    }
  }

  // 4) round and fix rounding drift so totals match the grand total to the cent
  const grand = round2(subtotal + extra);
  const rounded = {};
  let sum = 0;
  for (const id of ids) { rounded[id] = round2(base[id]); sum += rounded[id]; }
  let drift = round2(grand - sum); // leftover cents
  // assign drift one cent at a time to the largest payers
  const order = [...ids].sort((a, b) => rounded[b] - rounded[a]);
  let i = 0;
  const step = drift >= 0 ? 0.01 : -0.01;
  let cents = Math.round(Math.abs(drift) * 100);
  while (cents > 0 && order.length) {
    rounded[order[i % order.length]] = round2(rounded[order[i % order.length]] + step);
    i++; cents--;
  }

  return {
    perPerson: rounded,
    personSubtotal: Object.fromEntries(ids.map(id => [id, round2(personSubtotal[id])])),
    subtotal: round2(subtotal), tax: round2(tax), tip: round2(tip),
    discount: round2(discount), grand
  };
}

// ---- tests ----
function approx(a, b) { return Math.abs(a - b) < 0.005; }
let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } }

const A = { id: 'a', name: 'Asha' }, B = { id: 'b', name: 'Bo' }, C = { id: 'c', name: 'Cy' };

// Test 1: itemized, no charges
let s1 = {
  people: [A, B, C], splitMode: 'item',
  items: [
    { price: 300, assignedTo: ['a'] },
    { price: 150, assignedTo: ['b', 'c'] },
    { price: 90, assignedTo: [] }, // shared by all
  ],
  charges: { tax: {}, tip: {}, discount: {}, distribute: 'proportional' }
};
let r1 = computeSplit(s1);
check('t1 subtotal', approx(r1.subtotal, 540));
check('t1 a', approx(r1.perPerson.a, 330));   // 300 + 30
check('t1 b', approx(r1.perPerson.b, 105));   // 75 + 30
check('t1 c', approx(r1.perPerson.c, 105));   // 75 + 30
check('t1 sums', approx(r1.perPerson.a + r1.perPerson.b + r1.perPerson.c, 540));

// Test 2: with proportional tax + tip
let s2 = {
  people: [A, B], splitMode: 'item',
  items: [{ price: 100, assignedTo: ['a'] }, { price: 300, assignedTo: ['b'] }],
  charges: { tax: { mode: 'percent', value: 10 }, tip: { mode: 'amount', value: 40 }, discount: {}, distribute: 'proportional' }
};
let r2 = computeSplit(s2);
// subtotal 400, tax 40, tip 40 -> extra 80, a frac .25 -> +20, b .75 -> +60
check('t2 a', approx(r2.perPerson.a, 120));
check('t2 b', approx(r2.perPerson.b, 360));
check('t2 grand', approx(r2.grand, 480));

// Test 3: even split mode + even charge distribution + rounding drift
let s3 = {
  people: [A, B, C], splitMode: 'even',
  items: [{ price: 100, assignedTo: [] }], // 100 / 3 = 33.333...
  charges: { tax: {}, tip: {}, discount: {}, distribute: 'even' }
};
let r3 = computeSplit(s3);
let tot3 = round2(r3.perPerson.a + r3.perPerson.b + r3.perPerson.c);
check('t3 grand matches sum exactly', tot3 === 100);
check('t3 each ~33.33', approx(r3.perPerson.a, 33.33) || approx(r3.perPerson.a, 33.34));

// Test 4: discount reduces total
let s4 = {
  people: [A, B], splitMode: 'even',
  items: [{ price: 200, assignedTo: [] }],
  charges: { tax: {}, tip: {}, discount: { mode: 'amount', value: 50 }, distribute: 'proportional' }
};
let r4 = computeSplit(s4);
check('t4 grand', approx(r4.grand, 150));
check('t4 each', approx(r4.perPerson.a, 75) && approx(r4.perPerson.b, 75));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
