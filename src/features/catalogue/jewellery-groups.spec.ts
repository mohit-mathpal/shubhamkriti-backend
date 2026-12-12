import { randomUUID } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { AuditService } from '../auth/audit.service.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { CatalogueService } from './catalogue.service.js';
import {
  JewelleryGroupDto,
  ListProductsDto,
  UpdateProductDto,
} from './catalogue.dto.js';
import { discoveryFilters, familyMetals } from './catalogue-filters.js';

const gold = {
  id: randomUUID(),
  name: 'Gold',
  slug: 'gold',
  status: 'ACTIVE',
  metalFamily: 'GOLD',
};
const diamond = {
  id: randomUUID(),
  name: 'Diamond',
  slug: 'diamond',
  status: 'ACTIVE',
  metalFamily: null,
};
const actor = {
  subjectId: randomUUID(),
  sessionId: randomUUID(),
  subjectType: 'ADMIN',
  roleCodes: ['ADMIN'],
  permissions: new Set(['catalogue.update']),
  rolePermissions: new Map([['ADMIN', new Set(['catalogue.update'])]]),
} as AuthenticatedPrincipal;

function fixture(groups = [gold, diamond]) {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    category: { findUnique: vi.fn(async () => ({ status: 'ACTIVE' })) },
    jewelleryGroup: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        groups.filter((group) => where.id.in.includes(group.id)),
      ),
      findUnique: vi.fn(async () => gold),
      update: vi.fn(async ({ data }: { data: unknown }) => data),
    },
    product: {
      findUnique: vi.fn(async () => ({
        status: 'DRAFT',
        categoryId: randomUUID(),
        metalCategory: 'GOLD_18K',
      })),
      findUniqueOrThrow: vi.fn(async () => ({
        jewelleryGroups: [gold, diamond],
      })),
      update: vi.fn(async ({ data }: { data: unknown }) => ({
        id: 'product',
        ...(data as object),
      })),
      count: vi.fn(async () => 0),
    },
    productMedia: { updateMany: vi.fn(async () => ({ count: 0 })) },
  };
  const audit = { recordWith: vi.fn() };
  const prisma = {
    $transaction: async (work: (tx: unknown) => unknown) => work(tx),
  };
  const service = new CatalogueService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
  );
  return { service, tx, audit };
}

describe('Jewellery group assignments', () => {
  it('assigns overlapping groups using catalogue permissions without changing pricing', async () => {
    const { service, tx, audit } = fixture();
    await service.updateProduct(
      'product',
      { jewelleryGroupIds: [gold.id, diamond.id] },
      actor,
    );
    expect(tx.product.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          jewelleryGroups: { set: [{ id: gold.id }, { id: diamond.id }] },
        },
      }),
    );
    expect(audit.recordWith).toHaveBeenCalled();
  });
  it('retains memberships on publishing and unrelated edits', async () => {
    const { service, tx } = fixture();
    await service.updateProduct('product', { status: 'ACTIVE' }, actor);
    expect(tx.product.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { status: 'ACTIVE' } }),
    );
    await service.updateProduct('product', { name: 'New name' }, actor);
    expect(tx.product.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { name: 'New name' } }),
    );
  });
  it('permits unclassified drafts but rejects publishing or clearing an active product without groups', async () => {
    const { service, tx } = fixture();
    await service.updateProduct('product', { jewelleryGroupIds: [] }, actor);
    tx.product.update.mockClear();
    tx.product.findUniqueOrThrow.mockResolvedValue({ jewelleryGroups: [] });
    await expect(
      service.updateProduct('product', { status: 'ACTIVE' }, actor),
    ).rejects.toThrow('at least one');
    tx.product.findUnique.mockResolvedValue({
      status: 'ACTIVE',
      categoryId: randomUUID(),
      metalCategory: 'GOLD_18K',
    });
    await expect(
      service.updateProduct('product', { jewelleryGroupIds: [] }, actor),
    ).rejects.toThrow('at least one');
    expect(tx.product.update).not.toHaveBeenCalled();
  });
  it('rejects missing, inactive and incompatible groups before saving', async () => {
    const { service, tx } = fixture();
    await expect(
      service.updateProduct(
        'product',
        { jewelleryGroupIds: [randomUUID()] },
        actor,
      ),
    ).rejects.toThrow('not found');
    const inactive = fixture([{ ...gold, status: 'INACTIVE' }]);
    await expect(
      inactive.service.updateProduct(
        'product',
        { jewelleryGroupIds: [gold.id] },
        actor,
      ),
    ).rejects.toThrow('must be active');
    tx.product.findUnique.mockResolvedValue({
      status: 'DRAFT',
      categoryId: randomUUID(),
      metalCategory: 'SILVER',
    });
    await expect(
      service.updateProduct('product', { jewelleryGroupIds: [gold.id] }, actor),
    ).rejects.toThrow('does not match');
    expect(tx.product.update).not.toHaveBeenCalled();
  });
  it('blocks unsafe deactivation and restriction changes', async () => {
    const { service, tx } = fixture();
    tx.product.count.mockResolvedValue(1);
    await expect(
      service.saveJewelleryGroup(gold.id, { status: 'INACTIVE' }, actor),
    ).rejects.toThrow('Reassign');
    await expect(
      service.saveJewelleryGroup(gold.id, { metalFamily: 'SILVER' }, actor),
    ).rejects.toThrow('do not match');
    expect(tx.jewelleryGroup.update).not.toHaveBeenCalled();
  });
});

describe('Jewellery discovery', () => {
  it('groups every gold purity and intersects family, group and exact purity filters', () => {
    expect(familyMetals('GOLD')).toEqual([
      'GOLD_9K',
      'GOLD_14K',
      'GOLD_18K',
      'GOLD_22K',
      'GOLD_24K',
      'GOLD_MULTI_PURITY',
      'GOLD_UNSPECIFIED',
    ]);
    expect(
      discoveryFilters({ jewelleryGroupId: diamond.id, metalFamily: 'GOLD' }),
    ).toEqual([
      { jewelleryGroups: { some: { id: diamond.id, status: 'ACTIVE' } } },
      { metalCategory: { in: familyMetals('GOLD') } },
    ]);
  });
  it.each([
    { jewelleryGroupIds: null },
    { jewelleryGroupIds: [gold.id, gold.id] },
    { jewelleryGroupIds: ['bad'] },
    { jewelleryGroupIds: 'gold' },
  ])('rejects invalid assignment DTOs %j', async (input) => {
    expect(
      await validate(plainToInstance(UpdateProductDto, input)),
    ).not.toHaveLength(0);
  });
  it('validates group settings and discovery input', async () => {
    expect(
      await validate(
        plainToInstance(JewelleryGroupDto, {
          name: 'Diamond',
          slug: 'diamond',
          metalFamily: null,
          displayOrder: 2,
        }),
      ),
    ).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(JewelleryGroupDto, {
          name: 'Diamond',
          slug: 'Bad Slug',
          displayOrder: -1,
        }),
      ),
    ).not.toHaveLength(0);
    expect(
      await validate(
        plainToInstance(ListProductsDto, {
          jewelleryGroupId: 'bad',
          metalFamily: 'PLATINUM',
        }),
      ),
    ).not.toHaveLength(0);
  });
});
