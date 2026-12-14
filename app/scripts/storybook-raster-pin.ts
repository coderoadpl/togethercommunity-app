import { z } from 'zod';

export const rasterPinSwitch = '--disable-gpu';

const rasterizationFactsSchema = z.object({
  driverBugWorkarounds: z.array(z.string()).default([]),
  featureStatus: z.record(z.unknown()).nullable().default(null),
});

export type RasterizationFacts = z.infer<typeof rasterizationFactsSchema>;

export const parseRasterizationFacts = (gpu: unknown): RasterizationFacts => rasterizationFactsSchema.parse(gpu);

export const assertRasterPinActive = ({ featureStatus }: RasterizationFacts): void => {
  const rasterization = featureStatus?.['rasterization'];
  const gpuCompositing = featureStatus?.['gpu_compositing'];
  if (rasterization !== 'disabled_software' || gpuCompositing !== 'disabled_software') {
    throw new Error(`Expected rasterization="disabled_software" and gpu_compositing="disabled_software"; reported rasterization=${JSON.stringify(rasterization)}, gpu_compositing=${JSON.stringify(gpuCompositing)}.`);
  }
};
