import { apiJson } from './client';

export interface CallContact {
  id: string;
  label: string;
  phone_e164: string;
  network_ids: string[];
  verified: boolean;
  enabled: boolean;
}

export interface CreateCallContactInput {
  label: string;
  phone_e164: string;
  network_ids: string[];
}

export const listCallContacts = (): Promise<{ contacts: CallContact[] }> =>
  apiJson('/api/call-contacts');

export const createCallContact = (body: CreateCallContactInput): Promise<CallContact> =>
  apiJson('/api/call-contacts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      label: body.label,
      phone: body.phone_e164,
      network_ids: body.network_ids,
    }),
  });

export const verifyCallContact = (contactId: string, code: string): Promise<CallContact> =>
  apiJson(`/api/call-contacts/${encodeURIComponent(contactId)}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });

export const setCallContactEnabled = (contactId: string, enabled: boolean): Promise<CallContact> =>
  apiJson(`/api/call-contacts/${encodeURIComponent(contactId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });

export const deleteCallContact = (contactId: string): Promise<{ deleted: boolean }> =>
  apiJson(`/api/call-contacts/${encodeURIComponent(contactId)}`, {
    method: 'DELETE',
  });

export const startAwsVerifyContact = (
  contactId: string,
  channel: 'VOICE' | 'TEXT' = 'VOICE'
): Promise<{ status: string; verified_destination_number_id: string }> =>
  apiJson(`/api/call-contacts/${encodeURIComponent(contactId)}/aws-verify?channel=${channel}`, {
    method: 'POST',
  });

export const confirmAwsVerifyContact = (
  contactId: string,
  code: string
): Promise<{ status: string }> =>
  apiJson(`/api/call-contacts/${encodeURIComponent(contactId)}/aws-confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
