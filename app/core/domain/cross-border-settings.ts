import { z } from 'zod';

export const COURSE_SUPPLY_CLASSIFICATIONS = ['electronic_service', 'virtual_education'] as const;
export const courseSupplyClassificationSchema = z.enum(COURSE_SUPPLY_CLASSIFICATIONS);
export type CourseSupplyClassification = z.infer<typeof courseSupplyClassificationSchema>;

export const crossBorderVatSettingsSchema = z.object({
  enabled: z.boolean(),
  destinationTaxationChosen: z.boolean(),
  ossRegistered: z.boolean(),
  courseSupplyClassification: courseSupplyClassificationSchema,
  vatUeRegistered: z.boolean(),
});
export type CrossBorderVatSettings = z.infer<typeof crossBorderVatSettingsSchema>;

export const CROSS_BORDER_VAT_DISABLED: CrossBorderVatSettings = {
  enabled: false,
  destinationTaxationChosen: false,
  ossRegistered: false,
  courseSupplyClassification: 'electronic_service',
  vatUeRegistered: false,
};

export const DESTINATION_CHOICE_BINDING_YEARS = 2;

export const destinationChoiceBindingEnds = (firstCoveredSaleDate: string): string => {
  const [year = 0, month = 1, day = 1] = firstCoveredSaleDate.split('-').map(Number);
  return `${String(year + DESTINATION_CHOICE_BINDING_YEARS)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};
