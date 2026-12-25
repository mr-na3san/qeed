'use strict';

const Qeed = require('..');

const db = new Qeed(':memory:');

const products = [
  { sku: 'kb-1', name: 'Keyboard', price: 80, stock: 12, category: 'input' },
  { sku: 'kb-2', name: 'Keyboard Pro', price: 140, stock: 0, category: 'input' },
  { sku: 'ms-1', name: 'Mouse', price: 40, stock: 30, category: 'input' },
  { sku: 'mn-1', name: 'Monitor', price: 320, stock: 4, category: 'display' },
  { sku: 'mn-2', name: 'Monitor 4K', price: 640, stock: 2, category: 'display' }
];

for (const product of products) db.set(`product:${product.sku}`, product);

const inStock = db.query().where('stock', 'gt', 0).sort('price', 'desc').get();
console.log('in stock, most expensive first:', inStock.map((row) => row.key));

const cheapInput = db.query()
  .where('category', 'input')
  .where('price', 'between', [40, 100])
  .pluck('name')
  .get();
console.log('cheap input devices:', cheapInput);

console.log('displays:', db.query().where('category', 'display').count());
console.log('out of stock:', db.query().where('stock', 0).exists());
console.log('keyboard matches:', db.query().where('name', 'like', 'Keyboard%').select('name', 'price').get());
console.log('first display:', db.query().where('category', 'display').sort('price').first());
console.log('prefix scan:', db.query().prefix('product:mn').count());

db.close();
