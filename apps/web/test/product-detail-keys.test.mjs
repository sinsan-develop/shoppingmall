import assert from 'node:assert/strict';
import test from 'node:test';
import { Children, isValidElement } from 'react';
import { ProductDetailView } from '../app/products/[productId]/page.tsx';
import { ProductQuestions } from '../app/products/[productId]/questions.tsx';
import { PublicCustomerReviews } from '../app/products/[productId]/customer-reviews.tsx';

const product = (productId) => ({ productId, title: '가상 고추', description: '설명', originLabel: '진주',
  sellerName: '가상 판매자', shippingMode: 'seller_direct',
  options: [{ id: 'option-1', name: '500g', priceWon: 23000, sellableQuantity: 5 },
    { id: 'option-2', name: '1kg', priceWon: 46000, sellableQuantity: 0 }] });

function inspect(node, found = { duplicates: [], keys: new Map() }) {
  if (!isValidElement(node)) return found;
  const { children } = node.props;
  for (const group of [children, ...(Array.isArray(children) ? children : [])].filter(Array.isArray)) {
    const keys = group.filter(isValidElement).map(({ key }) => key).filter((key) => key !== null);
    found.duplicates.push(...keys.filter((key, index) => keys.indexOf(key) !== index));
  }
  if (node.key !== null) found.keys.set(node.type, node.key);
  Children.forEach(children, (child) => inspect(child, found));
  return found;
}

test('product detail siblings use unique keys so sections are not duplicated or omitted', () => {
  assert.deepEqual(inspect(ProductDetailView({ product: product('product-1') })).duplicates, []);
});

test('questions and reviews still remount when the product changes', () => {
  const first = inspect(ProductDetailView({ product: product('product-1') })).keys;
  const second = inspect(ProductDetailView({ product: product('product-2') })).keys;
  for (const section of [ProductQuestions, PublicCustomerReviews]) {
    assert.ok(first.get(section));
    assert.notEqual(first.get(section), second.get(section));
  }
});
