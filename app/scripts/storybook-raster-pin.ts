import { z } from 'zod';

const rasterPinWorkaround = 'msaa_is_slow_2';
export const rasterPinSwitch = `--${rasterPinWorkaround}`;

const rasterizationFactsSchema = z.object({
  driverBugWorkarounds: z.array(z.string()).default([]),
  featureStatus: z.record(z.unknown()).nullable().default(null),
});

export type RasterizationFacts = z.infer<typeof rasterizationFactsSchema>;

export const parseRasterizationFacts = (gpu: unknown): RasterizationFacts => rasterizationFactsSchema.parse(gpu);

export const assertRasterPinActive = ({ driverBugWorkarounds }: RasterizationFacts): void => {
  if (!driverBugWorkarounds.includes(rasterPinWorkaround)) {
    throw new Error(`Missing GPU workaround ${rasterPinWorkaround}; captures would not match goldens recorded under it.`);
  }
};
