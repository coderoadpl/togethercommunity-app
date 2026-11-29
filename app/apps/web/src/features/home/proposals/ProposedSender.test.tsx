import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { SHIPX_SENDER_FIELDS } from '#core/client/index.js';
import type { ChangeProposalOwnerView } from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { pl } from '../../../i18n/pl.js';
import { LanguageProvider } from '../../../i18n/index.js';
import {
  senderFirstProposal,
  senderPhoneProposal,
  senderRemovalProposal,
  senderUnreadableProposal,
  storedSender,
} from '../../../test/sender-proposal-fixtures.js';
import { renderWithProviders } from '../../../test/render.js';
import { languagePreference } from '../../../theme-mode.js';
import { ProposalFieldRows } from './ProposalChanges.js';
import { ApprovalSummary } from './ProposalApproval.js';
import { GroupSenderSentences } from './ProposedSender.js';

const t = en.changeProposals;

const normalized = (text: string | null): string => (text ?? '').replace(/\s+/gu, ' ').trim();

const renderRows = (proposal: ChangeProposalOwnerView, pending = true) =>
  renderWithProviders(<ProposalFieldRows proposal={proposal} pendingProposalId={pending ? proposal.id : null} />);

const heading = (field: (typeof SHIPX_SENDER_FIELDS)[number], change: keyof typeof t.senderChange): string =>
  t.senderFieldHeading({ field: t.senderField[field], change: t.senderChange[change] });

const row = (field: (typeof SHIPX_SENDER_FIELDS)[number]): HTMLElement => screen.getByTestId(`proposal-sender-${field}`);

const columns = (field: (typeof SHIPX_SENDER_FIELDS)[number]): string[] =>
  Array.from(row(field).querySelectorAll(':scope > div > div')).map((column) => normalized(column.textContent));

const textOutsideBdi = (element: Element): string => {
  const clone = element.cloneNode(true);
  if (!(clone instanceof Element)) return '';
  clone.querySelectorAll('bdi').forEach((bdi) => bdi.remove());
  return clone.textContent ?? '';
};

