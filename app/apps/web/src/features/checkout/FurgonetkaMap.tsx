import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import { z } from 'zod';
import { furgonetkaPointCodeSchema, type FurgonetkaPointType } from '#core/domain/index.js';
import { useTranslations } from '../../i18n/index.js';
import { useFullNavigationExit } from './use-full-navigation-exit.js';

const SCRIPT_URL = 'https://furgonetka.pl/js/dist/map/map.js';
const widgetPoint = z.object({ code: furgonetkaPointCodeSchema, type: z.string(), country_code: z.literal('PL').optional(), point_id: furgonetkaPointCodeSchema.optional() });
type Point = { code: string; pointId?: string | undefined };
type WidgetOptions = {
  apiKey: string; env: 'production'; courierServices: string[]; courierServicesFilter: string[];
  availableServiceTypes: string[]; countryCodesFilter: string[];
  callback(point: unknown): void; closeModalCallback(): void;
};
type Widget = { show(): void | Promise<void>; close(): void };
const widgetInstance = z.custom<Widget>((value) => typeof value === 'object' && value !== null &&
  'show' in value && typeof value.show === 'function' && 'close' in value && typeof value.close === 'function');
const namespace = z.object({ Map: z.custom<new (options: WidgetOptions) => unknown>((value) => typeof value === 'function') });
type MapConstructor = z.output<typeof namespace>['Map'];

const mapConstructor = () => namespace.safeParse('Furgonetka' in window ? window.Furgonetka : null);
let loading: Promise<MapConstructor> | undefined;
const loadMap = (armExit: () => void): Promise<MapConstructor> => {
  if (loading !== undefined) return loading;
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      window.clearTimeout(timeout);
      script.remove();
      loading = undefined;
      reject(new Error('Furgonetka map unavailable'));
    };
    const timeout = window.setTimeout(fail, 8_000);
    script.onerror = fail;
    script.onload = () => {
      const parsed = mapConstructor();
      if (!parsed.success) { fail(); return; }
      window.clearTimeout(timeout);
      resolve(parsed.data.Map);
    };
    script.src = SCRIPT_URL;
    script.referrerPolicy = 'strict-origin-when-cross-origin';
    armExit();
    document.head.append(script);
  });
  return loading;
};

export const FurgonetkaMap = ({ apiKey, carrier, pointType, disabled, onPoint }: {
  apiKey: string; carrier: string; pointType: FurgonetkaPointType; disabled: boolean; onPoint(point: Point): void;
}) => {
  const t = useTranslations().furgonetka;
  const armExit = useFullNavigationExit();
  const opener = useRef<HTMLButtonElement>(null);
  const cancel = useRef<(() => void) | undefined>(undefined);
  const [status, setStatus] = useState<'idle' | 'loading' | 'open' | 'failed'>('idle');
  useLayoutEffect(() => () => cancel.current?.(), []);

  const open = async () => {
    if (disabled || cancel.current !== undefined) return;
    if (typeof window.WebGL2RenderingContext !== 'function') { setStatus('failed'); return; }
    let widget: Widget | undefined;
    let active = true;
    const onEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') finish('idle'); };
    const onRuntimeError = (event: ErrorEvent) => { if (event.filename === SCRIPT_URL) finish('failed'); };
    const dispose = (close: boolean) => {
      active = false;
      cancel.current = undefined;
      document.removeEventListener('keydown', onEscape, true);
      window.removeEventListener('error', onRuntimeError);
      if (!close || widget === undefined) return;
      try { widget.close(); } catch { return; }
    };
    const finish = (next: 'idle' | 'failed', close = true) => {
      if (!active) return;
      dispose(close);
      setStatus(next);
      requestAnimationFrame(() => opener.current?.focus());
    };
    cancel.current = () => dispose(true);
    document.addEventListener('keydown', onEscape, true);
    window.addEventListener('error', onRuntimeError);
    setStatus('loading');
    try {
      const Map = await loadMap(armExit);
      if (!active) return;
      widget = widgetInstance.parse(new Map({
        apiKey, env: 'production', courierServices: [carrier], courierServicesFilter: [carrier], countryCodesFilter: ['PL'],
        availableServiceTypes: pointType === 'any' ? ['parcel_machine', 'service_point'] : [pointType],
        callback: (value) => {
          if (!active) return;
          const point = widgetPoint.safeParse(value);
          if (!point.success || point.data.type !== carrier) return;
          onPoint({ code: point.data.code, pointId: point.data.point_id });
          finish('idle');
        },
        closeModalCallback: () => finish('idle', false),
      }));
      await widget.show();
      if (active) setStatus('open');
    } catch {
      finish('failed');
    }
  };
  return <Stack useFlexGap spacing="0.25rem" sx={{ alignItems: 'flex-start' }}>
    <Button ref={opener} type="button" variant="outlined" disabled={disabled || status === 'loading' || status === 'open'} onClick={() => void open()}>{t.openMap}</Button>
    {status === 'loading' ? <Typography role="status" variant="body2">{t.mapLoading}</Typography> : null}
    {status === 'failed' ? <Typography role="status" variant="body2">{t.mapUnavailable}</Typography> : null}
  </Stack>;
};
