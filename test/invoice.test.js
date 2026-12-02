const assert = require('node:assert/strict');
const test = require('node:test');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function billedOrder() {
  const items = [
    { id: 1, name: 'Rice', hsn: '1006', price: 500, qty: 2 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 1000, qty: 1 }
  ];
  const coupon = 'SAVE10';
  const { subtotal, discount, tax, total } = pricing.computeTotals(items, coupon);
  return orders.add({ nextOrderId: 1, orders: [] }, {
    date: '02/12/2026', items, coupon, subtotal, discount, tax, total
  });
}

test('checkout caps SAVE10 and applies HSN GST after the proportional discount', () => {
  const { items, subtotal, discount, tax, total } = billedOrder();
  assert.deepEqual({ subtotal, discount, tax, total }, {
    subtotal: 2000, discount: 150, tax: 157.25, total: 2007.25
  });

  const totals = pricing.computeTotals(items, 'SAVE10');
  assert.deepEqual(totals.lines.map(line => [line.discount, line.taxable, line.gstPercent, line.tax]), [
    [75, 925, 5, 46.25],
    [75, 925, 12, 111]
  ]);
  assert.deepEqual([totals.cgst, totals.sgst], [78.63, 78.62]);
});

test('invoice total and GST match the bill for a mixed-HSN order with a capped coupon', () => {
  const order = billedOrder();
  const printed = invoice.computeInvoiceFigures(order);
  assert.equal(printed.total, order.total);
  assert.equal(printed.tax, order.tax);
  assert.equal(printed.discount, order.discount);
  assert.deepEqual([printed.cgst, printed.sgst], [78.63, 78.62]);
  assert.deepEqual(printed.rows.map(row => [row.gstPercent, row.lineTax]), [
    [5, 46.25],
    [12, 111]
  ]);
});

test('invoice handles percentage, decimal, and zero stored GST rates like checkout', () => {
  const items = [5, 0.05, 0].map(gstRate => ({ price: 100, qty: 1, gstRate }));
  const checkout = pricing.computeTotals(items);
  const printed = invoice.computeInvoiceFigures({ items });

  assert.deepEqual(checkout.lines.map(line => line.tax), [5, 5, 0]);
  assert.deepEqual(printed.rows.map(line => line.lineTax), [5, 5, 0]);
  assert.equal(printed.tax, 10);
});

test('invoice respects the checkout minimum for a stored flat coupon', () => {
  const items = [{ price: 100, qty: 1 }];
  const coupon = 'FLAT50';
  const checkout = pricing.computeTotals(items, coupon);
  const printed = invoice.computeInvoiceFigures({ items, coupon });

  assert.deepEqual([checkout.discount, checkout.tax, checkout.total], [0, 18, 118]);
  assert.deepEqual([printed.discount, printed.tax, printed.total], [0, 18, 118]);
});

test('printable invoice displays the billed GST and total without a mismatch notice', () => {
  const html = invoice.render(billedOrder());
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹157\.25/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹2007\.25/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('printable invoice still warns when the saved total differs from checkout pricing', () => {
  const html = invoice.render({ ...billedOrder(), total: 2000 });
  assert.match(html, /Invoice computed total \(₹2007\.25\) differs from Order Ledger recorded total \(₹2000\.00\) by \+₹7\.25/);
});

function reconciliationOrder() {
  return {
    id: 1,
    items: [{ price: 100, qty: 1, gstRate: 5 }],
    subtotal: 100,
    discount: 0,
    tax: 5,
    total: 105
  };
}

test('CURRENT BEHAVIOUR: a GST-only mismatch appears in reconciliation without an invoice notice', () => {
  const order = { ...reconciliationOrder(), tax: 8 };
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);

  const result = reports.getGstReconciliation({ orders: [order] });
  assert.equal(result.mismatchCount, 1);
  assert.equal(result.totalDelta, 0);
  assert.equal(result.rows[0].matched, false);
  assert.equal(result.rows[0].ledgerTax, 8);
  assert.equal(result.rows[0].invoiceTax, 5);
});

test('reconciliation skips cancelled orders and sums the absolute total differences', () => {
  const order = reconciliationOrder();
  const result = reports.getGstReconciliation({
    orders: [
      { ...order, total: 100 },
      { ...order, id: 2, total: 115 },
      { ...order, id: 3, status: 'cancelled' }
    ]
  });

  assert.equal(result.totalChecked, 2);
  assert.equal(result.mismatchCount, 2);
  assert.equal(result.totalDelta, 15);
  assert.deepEqual(result.rows.map(row => row.delta), [5, -10]);
});
