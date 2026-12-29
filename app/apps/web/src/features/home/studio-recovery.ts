import { useContext } from 'react';
import { useQuery } from '@tanstack/react-query';

import { actions } from '../../api.js';
import { HostSurfaceOriginsContext, useHostSurfaces, type HostSurfaceOrigins, type HostSurfaces } from '../../host-surfaces.js';
import { currentHostName } from '../../lib/navigation.js';

const servesStudioOfAnotherHost = (surfaces: HostSurfaces, origins: HostSurfaceOrigins | null): boolean =>
  origins !== null && surfaces.includes('studio')
  && (origins.studio === undefined || new URL(origins.studio).hostname !== currentHostName());

export const useUnreachableStudioOrigin = (): string | null => {
  const possiblyRecovering = servesStudioOfAnotherHost(useHostSurfaces(), useContext(HostSurfaceOriginsContext));
  const assignments = useQuery({ ...actions.surfaceAssignments, enabled: possiblyRecovering });
  return possiblyRecovering ? assignments.data?.surfaces.unreachableStudioOrigin ?? null : null;
};
