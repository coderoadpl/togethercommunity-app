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

const INVALID_EDIT = { message: `Send at least one valid field of: ${Object.keys(crossBorderVatSettingsSchema.shape).join(', ')}` };

const crossBorderVatSettingsEditSchema = crossBorderVatSettingsSchema.partial().strict()
  .refine((edit) => Object.values(edit).some((value) => value !== undefined), INVALID_EDIT);

export const crossBorderVatSettingsInputSchema = z.union(
  [crossBorderVatSettingsSchema, crossBorderVatSettingsEditSchema],
  { errorMap: () => INVALID_EDIT },
);
export type CrossBorderVatSettingsInput = z.infer<typeof crossBorderVatSettingsInputSchema>;

export const CROSS_BORDER_VAT_DISABLED: CrossBorderVatSettings = {
  enabled: false,
  destinationTaxationChosen: false,
  ossRegistered: false,
  courseSupplyClassification: 'electronic_service',
  vatUeRegistered: false,
};

export const mergeCrossBorderVatSettings = (
  stored: CrossBorderVatSettings | null | undefined,
  edit: CrossBorderVatSettingsInput,
): CrossBorderVatSettings => {
  const base = stored ?? CROSS_BORDER_VAT_DISABLED;
  return {
    enabled: edit.enabled ?? base.enabled,
    destinationTaxationChosen: edit.destinationTaxationChosen ?? base.destinationTaxationChosen,
    ossRegistered: edit.ossRegistered ?? base.ossRegistered,
    courseSupplyClassification: edit.courseSupplyClassification ?? base.courseSupplyClassification,
    vatUeRegistered: edit.vatUeRegistered ?? base.vatUeRegistered,
  };
};

export const DESTINATION_CHOICE_BINDING_YEARS = 2;

export const destinationChoiceBindingEnds = (firstCoveredSaleDate: string): string => {
  const [year = 0, month = 1, day = 1] = firstCoveredSaleDate.split('-').map(Number);
  return new Date(Date.UTC(year + DESTINATION_CHOICE_BINDING_YEARS, month - 1, day)).toISOString().slice(0, 10);
};

export const OSS_REGISTRATION_IMPLIES_CHOICE_FROM = '2027-01-01';

export const registrationImpliesDestinationChoice = (settings: Pick<CrossBorderVatSettings, 'ossRegistered'>, taxPointDate: string): boolean =>
  settings.ossRegistered && taxPointDate >= OSS_REGISTRATION_IMPLIES_CHOICE_FROM;
