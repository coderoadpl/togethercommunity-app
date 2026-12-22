export const PUSH_DEVICE_ROUTES = {
  registerPushDevice: { method: 'POST', path: '/api/push/devices' },
  removePushDevice: { method: 'POST', path: '/api/push/devices/remove' },
} as const;
