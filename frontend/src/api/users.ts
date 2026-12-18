import { apiJson } from './client';

export type UserRole = 'admin' | 'operator' | 'viewer';

export interface AppUser {
  id: string;
  cognito_sub: string | null;
  email: string | null;
  display_name: string;
  role: UserRole;
  phone?: string | null;
  phone_last4?: string | null;
  phone_verified?: boolean;
  call_enabled: boolean;
  disabled: boolean;
  created_at: string;
}

export interface UserSession {
  id: string;
  user_agent: string | null;
  ip_address: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  is_current: boolean;
}

export interface CreateUserInput {
  email: string;
  display_name: string;
  role: UserRole;
}

export interface UpdateUserInput {
  display_name?: string;
  role?: UserRole;
  disabled?: boolean;
}

export const getMe = (): Promise<{ user: AppUser; role: UserRole }> =>
  apiJson('/api/users/me');

export const updateMe = (body: { display_name?: string; call_enabled?: boolean }): Promise<{ user: AppUser }> =>
  apiJson('/api/users/me', {
    method: 'PATCH',
    json: body,
  });

export const listUsers = (): Promise<{ users: AppUser[] }> =>
  apiJson('/api/users');

export const createUser = (body: CreateUserInput): Promise<{ user: AppUser }> =>
  apiJson('/api/users', {
    method: 'POST',
    json: body,
  });

export const updateUser = (userId: string, body: UpdateUserInput): Promise<{ user: AppUser }> =>
  apiJson(`/api/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    json: body,
  });

export const setUserDisabled = (userId: string, disabled: boolean): Promise<{ user: AppUser }> =>
  updateUser(userId, { disabled });

export const listMySessions = (): Promise<{ sessions: UserSession[] }> =>
  apiJson('/api/users/me/sessions');

export const discardMySession = (sessionId: string): Promise<{ status: string }> =>
  apiJson(`/api/users/me/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });

export const discardOtherSessions = (): Promise<{ discarded: number }> =>
  apiJson('/api/users/me/sessions/discard-others', {
    method: 'POST',
  });

export const listUserSessions = (userId: string): Promise<{ sessions: UserSession[] }> =>
  apiJson(`/api/users/${encodeURIComponent(userId)}/sessions`);

export const revokeUserSessions = (userId: string): Promise<{ revoked: number }> =>
  apiJson(`/api/users/${encodeURIComponent(userId)}/sessions/revoke-all`, {
    method: 'POST',
  });
