import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { en } from '../../i18n/en.js';
import { pl } from '../../i18n/pl.js';
import fixture from '../fixtures/panel-coupon-create.json';
import { withPage } from '../page-decorators.js';

const meta = { title: 'Pages/PanelCouponCreate', id: 'panel-coupon-create', render: () => <></>, decorators: [withPage], parameters: { fixture, locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const ShadcnDesktop: Story = { parameters: { __id: 'panel-coupon-create--shadcn--desktop', viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const ShadcnMobile: Story = { parameters: { __id: 'panel-coupon-create--shadcn--mobile', viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };

const selectPerUnit = async (canvasElement: HTMLElement, language: 'en' | 'pl') => {
  const t = language === 'pl' ? pl.coupons : en.coupons;
  const canvas = within(canvasElement);
  await userEvent.type(await canvas.findByLabelText(t.code), 'EACH10');
  await userEvent.click(canvas.getByLabelText(t.kindValue));
  await userEvent.click(await within(document.body).findByRole('option', { name: t.amount }));
  await userEvent.type(canvas.getByLabelText(t.valueCents), '1000');
  await userEvent.click(canvas.getByLabelText(t.mode));
  await userEvent.click(await within(document.body).findByRole('option', { name: t.everyUnit }));
  await expect(canvas.getByText(`${t.perUnitHelp} ${t.perUnitExample}`)).toBeVisible();
  await expect(canvas.getByLabelText(t.appliesTo)).toHaveAttribute('aria-disabled', 'true');
};

export const PerUnitFixed: Story = { play: async ({ canvasElement }) => selectPerUnit(canvasElement, 'en') };
export const PerUnitFixedPolish: Story = { parameters: { locale: 'pl' }, play: async ({ canvasElement }) => selectPerUnit(canvasElement, 'pl') };
