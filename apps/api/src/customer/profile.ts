import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import type { AccessContext } from '../access.js';
import * as schema from '../db/schema.js';

export type AddressInput = {
  label: string;
  recipientName: string;
  phone: string;
  postalCode: string;
  line1: string;
  line2: string;
  isDefault: boolean;
};

export type PreferenceInput = { marketingEmail: boolean; marketingSms: boolean; push: boolean };

function requireOwner(actor: AccessContext, accountId: string) {
  if (actor.role !== 'customer' || actor.accountId !== accountId) throw new Error('Forbidden');
}

function requiredText(value: string, limit: number): string {
  if (typeof value !== 'string') throw new Error('Invalid address');
  const clean = value.trim();
  if (!clean || clean.length > limit) throw new Error('Invalid address');
  return clean;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireAddressId(value: string) {
  if (!uuid.test(value)) throw new Error('Invalid address');
}

function addressValues(input: AddressInput): AddressInput {
  const label = requiredText(input.label, 40);
  const recipientName = requiredText(input.recipientName, 80);
  const phone = requiredText(input.phone, 20);
  const postalCode = requiredText(input.postalCode, 5);
  const line1 = requiredText(input.line1, 200);
  if (!/^\d{5}$/.test(postalCode) || !/^0\d{1,2}-?\d{3,4}-?\d{4}$/.test(phone) ||
      typeof input.line2 !== 'string' || input.line2.length > 200 ||
      typeof input.isDefault !== 'boolean') throw new Error('Invalid address');
  return { label, recipientName, phone, postalCode, line1, line2: input.line2.trim(), isDefault: input.isDefault };
}

type Transaction = Parameters<Parameters<NodePgDatabase<typeof schema>['transaction']>[0]>[0];

/** 주문 생성과 같은 순서(계정 → 배송지)로 잠가 동시에 바꿔도 기본 배송지가 하나만 남게 한다. */
async function lockAccount(tx: Transaction, accountId: string) {
  await tx.select({ id: schema.accounts.id }).from(schema.accounts)
    .where(eq(schema.accounts.id, accountId)).for('no key update');
}

async function clearDefault(tx: Transaction, accountId: string) {
  await tx.update(schema.customerAddresses).set({ isDefault: false })
    .where(and(eq(schema.customerAddresses.accountId, accountId), eq(schema.customerAddresses.isDefault, true),
      isNull(schema.customerAddresses.deletedAt)));
}

function activeAddress(accountId: string, addressId: string) {
  return and(eq(schema.customerAddresses.id, addressId), eq(schema.customerAddresses.accountId, accountId),
    isNull(schema.customerAddresses.deletedAt));
}

async function auditAddress(tx: Transaction, accountId: string, action: string, targetId: string) {
  await tx.insert(schema.auditEvents).values({ actorAccountId: accountId, activeRole: 'customer',
    action, targetType: 'customer_address', targetId });
}

export function maskContact(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? `***-***-${digits.slice(-4)}` : '***';
}

export class CustomerProfile {
  private readonly db: NodePgDatabase<typeof schema>;

  constructor(pool: Pool) {
    this.db = drizzle(pool, { schema });
  }

  /** requestId가 있으면 그 값을 배송지 번호로 써서, 응답을 못 받고 다시 보낸 저장을 한 건으로 유지한다. */
  async addAddress(actor: AccessContext, accountId: string, input: AddressInput,
    requestId?: string): Promise<string> {
    requireOwner(actor, accountId);
    const values = addressValues(input);
    if (requestId !== undefined) requireAddressId(requestId);
    return this.db.transaction(async (tx) => {
      await lockAccount(tx, accountId);
      if (requestId) {
        const [saved] = await tx.select().from(schema.customerAddresses)
          .where(eq(schema.customerAddresses.id, requestId)).limit(1);
        if (saved) {
          const same = saved.accountId === accountId && !saved.deletedAt &&
            (Object.keys(values) as (keyof AddressInput)[]).every((key) => saved[key] === values[key]);
          if (!same) throw new Error('Address conflict');
          return saved.id;
        }
      }
      if (values.isDefault) await clearDefault(tx, accountId);
      const [address] = await tx.insert(schema.customerAddresses)
        .values({ ...(requestId ? { id: requestId } : {}), accountId, ...values })
        .returning({ id: schema.customerAddresses.id });
      await auditAddress(tx, accountId, 'customer.address_add', address.id);
      return address.id;
    });
  }

  async updateAddress(actor: AccessContext, accountId: string, addressId: string,
    input: AddressInput): Promise<void> {
    requireOwner(actor, accountId);
    requireAddressId(addressId);
    const values = addressValues(input);
    await this.db.transaction(async (tx) => {
      await lockAccount(tx, accountId);
      if (values.isDefault) await clearDefault(tx, accountId);
      const updated = await tx.update(schema.customerAddresses).set(values)
        .where(activeAddress(accountId, addressId)).returning({ id: schema.customerAddresses.id });
      if (!updated.length) throw new Error('Address unavailable');
      await auditAddress(tx, accountId, 'customer.address_update', addressId);
    });
  }

  /** 과거 주문이 배송지를 참조하므로 행을 지우지 않고 삭제 시각만 남긴다. */
  async removeAddress(actor: AccessContext, accountId: string, addressId: string): Promise<void> {
    requireOwner(actor, accountId);
    requireAddressId(addressId);
    await this.db.transaction(async (tx) => {
      await lockAccount(tx, accountId);
      const removed = await tx.update(schema.customerAddresses)
        .set({ deletedAt: new Date(), isDefault: false })
        .where(activeAddress(accountId, addressId)).returning({ id: schema.customerAddresses.id });
      if (!removed.length) throw new Error('Address unavailable');
      await auditAddress(tx, accountId, 'customer.address_delete', addressId);
    });
  }

  async listAddresses(actor: AccessContext, accountId: string) {
    requireOwner(actor, accountId);
    return this.db.select().from(schema.customerAddresses)
      .where(and(eq(schema.customerAddresses.accountId, accountId), isNull(schema.customerAddresses.deletedAt)))
      .orderBy(desc(schema.customerAddresses.isDefault), asc(schema.customerAddresses.createdAt),
        asc(schema.customerAddresses.id));
  }

  async setPreferences(actor: AccessContext, accountId: string, input: PreferenceInput): Promise<void> {
    requireOwner(actor, accountId);
    if (typeof input.marketingEmail !== 'boolean' || typeof input.marketingSms !== 'boolean' ||
        typeof input.push !== 'boolean') throw new Error('Invalid preferences');
    await this.db.transaction(async (tx) => {
      await tx.insert(schema.notificationPreferences).values({ accountId, ...input })
        .onConflictDoUpdate({ target: schema.notificationPreferences.accountId,
          set: { ...input, updatedAt: new Date() } });
      await tx.insert(schema.auditEvents).values({
        actorAccountId: accountId, activeRole: 'customer', action: 'customer.preferences_update',
        targetType: 'account', targetId: accountId,
        details: input,
      });
    });
  }

  async getPreferences(actor: AccessContext, accountId: string): Promise<PreferenceInput> {
    requireOwner(actor, accountId);
    const [item] = await this.db.select({
      marketingEmail: schema.notificationPreferences.marketingEmail,
      marketingSms: schema.notificationPreferences.marketingSms,
      push: schema.notificationPreferences.push,
    }).from(schema.notificationPreferences)
      .where(eq(schema.notificationPreferences.accountId, accountId)).limit(1);
    return item ?? { marketingEmail: false, marketingSms: false, push: false };
  }

  async requestDeletion(actor: AccessContext, accountId: string) {
    requireOwner(actor, accountId);
    return this.db.transaction(async (tx) => {
      const [request] = await tx.insert(schema.accountDeletionRequests).values({ accountId })
        .returning({ id: schema.accountDeletionRequests.id, status: schema.accountDeletionRequests.status });
      await tx.insert(schema.auditEvents).values({
        actorAccountId: accountId, activeRole: 'customer', action: 'customer.deletion_request',
        targetType: 'deletion_request', targetId: request.id,
      });
      return request;
    });
  }
}