describe('the sender review rows', () => {
  it('shows all eight fields of a phone change with the value now and after approval, each marked in words', () => {
    renderRows(senderPhoneProposal);

    expect(screen.getAllByTestId(/^proposal-sender-(?!review)/u).map((element) => element.dataset['testid'])).toEqual(
      SHIPX_SENDER_FIELDS.map((field) => `proposal-sender-${field}`),
    );
    expect(within(row('phone')).getByRole('heading', { name: heading('phone', 'changed') })).toBeInTheDocument();
    expect(columns('phone')).toEqual([`${t.columnNow}600100200`, `${t.columnAfter}600100300`]);
    expect(row('phone')).toHaveAttribute('data-changed', 'true');
    for (const field of SHIPX_SENDER_FIELDS.filter((candidate) => candidate !== 'phone')) {
      expect(within(row(field)).getByRole('heading', { name: heading(field, 'unchanged') })).toBeInTheDocument();
      expect(row(field)).toHaveAttribute('data-changed', 'false');
    }
    expect(columns('company')).toEqual([`${t.columnNow}${storedSender.company}`, `${t.columnAfter}${storedSender.company}`]);
    expect(screen.queryByTestId('proposal-field-senderDigest')).toBeNull();
    expect(screen.queryByTestId('proposal-field-senderPhone')).toBeNull();
    expect(screen.getByTestId('proposal-field-rows')).not.toHaveTextContent('senderDigest');
    expect(screen.getByText(t.senderSharedNote)).toBeInTheDocument();
    expect(screen.queryByTestId('proposal-sender-unreadable')).toBeNull();
  });

  it('marks every field of a first sender as set and words an empty company explicitly', () => {
    renderRows(senderFirstProposal);

    for (const field of SHIPX_SENDER_FIELDS.filter((candidate) => candidate !== 'company')) {
      expect(within(row(field)).getByRole('heading', { name: heading(field, 'set') })).toBeInTheDocument();
      expect(columns(field)[0]).toBe(`${t.columnNow}${t.emptyValue}`);
    }
    expect(within(row('company')).getByRole('heading', { name: heading('company', 'unchanged') })).toBeInTheDocument();
    expect(columns('company')).toEqual([`${t.columnNow}${t.senderNoCompany}`, `${t.columnAfter}${t.senderNoCompany}`]);
  });

  it('marks the fields of a removal as removed and shows nothing after approval', () => {
    renderRows(senderRemovalProposal);

    for (const field of SHIPX_SENDER_FIELDS) {
      expect(within(row(field)).getByRole('heading', { name: heading(field, 'removed') })).toBeInTheDocument();
    }
    expect(columns('name')).toEqual([`${t.columnNow}${storedSender.name}`, `${t.columnAfter}${t.emptyValue}`]);
    expect(columns('company')).toEqual([`${t.columnNow}${storedSender.company}`, `${t.columnAfter}${t.senderNoCompany}`]);
  });

  it('says in words that the stored sender could not be read and that approving replaces it, and in history only that it could not be read', () => {
    const { unmount } = renderRows(senderUnreadableProposal);

    const alert = screen.getByTestId('proposal-sender-unreadable');
    expect(alert).toHaveTextContent(t.senderUnreadablePending);
    expect(alert).toHaveClass('MuiAlert-colorWarning');
    for (const field of SHIPX_SENDER_FIELDS) {
      expect(within(row(field)).getByRole('heading', { name: heading(field, 'replaced') })).toBeInTheDocument();
      expect(columns(field)[0]).toBe(`${t.columnNow}${t.senderUnreadableValue}`);
    }
    unmount();

    renderRows(senderUnreadableProposal, false);
    expect(screen.getByTestId('proposal-sender-unreadable')).toHaveTextContent(t.senderUnreadableDecided);
    expect(screen.getByTestId('proposal-sender-unreadable')).not.toHaveTextContent(t.senderUnreadablePending);
  });

  it('renders every value as literal, isolated text, never as a date or a reference', () => {
    const literal = {
      ...senderPhoneProposal,
      input: { sender: { ...storedSender, name: '2026-11-20T10:00:00Z', street: '$proposal:proposal-sender-first', phone: '600100300' } },
      effect: {
        ...senderPhoneProposal.effect,
        senderName: { before: storedSender.name, after: '2026-11-20T10:00:00Z' },
        senderStreet: { before: storedSender.street, after: '$proposal:proposal-sender-first' },
      },
    };
    renderRows(literal);

    expect(columns('name')[1]).toBe(`${t.columnAfter}2026-11-20T10:00:00Z`);
    expect(columns('street')[1]).toBe(`${t.columnAfter}$proposal:proposal-sender-first`);
    for (const field of SHIPX_SENDER_FIELDS) {
      expect(row(field).querySelectorAll('bdi')).toHaveLength(2);
    }
    expect(textOutsideBdi(row('name'))).not.toContain('2026');
    expect(textOutsideBdi(row('name'))).not.toContain(storedSender.name);
    expect(textOutsideBdi(row('street'))).not.toContain('$proposal');
  });

  it('shows a field outside the sender review as a generic row, so nothing the effect holds is hidden', () => {
    renderRows({ ...senderPhoneProposal, effect: { ...senderPhoneProposal.effect, giftWrap: { before: false, after: true } } });

    expect(screen.getByTestId('proposal-field-giftWrap')).toBeInTheDocument();
    expect(screen.getByTestId('proposal-sender-review')).toBeInTheDocument();
  });

  it('labels the rows and words the notes in Polish', () => {
    languagePreference.save('pl');
    renderWithProviders(<LanguageProvider><ProposalFieldRows proposal={senderUnreadableProposal} pendingProposalId={senderUnreadableProposal.id} /></LanguageProvider>);

    const polish = pl.changeProposals;
    expect(within(row('city')).getByRole('heading', { name: polish.senderFieldHeading({ field: polish.senderField.city, change: polish.senderChange.replaced }) })).toBeInTheDocument();
    expect(screen.getByTestId('proposal-sender-unreadable')).toHaveTextContent(polish.senderUnreadablePending);
    expect(screen.getByText(polish.senderSharedNote)).toBeInTheDocument();
    languagePreference.save('en');
  });
});

const summaryOf = (proposal: ChangeProposalOwnerView): { summary: string; note: string } => {
  const { unmount } = render(<ApprovalSummary proposal={proposal} />);
  const result = {
    summary: normalized(screen.getByTestId('proposal-approve-summary').textContent),
    note: normalized(screen.getByTestId('proposal-approve-sender-note').textContent),
  };
  unmount();
  return result;
};

