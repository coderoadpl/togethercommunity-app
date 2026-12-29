export const DESTINATION_RATE_SOURCE = {
  url: 'https://ec.europa.eu/taxation_customs/tedb/ws/',
  retrievedOn: '2026-12-22',
} as const;

export interface DestinationVatRate {
  country: string;
  basisPoints: number;
  situationOn: string;
}

const standard = (country: string, basisPoints: number, situationOn = '2026-07-01'): DestinationVatRate =>
  ({ country, basisPoints, situationOn });

export const DESTINATION_STANDARD_RATES: readonly DestinationVatRate[] = [
  standard('AT', 2000),
  standard('BE', 2100),
  standard('BG', 2000),
  standard('CY', 1900),
  standard('CZ', 2100),
  standard('DE', 1900),
  standard('DK', 2500),
  standard('EE', 2400),
  standard('ES', 2100),
  standard('FI', 2550),
  standard('FR', 2000),
  standard('GR', 2400),
  standard('HR', 2500),
  standard('HU', 2700),
  standard('IE', 2300),
  standard('IT', 2200),
  standard('LT', 2100),
  standard('LU', 1700),
  standard('LV', 2100),
  standard('MT', 1800),
  standard('NL', 2100),
  standard('PT', 2300, '2026-01-01'),
  standard('RO', 2100),
  standard('SE', 2500),
  standard('SI', 2200),
  standard('SK', 2300),
];

export const destinationStandardRate = (country: string): DestinationVatRate | null =>
  DESTINATION_STANDARD_RATES.find((rate) => rate.country === country) ?? null;

export const basisPointsPercent = (basisPoints: number): string => {
  const whole = Math.trunc(basisPoints / 100);
  const fraction = String(basisPoints % 100).padStart(2, '0').replace(/0+$/u, '');
  return fraction === '' ? String(whole) : `${String(whole)}.${fraction}`;
};
