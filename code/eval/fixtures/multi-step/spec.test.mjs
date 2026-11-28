import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from './normalize.mjs'
import { total } from './total.mjs'
test('deduplicate case-insensitive trimmed names', () => assert.deepEqual(normalize([' A ', 'a', 'B ']), ['a', 'b']))
test('multiply unit prices by quantity', () => assert.equal(total([{price: 5, qty: 3}, {price: 2, qty: 4}]), 23))
