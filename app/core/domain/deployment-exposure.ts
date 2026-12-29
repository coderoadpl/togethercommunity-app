export const DEPLOYMENT_EXPOSURES = ['private', 'public'] as const;

export type DeploymentExposure = (typeof DEPLOYMENT_EXPOSURES)[number];

/**
 * Operator scripts read the raw environment without the server's schema, so a
 * value they cannot recognise must not relax the password rules.
 */
export const parseDeploymentExposure = (raw: string | undefined): DeploymentExposure => {
  const value = raw?.trim() ?? '';
  return value === '' || value === 'private' ? 'private' : 'public';
};

export const configuredPasswordsRequiredOn = (input: {
  production: boolean;
  exposure: DeploymentExposure;
}): string | null => {
  if (input.production) return 'production';
  return input.exposure === 'public' ? 'a publicly reachable deployment' : null;
};

export const publicDemoFixtureRefusal = (exposure: DeploymentExposure): string | null =>
  exposure === 'public'
    ? 'the demo fixtures carry the shared demo password and DEPLOYMENT_EXPOSURE is public'
    : null;
