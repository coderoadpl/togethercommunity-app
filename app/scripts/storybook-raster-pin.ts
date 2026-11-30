export const rasterPinWorkaround = 'msaa_is_slow_2';
export const rasterPinSwitch = `--${rasterPinWorkaround}`;

export const isRasterPinActive = (driverBugWorkarounds: readonly string[]): boolean =>
  driverBugWorkarounds.includes(rasterPinWorkaround);
