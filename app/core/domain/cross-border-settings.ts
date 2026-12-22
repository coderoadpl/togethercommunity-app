import { z } from 'zod';

export const COURSE_SUPPLY_CLASSIFICATIONS = ['electronic_service', 'virtual_education'] as const;
export const courseSupplyClassificationSchema = z.enum(COURSE_SUPPLY_CLASSIFICATIONS);
export type CourseSupplyClassification = z.infer<typeof courseSupplyClassificationSchema>;

export const crossBorderVatSettingsSchema = z.object({
  enabled: z.boolean(),
  ossOptIn: z.boolean(),
  courseSupplyClassification: courseSupplyClassificationSchema,
  vatUeRegistered: z.boolean(),
});
export type CrossBorderVatSettings = z.infer<typeof crossBorderVatSettingsSchema>;

export const CROSS_BORDER_VAT_DISABLED: CrossBorderVatSettings = {
  enabled: false,
  ossOptIn: false,
  courseSupplyClassification: 'electronic_service',
  vatUeRegistered: false,
};
