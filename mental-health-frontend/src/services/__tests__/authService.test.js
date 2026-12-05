import { getTokenExpiry, normalizeUser } from '../authService';

const encode = (obj) => btoa(JSON.stringify(obj)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const makeToken = (payload) => `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;

describe('getTokenExpiry', () => {
  it('reads the exp claim in milliseconds', () => {
    expect(getTokenExpiry(makeToken({ sub: 'u1', exp: 1700000000 }))).toBe(1700000000 * 1000);
  });

  it('returns null for malformed tokens', () => {
    expect(getTokenExpiry('not-a-jwt')).toBeNull();
    expect(getTokenExpiry(makeToken({ sub: 'u1' }))).toBeNull();
    expect(getTokenExpiry(null)).toBeNull();
  });
});

describe('normalizeUser', () => {
  it('maps the backend user to the shape the UI uses', () => {
    expect(normalizeUser({ id: '1', email: 'a@b.co', full_name: 'Asha', profile_image: null, is_admin: 0 })).toEqual({
      id: '1',
      email: 'a@b.co',
      full_name: 'Asha',
      name: 'Asha',
      profile_image: null,
      is_admin: false,
    });
    expect(normalizeUser(null)).toBeNull();
  });
});