describe('the sender confirmation', () => {
  it('names the changed fields, then says nothing else changes and when the sender takes effect', () => {
    expect(summaryOf(senderPhoneProposal)).toEqual({
      summary: `${t.approveSenderChange({ fields: t.senderField.phone })} ${t.approveNothingElse}`,
      note: t.approveSenderCutover,
    });
    expect(t.approveSenderCutover).toContain('every label creation that reads the sender after approval');
    expect(t.approveSenderCutover).toContain('A request that has already read the sender keeps it.');
    expect(t.approveSenderCutover).toContain('An unconfirmed attempt adopted later and a shipment already created at the carrier are not rewritten.');
    expect(t.approveSenderCutover).toContain('If the carrier refuses the new sender, label creation fails until the sender is corrected.');
  });

  const sentenceOf = (sender: typeof storedSender | typeof senderFirstProposal.input.sender) => {
    if (sender === null || typeof sender === 'string') throw new Error('The fixture holds a whole sender');
    return {
      name: sender.name, company: sender.company, email: sender.email, phone: sender.phone,
      street: sender.street, building: sender.buildingNumber, postCode: sender.postCode, city: sender.city,
    };
  };
  const firstWithCompany = { ...senderFirstProposal, input: { sender: storedSender } };
  const isolatedValues = (proposal: ChangeProposalOwnerView): (string | null)[] => {
    const { unmount } = render(<ApprovalSummary proposal={proposal} />);
    const values = Array.from(screen.getByTestId('proposal-approve-summary').querySelectorAll('bdi')).map((bdi) => bdi.textContent);
    unmount();
    return values;
  };

  it('names the whole new sender, the company only when set, isolating each value, and replaces an unreadable one in words', () => {
    expect(summaryOf(senderFirstProposal).summary).toBe(`${t.approveSenderSet(sentenceOf(senderFirstProposal.input.sender))} ${t.approveNothingElse}`);
    expect(summaryOf(firstWithCompany).summary).toBe(`${t.approveSenderSet(sentenceOf(storedSender))} ${t.approveNothingElse}`);
    expect(summaryOf(senderUnreadableProposal).summary).toBe(`${t.approveSenderReplaceUnreadable(sentenceOf(storedSender))} ${t.approveNothingElse}`);
    for (const proposal of [firstWithCompany, senderUnreadableProposal]) {
      const summary = summaryOf(proposal).summary;
      for (const value of [storedSender.name, storedSender.company, storedSender.email, storedSender.phone, storedSender.street, storedSender.buildingNumber, storedSender.postCode, storedSender.city]) {
        expect(summary).toContain(value);
      }
      expect(isolatedValues(proposal)).toEqual([
        storedSender.name, storedSender.company, storedSender.email, storedSender.phone, storedSender.street, storedSender.buildingNumber, storedSender.postCode, storedSender.city,
      ]);
    }
    expect(summaryOf(senderFirstProposal).summary).not.toContain(storedSender.company);
    expect(isolatedValues(senderFirstProposal)).toEqual([
      storedSender.name, storedSender.email, storedSender.phone, storedSender.street, storedSender.buildingNumber, storedSender.postCode, storedSender.city,
    ]);
  });

  it('names the whole new sender with its company in Polish', () => {
    languagePreference.save('pl');
    const polish = pl.changeProposals;
    for (const [proposal, build] of [[firstWithCompany, polish.approveSenderSet], [senderUnreadableProposal, polish.approveSenderReplaceUnreadable]] as const) {
      const { unmount } = renderWithProviders(<LanguageProvider><ApprovalSummary proposal={proposal} /></LanguageProvider>);
      expect(normalized(screen.getByTestId('proposal-approve-summary').textContent)).toBe(`${build(sentenceOf(storedSender))} ${polish.approveNothingElse}`);
      expect(screen.getByTestId('proposal-approve-summary')).toHaveTextContent(storedSender.company);
      unmount();
    }
    languagePreference.save('en');
  });

  it('never confirms an empty list of changed fields', () => {
    const sameValues = { ...senderPhoneProposal, input: { sender: storedSender }, effect: { senderDigest: { before: 'digest-a', after: 'digest-b' } } };
    expect(summaryOf(sameValues).summary).toBe(`${t.approveSenderNoVisibleChange} ${t.approveNothingElse}`);
    expect(summaryOf(sameValues).summary).not.toContain(t.approveSenderChange({ fields: '' }));
    languagePreference.save('pl');
    const { unmount } = renderWithProviders(<LanguageProvider><ApprovalSummary proposal={sameValues} /></LanguageProvider>);
    expect(screen.getByTestId('proposal-approve-summary')).toHaveTextContent(pl.changeProposals.approveSenderNoVisibleChange);
    unmount();
    languagePreference.save('en');
  });

  it('confirms a removal without the refusal sentence that only a new sender needs', () => {
    expect(summaryOf(senderRemovalProposal)).toEqual({
      summary: `${t.approveSenderRemove} ${t.approveNothingElse}`,
      note: t.approveSenderRemoveCutover,
    });
  });

  it('counts a field outside the sender instead of claiming nothing else changes', () => {
    const extended = { ...senderPhoneProposal, effect: { ...senderPhoneProposal.effect, giftWrap: { before: false, after: true } } };
    expect(summaryOf(extended).summary).toBe(`${t.approveSenderChange({ fields: t.senderField.phone })} ${t.approveOtherFields({ count: 1 })}`);
  });

  it('gives a group one sender sentence and one cutover note, and nothing for a group without a sender', () => {
    const settings = { ...senderPhoneProposal, id: 'proposal-settings', operation: 'settings.update', input: { supportEmail: 'help@studio.example.org' }, effect: { supportEmail: { before: null, after: 'help@studio.example.org' } } };
    const { container, unmount } = render(<GroupSenderSentences items={[settings, senderPhoneProposal]} />);
    expect(screen.getAllByTestId(/^proposal-approve-sender-proposal/u)).toHaveLength(1);
    expect(normalized(screen.getByTestId(`proposal-approve-sender-${senderPhoneProposal.id}`).textContent)).toBe(t.approveSenderChange({ fields: t.senderField.phone }));
    expect(normalized(container.textContent)).not.toContain(t.approveNothingElse);
    expect(screen.getByTestId('proposal-approve-sender-note')).toHaveTextContent(t.approveSenderCutover);
    unmount();

    const empty = render(<GroupSenderSentences items={[settings]} />);
    expect(empty.container.textContent).toBe('');
  });
});
