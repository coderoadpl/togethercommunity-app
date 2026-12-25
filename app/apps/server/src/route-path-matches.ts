export const routePathMatches = (routePath: string, requestPath: string): boolean => {
  const routeSegments = routePath.split('/');
  const requestSegments = requestPath.split('/');
  for (let index = 0; index < routeSegments.length; index += 1) {
    const routeSegment = routeSegments[index];
    if (routeSegment === '*') return true;
    const requestSegment = requestSegments[index];
    if (requestSegment === undefined) return false;
    if (routeSegment?.startsWith(':')) continue;
    if (routeSegment !== requestSegment) return false;
  }
  return routeSegments.length === requestSegments.length;
};
