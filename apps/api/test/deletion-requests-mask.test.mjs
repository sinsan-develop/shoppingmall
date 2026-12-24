import assert from 'node:assert/strict';
import test from 'node:test';
import { maskIdentity } from '../src/customer/deletion-requests.ts';

test('an admin sees only a masked contact for every identity kind', () => {
  assert.equal(maskIdentity('email', 'customer@example.invalid'), 'cu***@example.invalid');
  assert.equal(maskIdentity('email', 'ab@example.invalid'), 'a***@example.invalid');
  assert.equal(maskIdentity('email', 'a@example.invalid'), '***@example.invalid');
  assert.equal(maskIdentity('phone', '010-0000-1234'), '***-***-1234');
  assert.equal(maskIdentity('kakao', 'secret-provider-id'), '카카오 계정');
});
