import React, { useCallback, useEffect, useState } from 'react';
import { PhoneCall, Plus, Trash2, CheckCircle2, RefreshCw } from 'lucide-react';
import {
  createCallContact,
  deleteCallContact,
  listCallContacts,
  setCallContactEnabled,
  verifyCallContact,
  startAwsVerifyContact,
  confirmAwsVerifyContact,
  type CallContact,
} from '../../api/callContacts';
import { Badge, Button, Callout } from '../ui/primitives';

const COUNTRY_OPTIONS = [
  { code: 'IN', label: 'India (+91)', dial: '+91', placeholder: '9876543210' },
  { code: 'US', label: 'United States (+1)', dial: '+1', placeholder: '4155551234' },
] as const;

export const CallListView: React.FC = () => {
  const [contacts, setContacts] = useState<CallContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [country, setCountry] = useState<'IN' | 'US'>('IN');
  const [phone, setPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [codes, setCodes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listCallContacts();
      setContacts(res.contacts ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load call list');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    listCallContacts()
      .then((res) => {
        if (active) setContacts(res.contacts ?? []);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load call list');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const selectedCountry = COUNTRY_OPTIONS.find((c) => c.code === country) ?? COUNTRY_OPTIONS[0];

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawPhone = phone.trim();
    if (!label.trim() || !rawPhone) {
      setError('Label and phone number are required.');
      return;
    }
    const cleaned = rawPhone.replace(/[\s()-]/g, '');
    const phoneE164 = cleaned.startsWith('+')
      ? cleaned
      : `${selectedCountry.dial}${cleaned.replace(/\D/g, '')}`;
    setSubmitting(true);
    setError(null);
    try {
      await createCallContact({
        label: label.trim(),
        phone_e164: phoneE164,
        network_ids: [],
      });
      setLabel('');
      setPhone('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add contact');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerify = async (contactId: string) => {
    const code = (codes[contactId] ?? '').trim();
    if (!code) {
      setError('Enter the verification code first.');
      return;
    }
    setError(null);
    try {
      await verifyCallContact(contactId, code);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    }
  };

  const handleAwsVerify = async (contactId: string) => {
    setError(null);
    try {
      await startAwsVerifyContact(contactId, 'VOICE');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send AWS verification code');
    }
  };

  const handleAwsConfirm = async (contactId: string) => {
    const code = (codes[contactId] ?? '').trim();
    if (!code) {
      setError('Enter the AWS verification code first.');
      return;
    }
    setError(null);
    try {
      await confirmAwsVerifyContact(contactId, code);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AWS confirmation failed');
    }
  };

  const handleToggle = async (contact: CallContact) => {
    setError(null);
    try {
      await setCallContactEnabled(contact.id, !contact.enabled);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update contact');
    }
  };

  const handleDelete = async (contactId: string) => {
    setError(null);
    try {
      await deleteCallContact(contactId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete contact');
    }
  };

  return (
    <div className="space-y-4">
      <div className="nk-card nk-toolbar">
        <div>
          <h3 style={{ fontSize: '15px', fontWeight: 700, margin: 0 }}>Alert Call List</h3>
          <span className="nk-muted" style={{ fontSize: '12px' }}>
            Extra phone numbers called during critical hazards
          </span>
        </div>
        <Button variant="secondary" onClick={() => void load()} disabled={loading} icon={<RefreshCw size={14} />}>
          Refresh
        </Button>
      </div>

      {error && <Callout tone="critical">{error}</Callout>}

      <section className="nk-card nk-section" style={{ padding: '20px' }}>
        <div className="nk-section__head" style={{ justifyContent: 'flex-start', borderBottom: '1px solid #f1f5f9', paddingBottom: '10px' }}>
          <span className="nk-hazard__icon" style={{ width: '28px', height: '28px', backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', color: '#2563eb' }} aria-hidden="true">
            <Plus size={16} />
          </span>
          <div>
            <h3 className="nk-section__title">Add Phone Number</h3>
            <span className="nk-muted" style={{ fontSize: '11.5px' }}>Register an emergency contact for critical alerts</span>
          </div>
        </div>
        <form onSubmit={handleAdd} className="nk-stack" style={{ gap: '12px' }}>
          <div className="nk-grid-2">
            <div className="nk-field">
              <label className="nk-label" htmlFor="call-list-label">Label</label>
              <input
                id="call-list-label"
                className="nk-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="On-call Duty"
              />
            </div>
            <div className="nk-field">
              <label className="nk-label" htmlFor="call-list-phone">Phone Number</label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <select
                  aria-label="Country"
                  className="nk-input"
                  style={{ width: 'auto', minWidth: '150px' }}
                  value={country}
                  onChange={(e) => setCountry(e.target.value as 'IN' | 'US')}
                >
                  {COUNTRY_OPTIONS.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <input
                  id="call-list-phone"
                  className="nk-input"
                  style={{ flex: 1 }}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder={selectedCountry.placeholder}
                />
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? 'Adding...' : 'Add Contact'}
            </Button>
          </div>
        </form>
      </section>

      <section className="nk-card nk-section" style={{ padding: '20px' }}>
        <div className="nk-section__head" style={{ justifyContent: 'flex-start', borderBottom: '1px solid #f1f5f9', paddingBottom: '10px' }}>
          <span className="nk-hazard__icon" style={{ width: '28px', height: '28px', backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', color: '#2563eb' }} aria-hidden="true">
            <PhoneCall size={16} />
          </span>
          <div>
            <h3 className="nk-section__title">Contacts ({contacts.length})</h3>
            <span className="nk-muted" style={{ fontSize: '11.5px' }}>Configured call targets and verification status</span>
          </div>
        </div>
        {loading ? (
          <p className="nk-muted" style={{ fontSize: '12px', margin: 0 }}>Loading contacts...</p>
        ) : contacts.length === 0 ? (
          <p className="nk-muted" style={{ fontSize: '12px', margin: 0 }}>No extra call contacts configured.</p>
        ) : (
          <div className="nk-table-wrap">
            <table className="nk-table">
              <thead>
                <tr>
                  <th>Label</th>
                  <th>Phone</th>
                  <th>Verification</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {contacts.map((c) => (
                  <tr key={c.id}>
                    <td>{c.label}</td>
                    <td className="nk-mono" style={{ fontSize: '12px' }}>{c.phone_e164}</td>
                    <td>
                      {c.verified ? (
                        <Badge tone="normal"><CheckCircle2 size={12} /> Verified</Badge>
                      ) : (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <input
                            className="nk-input"
                            style={{ width: '96px', padding: '4px 8px', fontSize: '12px' }}
                            aria-label={`Verification code for ${c.label}`}
                            value={codes[c.id] ?? ''}
                            onChange={(e) => setCodes((prev) => ({ ...prev, [c.id]: e.target.value }))}
                            placeholder="Code"
                          />
                          <Button variant="secondary" onClick={() => void handleVerify(c.id)}>Verify</Button>
                          <Button variant="secondary" onClick={() => void handleAwsVerify(c.id)}>AWS OTP</Button>
                          <Button variant="secondary" onClick={() => void handleAwsConfirm(c.id)}>AWS Confirm</Button>
                        </div>
                      )}
                    </td>
                    <td>
                      <Badge tone={c.enabled ? 'normal' : 'neutral'}>
                        {c.enabled ? 'Enabled' : 'Paused'}
                      </Badge>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                        <Button variant="secondary" onClick={() => void handleToggle(c)}>
                          {c.enabled ? 'Pause' : 'Enable'}
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() => void handleDelete(c.id)}
                          aria-label={`Delete ${c.label}`}
                          icon={<Trash2 size={14} />}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};

export default CallListView;
