export const ringSizeOption = 'Ring size (India)';
export const birthstoneOption = 'Birthstone';
export const catalogueOptions = [ringSizeOption, birthstoneOption];

export const catalogueStoneSelect = {
  where: { isCatalogueStone: true },
  select: { stoneType: true, totalStoneWeight: true },
} as const;
