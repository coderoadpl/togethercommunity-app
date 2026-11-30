const proposer = {
  keyId: 'shop-key-shipping-assistant',
  keyName: 'Shipping assistant',
  keyState: 'active',
  issuerUserId: 'fixture-user-studio-owner',
  issuerEmail: 'creator@together.dev',
  issuerIsVerifiedOwner: true,
  issuerIsFormerTeamMember: false,
} as const;

const DIGESTS = {
  stored: '1f3a5c7e9b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a1c3e5b7d9f2a4c6e8b0d1f3a',
  proposed: '7c9e1b3d5f7a9c2e4b6d8f0a1c3e5b7d9f2a4c6e8b0d1f3a5c7e9b2d4f6a8c0e',
  phone: '4b6d8f0a1c3e5b7d9f2a4c6e8b0d1f3a5c7e9b2d4f6a8c0e1b3d5f7a9c2e4b6d',
  unreadable: '9f2a4c6e8b0d1f3a5c7e9b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a1c3e5b7d9f2a',
} as const;

export const storedSender = {
  name: 'Studio Parcels',
  company: 'Acme Studio',
  email: 'parcels@studio.example.org',
  phone: '600100200',
  street: 'Main',
  buildingNumber: '12/4',
  city: 'Warsaw',
  postCode: '00-950',
};

const firstSender = { ...storedSender, company: null };

const phoneSender = { ...storedSender, phone: '600100300' };

const EMPTY_SENDER: Record<string, string | null> = Object.fromEntries(Object.keys(storedSender).map((field) => [field, null]));

const senderEffect = (before: Record<string, string | null>, after: Record<string, string | null>) =>
  Object.fromEntries(Object.keys(after).flatMap((field) => {
    const previous = before[field] ?? null;
    const next = after[field] ?? null;
    return previous === next ? [] : [[`sender${field.charAt(0).toUpperCase()}${field.slice(1)}`, { before: previous, after: next }]];
  }));

type FieldChange = { before: string | boolean | null; after: string | boolean | null };

interface ProposalFields {
  input: { [field: string]: typeof storedSender | typeof firstSender | string | null };
  effect: { [field: string]: FieldChange };
}

interface ViewFields extends ProposalFields {
  operation: string;
  target: { kind: 'settings' | 'product'; id: string | null };
  targetLabel: string | null;
}

interface PendingView extends ViewFields {
  id: string;
  groupId: string | null;
  groupTitle: string | null;
  groupPosition: number | null;
  targetPrice: null;
  status: 'pending';
  proposedBy: typeof proposer;
  createdAt: string;
  expiresAt: string;
  decidedByUserId: null;
  decidedByEmail: null;
  decidedByIsFormerTeamMember: false;
  decidedAt: null;
  decisionNote: null;
  appliedResourceId: null;
  failureCode: null;
  failureMessage: null;
}

const pendingView = (id: string, createdAt: string, fields: ViewFields): PendingView => ({
  id,
  groupId: null,
  groupTitle: null,
  groupPosition: null,
  targetPrice: null,
  status: 'pending',
  proposedBy: proposer,
  createdAt,
  expiresAt: '2026-12-23T09:00:00.000Z',
  decidedByUserId: null,
  decidedByEmail: null,
  decidedByIsFormerTeamMember: false,
  decidedAt: null,
  decisionNote: null,
  appliedResourceId: null,
  failureCode: null,
  failureMessage: null,
  ...fields,
});

const senderProposal = (id: string, createdAt: string, fields: ProposalFields): PendingView =>
  pendingView(id, createdAt, { operation: 'shipx.set-sender', target: { kind: 'settings', id: null }, targetLabel: null, ...fields });

export const senderFirstProposal = senderProposal('proposal-sender-first', '2026-11-23T09:00:00.000Z', {
  input: { sender: firstSender },
  effect: {
    senderState: { before: 'absent', after: 'readable' },
    senderDigest: { before: null, after: DIGESTS.proposed },
    ...senderEffect(EMPTY_SENDER, firstSender),
  },
});

const phoneChange = {
  input: { sender: phoneSender },
  effect: {
    senderDigest: { before: DIGESTS.stored, after: DIGESTS.phone },
    ...senderEffect(storedSender, phoneSender),
  },
};

export const senderPhoneProposal = senderProposal('proposal-sender-phone', '2026-11-23T09:05:00.000Z', phoneChange);

export const senderRemovalProposal = senderProposal('proposal-sender-removal', '2026-11-23T09:10:00.000Z', {
  input: { sender: null },
  effect: {
    senderState: { before: 'readable', after: 'absent' },
    senderDigest: { before: DIGESTS.stored, after: null },
    ...senderEffect(storedSender, EMPTY_SENDER),
  },
});

export const senderUnreadableProposal = senderProposal('proposal-sender-unreadable', '2026-11-23T09:15:00.000Z', {
  input: { sender: storedSender },
  effect: {
    senderState: { before: 'unreadable', after: 'readable' },
    senderDigest: { before: DIGESTS.unreadable, after: DIGESTS.stored },
    ...senderEffect(EMPTY_SENDER, storedSender),
  },
});

export const SENDER_GROUP_ID = 'proposal-group-shipping-setup';

const GROUP_TITLE = 'Get ready to ship parcels';

const inGroup = (position: number, item: PendingView): PendingView =>
  ({ ...item, groupId: SENDER_GROUP_ID, groupTitle: GROUP_TITLE, groupPosition: position, expiresAt: '2026-12-24T10:00:00.000Z' });

export const senderGroupProposals: PendingView[] = [
  inGroup(1, pendingView('proposal-shipping-settings', '2026-11-24T10:00:00.000Z', {
    operation: 'settings.update',
    target: { kind: 'settings', id: null },
    targetLabel: null,
    input: { supportEmail: 'parcels@studio.example.org' },
    effect: { supportEmail: { before: null, after: 'parcels@studio.example.org' } },
  })),
  inGroup(2, senderProposal('proposal-shipping-sender', '2026-11-24T10:00:05.000Z', phoneChange)),
  inGroup(3, pendingView('proposal-shipping-publish', '2026-11-24T10:00:10.000Z', {
    operation: 'product.publish',
    target: { kind: 'product', id: 'product-studio-workbook-print' },
    targetLabel: 'Creator Workbook (print)',
    input: { id: 'product-studio-workbook-print' },
    effect: { published: { before: false, after: true } },
  })),
];

const withHistory = (item: PendingView) => ({
  ...item,
  events: [{ sequence: 1, kind: 'proposed' as const, actorUserId: null, apiKeyId: proposer.keyId, note: null, at: item.createdAt }],
});

export const senderChangeProposalGroup = {
  id: SENDER_GROUP_ID,
  title: GROUP_TITLE,
  status: 'open' as const,
  proposedBy: proposer,
  createdAt: '2026-11-24T09:59:00.000Z',
  expiresAt: '2026-12-24T10:00:00.000Z',
  items: senderGroupProposals.map(withHistory),
};

export const pendingSenderChangeProposals: PendingView[] = [
  ...senderGroupProposals.toReversed(),
  senderFirstProposal,
  senderPhoneProposal,
  senderRemovalProposal,
  senderUnreadableProposal,
];
