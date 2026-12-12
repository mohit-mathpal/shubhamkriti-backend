import {
  MetalCategory,
  type MetalFamily,
} from '../../generated/prisma/enums.js';
import type { Prisma } from '../../generated/prisma/client.js';

export function familyMetals(family: MetalFamily): MetalCategory[] {
  return Object.values(MetalCategory).filter((metal) =>
    family === 'GOLD'
      ? metal.startsWith('GOLD_') && metal !== 'GOLD_PLATED'
      : metal === 'SILVER',
  );
}

export function discoveryFilters({
  jewelleryGroupId,
  metalFamily,
  includeInactiveGroups = false,
}: {
  jewelleryGroupId?: string;
  metalFamily?: MetalFamily;
  includeInactiveGroups?: boolean;
}): Prisma.ProductWhereInput[] {
  return [
    ...(jewelleryGroupId
      ? [
          {
            jewelleryGroups: {
              some: {
                id: jewelleryGroupId,
                ...(!includeInactiveGroups
                  ? { status: 'ACTIVE' as const }
                  : {}),
              },
            },
          },
        ]
      : []),
    ...(metalFamily
      ? [{ metalCategory: { in: familyMetals(metalFamily) } }]
      : []),
  ];
}
