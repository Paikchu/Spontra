import type { Feature } from '../../../foundation/policy/features-contract.ts';

export type AdminMessage = {
  id: string; ticker: string; feature: Feature; outcome: 'succeeded' | 'failed';
  detail: string | null;
  count: number; createdAt: string; updatedAt: string; readAt: string | null;
};
export type AdminMessages = { messages: AdminMessage[]; unread: number };
